// Focus storage & sync server.
//
//   - accounts & cookie sessions (bcrypt) — every workspace is per-user
//   - app data     → Postgres "records" (system of record; versioned rows,
//     tombstoned deletes, compare-and-set pushes — no silent clobbering)
//   - live updates → per-user SSE hub (/api/sync/events)
//   - file bytes   → S3-compatible object storage (SeaweedFS), keys
//     namespaced per user; or Postgres bytea with STORAGE_DRIVER=postgres
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

var keyPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,200}$`)
var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]{2,40}$`)

var syncTables = map[string]bool{
	"projects":       true,
	"tasks":          true,
	"tags":           true,
	"focusSessions":  true,
	"taskActivities": true,
	"attachments":    true,
	"settings":       true,
}

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

/* ------------------------------------------------------------- storage */

type storage interface {
	name() string
	init(ctx context.Context) error
	health(ctx context.Context) error
	// save streams body into storage; size is the byte length when the
	// client declared one, or -1 when unknown. There is no upper limit.
	save(ctx context.Context, key, mime string, body io.Reader, size int64) error
	// get opens the object for streaming. byteRange is the request's raw
	// Range header ("" for the whole object); a satisfiable range yields a
	// partial object, an unsatisfiable one errRangeNotSatisfiable.
	get(ctx context.Context, key, byteRange string) (*fileObject, bool, error)
	delete(ctx context.Context, key string) error
}

// fileObject is a stored file (or a byte range of one) ready to stream.
type fileObject struct {
	mime         string
	body         io.ReadCloser
	length       int64  // bytes in body, -1 if unknown
	contentRange string // "bytes start-end/total" when partial
	partial      bool
}

var errRangeNotSatisfiable = errors.New("range not satisfiable")

// parseByteRange resolves a single-range Range header against an object of
// the given size. ok=false means "no usable range: serve the whole object".
func parseByteRange(header string, size int64) (start, end int64, ok bool, err error) {
	if header == "" || !strings.HasPrefix(header, "bytes=") || strings.Contains(header, ",") {
		return 0, 0, false, nil
	}
	spec := strings.TrimPrefix(header, "bytes=")
	dash := strings.IndexByte(spec, '-')
	if dash < 0 {
		return 0, 0, false, nil
	}
	first, last := strings.TrimSpace(spec[:dash]), strings.TrimSpace(spec[dash+1:])
	if first == "" {
		// Suffix range: the last N bytes.
		n, perr := strconv.ParseInt(last, 10, 64)
		if perr != nil || n <= 0 {
			return 0, 0, false, nil
		}
		if n > size {
			n = size
		}
		return size - n, size - 1, true, nil
	}
	start, perr := strconv.ParseInt(first, 10, 64)
	if perr != nil || start < 0 {
		return 0, 0, false, nil
	}
	if start >= size {
		return 0, 0, false, errRangeNotSatisfiable
	}
	end = size - 1
	if last != "" {
		e, perr := strconv.ParseInt(last, 10, 64)
		if perr != nil || e < start {
			return 0, 0, false, nil
		}
		if e < end {
			end = e
		}
	}
	return start, end, true, nil
}

type pgStorage struct{ pool *pgxpool.Pool }

func (p *pgStorage) name() string { return "postgres" }

func (p *pgStorage) init(ctx context.Context) error {
	_, err := p.pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS files (
			key        text PRIMARY KEY,
			mime_type  text NOT NULL DEFAULT 'application/octet-stream',
			bytes      bytea NOT NULL,
			created_at timestamptz NOT NULL DEFAULT now()
		)`)
	return err
}

func (p *pgStorage) health(ctx context.Context) error { return p.pool.Ping(ctx) }

func (p *pgStorage) save(ctx context.Context, key, mime string, r io.Reader, _ int64) error {
	// bytea has no streaming write, so the fallback driver holds the whole
	// file in memory; the S3 driver (the deployed default) streams.
	body, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	_, err = p.pool.Exec(ctx, `
		INSERT INTO files (key, mime_type, bytes) VALUES ($1, $2, $3)
		ON CONFLICT (key) DO UPDATE SET mime_type = EXCLUDED.mime_type, bytes = EXCLUDED.bytes`,
		key, mime, body)
	return err
}

func (p *pgStorage) get(ctx context.Context, key, byteRange string) (*fileObject, bool, error) {
	var mime string
	var body []byte
	err := p.pool.QueryRow(ctx,
		"SELECT mime_type, bytes FROM files WHERE key = $1", key).Scan(&mime, &body)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	total := int64(len(body))
	start, end, partial, err := parseByteRange(byteRange, total)
	if err != nil {
		return nil, true, err
	}
	obj := &fileObject{mime: mime, length: total, body: io.NopCloser(bytes.NewReader(body))}
	if partial {
		obj.body = io.NopCloser(bytes.NewReader(body[start : end+1]))
		obj.length = end - start + 1
		obj.contentRange = fmt.Sprintf("bytes %d-%d/%d", start, end, total)
		obj.partial = true
	}
	return obj, true, nil
}

func (p *pgStorage) delete(ctx context.Context, key string) error {
	_, err := p.pool.Exec(ctx, "DELETE FROM files WHERE key = $1", key)
	return err
}

type s3Storage struct {
	client *s3.Client
	bucket string
}

func newS3Storage(ctx context.Context) (*s3Storage, error) {
	endpoint := os.Getenv("S3_ENDPOINT")
	cfg, err := config.LoadDefaultConfig(ctx,
		config.WithRegion(env("S3_REGION", "us-east-1")),
		config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(
			env("S3_ACCESS_KEY", "focus"), env("S3_SECRET_KEY", "focus-secret"), "")),
	)
	if err != nil {
		return nil, err
	}
	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(endpoint)
		o.UsePathStyle = true
	})
	return &s3Storage{client: client, bucket: env("S3_BUCKET", "focus-files")}, nil
}

func isS3Code(err error, codes ...string) bool {
	var apiErr smithy.APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	for _, c := range codes {
		if apiErr.ErrorCode() == c {
			return true
		}
	}
	return false
}

func (s *s3Storage) name() string { return "s3" }

func (s *s3Storage) init(ctx context.Context) error {
	_, err := s.client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &s.bucket})
	if err != nil && !isS3Code(err, "BucketAlreadyOwnedByYou", "BucketAlreadyExists") {
		return err
	}
	return nil
}

func (s *s3Storage) health(ctx context.Context) error {
	key := "__health__"
	_, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &s.bucket, Key: &key})
	if err != nil && isS3Code(err, "NoSuchKey") {
		return nil
	}
	return err
}

func (s *s3Storage) save(ctx context.Context, key, mime string, body io.Reader, _ int64) error {
	// Multipart upload streams the request body through in fixed-size parts,
	// so memory use is bounded regardless of file size and nothing caps how
	// large an attachment can be.
	uploader := manager.NewUploader(s.client, func(u *manager.Uploader) {
		u.PartSize = 16 << 20
		u.Concurrency = 3
	})
	_, err := uploader.Upload(ctx, &s3.PutObjectInput{
		Bucket: &s.bucket, Key: &key, Body: body, ContentType: &mime,
	})
	return err
}

func (s *s3Storage) get(ctx context.Context, key, byteRange string) (*fileObject, bool, error) {
	in := &s3.GetObjectInput{Bucket: &s.bucket, Key: &key}
	if byteRange != "" {
		// Passed straight through: the object store reads only the chunks
		// covering the range, and the response body streams from there.
		in.Range = &byteRange
	}
	out, err := s.client.GetObject(ctx, in)
	if err != nil {
		if isS3Code(err, "NoSuchKey") {
			return nil, false, nil
		}
		if isS3Code(err, "InvalidRange") {
			return nil, true, errRangeNotSatisfiable
		}
		return nil, false, err
	}
	obj := &fileObject{mime: "application/octet-stream", body: out.Body, length: -1}
	if out.ContentType != nil {
		obj.mime = *out.ContentType
	}
	if out.ContentLength != nil {
		obj.length = *out.ContentLength
	}
	if out.ContentRange != nil && *out.ContentRange != "" {
		obj.contentRange = *out.ContentRange
		obj.partial = true
	}
	return obj, true, nil
}

func (s *s3Storage) delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &key})
	return err
}

/* ------------------------------------------------------------ SSE hub */

type hub struct {
	mu    sync.Mutex
	conns map[string]map[chan []byte]string // userID -> conn -> clientID
}

func newHub() *hub {
	return &hub{conns: map[string]map[chan []byte]string{}}
}

func (h *hub) subscribe(userID, clientID string) chan []byte {
	ch := make(chan []byte, 32)
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.conns[userID] == nil {
		h.conns[userID] = map[chan []byte]string{}
	}
	h.conns[userID][ch] = clientID
	return ch
}

func (h *hub) unsubscribe(userID string, ch chan []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.conns[userID], ch)
}

// broadcast sends to every connection of the user except the originator.
func (h *hub) broadcast(userID, fromClientID string, payload []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch, clientID := range h.conns[userID] {
		if clientID == fromClientID {
			continue
		}
		select {
		case ch <- payload:
		default: // slow consumer; it will re-pull on next boot
		}
	}
}

/* ------------------------------------------------------------- server */

type server struct {
	pool    *pgxpool.Pool
	store   storage
	hub     *hub
}

func (s *server) writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) fail(w http.ResponseWriter, err error) {
	log.Printf("[focus-server] error: %v", err)
	s.writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
}

/* ---- auth ---- */

func randomToken() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *server) setSessionCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "focus_session",
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   60 * 60 * 24 * 90,
	})
}

// userID returns the authenticated user id or "".
func (s *server) userID(r *http.Request) string {
	c, err := r.Cookie("focus_session")
	if err != nil || c.Value == "" {
		return ""
	}
	var id string
	err = s.pool.QueryRow(r.Context(),
		"SELECT user_id FROM sessions WHERE token = $1", c.Value).Scan(&id)
	if err != nil {
		return ""
	}
	return id
}

func (s *server) requireUser(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := s.userID(r)
	if id == "" {
		s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not signed in"})
		return "", false
	}
	return id, true
}

type credentialsBody struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *server) readCredentials(w http.ResponseWriter, r *http.Request) (credentialsBody, bool) {
	var body credentialsBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return body, false
	}
	body.Username = strings.ToLower(strings.TrimSpace(body.Username))
	if !usernamePattern.MatchString(body.Username) {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "username must be 2-40 letters, digits, . _ -"})
		return body, false
	}
	if len(body.Password) < 6 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password must be at least 6 characters"})
		return body, false
	}
	return body, true
}

func (s *server) handleRegister(w http.ResponseWriter, r *http.Request) {
	body, ok := s.readCredentials(w, r)
	if !ok {
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(body.Password), bcrypt.DefaultCost)
	if err != nil {
		s.fail(w, err)
		return
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var userCount int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM users").Scan(&userCount); err != nil {
		s.fail(w, err)
		return
	}
	var id string
	err = tx.QueryRow(ctx,
		"INSERT INTO users (username, password_hash) VALUES ($1, $2) RETURNING id",
		body.Username, string(hash)).Scan(&id)
	if err != nil {
		s.writeJSON(w, http.StatusConflict, map[string]string{"error": "username already taken"})
		return
	}
	// The first account adopts any records from the pre-auth era.
	if userCount == 0 {
		if _, err := tx.Exec(ctx, "UPDATE records SET user_id = $1 WHERE user_id IS NULL", id); err != nil {
			s.fail(w, err)
			return
		}
	}
	token := randomToken()
	if _, err := tx.Exec(ctx,
		"INSERT INTO sessions (token, user_id) VALUES ($1, $2)", token, id); err != nil {
		s.fail(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	s.setSessionCookie(w, token)
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": body.Username})
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	body, ok := s.readCredentials(w, r)
	if !ok {
		return
	}
	var id, hash string
	err := s.pool.QueryRow(r.Context(),
		"SELECT id, password_hash FROM users WHERE username = $1", body.Username).Scan(&id, &hash)
	if err != nil || bcrypt.CompareHashAndPassword([]byte(hash), []byte(body.Password)) != nil {
		s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "wrong username or password"})
		return
	}
	token := randomToken()
	if _, err := s.pool.Exec(r.Context(),
		"INSERT INTO sessions (token, user_id) VALUES ($1, $2)", token, id); err != nil {
		s.fail(w, err)
		return
	}
	s.setSessionCookie(w, token)
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": body.Username})
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("focus_session"); err == nil {
		_, _ = s.pool.Exec(r.Context(), "DELETE FROM sessions WHERE token = $1", c.Value)
	}
	http.SetCookie(w, &http.Cookie{Name: "focus_session", Value: "", Path: "/", MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleMe(w http.ResponseWriter, r *http.Request) {
	id := s.userID(r)
	if id == "" {
		s.writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "not signed in"})
		return
	}
	var username string
	if err := s.pool.QueryRow(r.Context(),
		"SELECT username FROM users WHERE id = $1", id).Scan(&username); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]string{"id": id, "username": username})
}

/* ---- health ---- */

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	storageOk := s.store.health(ctx) == nil
	syncOk := s.pool.Ping(ctx) == nil
	storageName := "postgres"
	if s.store.name() == "s3" {
		storageName = "s3-object-storage"
	}
	status := http.StatusOK
	if !storageOk {
		status = http.StatusServiceUnavailable
	}
	s.writeJSON(w, status, map[string]any{
		"ok": storageOk, "storage": storageName, "sync": syncOk, "auth": true,
		// Clients derive their clock offset from this (NTP-style), so all
		// devices stamp timestamps from effectively one clock.
		"now": time.Now().UnixMilli(),
	})
}

// handleTime is the clock-sync endpoint: no auth, no database, nothing but
// timestamps, so the answer is as fresh as the network allows. It reports
// both when the request was seen and when the reply was written (NTP t2/t3)
// so clients can subtract server processing time from the round trip.
func (s *server) handleTime(w http.ResponseWriter, r *http.Request) {
	recv := time.Now().UnixMilli()
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"recv":%d,"send":%d}`, recv, time.Now().UnixMilli())
}

/* ---- files (per-user namespace) ---- */

func (s *server) fileKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := r.PathValue("key")
	if !keyPattern.MatchString(key) {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid key"})
		return "", false
	}
	return key, true
}

func (s *server) handlePutFile(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	if r.ContentLength == 0 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty body"})
		return
	}
	mime := r.Header.Get("Content-Type")
	if mime == "" {
		mime = "application/octet-stream"
	}
	// No size limit: the body is streamed straight into storage.
	if err := s.store.save(r.Context(), uid+"/"+key, mime, r.Body, r.ContentLength); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleGetFile(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	byteRange := r.Header.Get("Range")
	obj, found, err := s.store.get(r.Context(), uid+"/"+key, byteRange)
	if err == nil && !found {
		// Files uploaded before accounts existed live at the bare key.
		obj, found, err = s.store.get(r.Context(), key, byteRange)
	}
	if errors.Is(err, errRangeNotSatisfiable) {
		w.Header().Set("Accept-Ranges", "bytes")
		s.writeJSON(w, http.StatusRequestedRangeNotSatisfiable, map[string]string{"error": "range not satisfiable"})
		return
	}
	if err != nil {
		s.fail(w, err)
		return
	}
	if !found {
		s.writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	defer obj.body.Close()
	h := w.Header()
	h.Set("Content-Type", obj.mime)
	// Keys are immutable UUIDs, so the browser may cache forever and media
	// elements can seek with Range requests instead of downloading whole files.
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	h.Set("Accept-Ranges", "bytes")
	if obj.length >= 0 {
		h.Set("Content-Length", strconv.FormatInt(obj.length, 10))
	}
	if obj.partial {
		h.Set("Content-Range", obj.contentRange)
		w.WriteHeader(http.StatusPartialContent)
	}
	if r.Method == http.MethodHead {
		return
	}
	// Stream object store → client with a large buffer; nothing is held in
	// memory beyond this buffer regardless of file size.
	buf := make([]byte, 256<<10)
	_, _ = io.CopyBuffer(w, obj.body, buf)
}

func (s *server) handleDeleteFile(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	if err := s.store.delete(r.Context(), uid+"/"+key); err != nil {
		s.fail(w, err)
		return
	}
	_ = s.store.delete(r.Context(), key) // legacy pre-auth location
	w.WriteHeader(http.StatusNoContent)
}

/* ---- sync ---- */

// lockUser serializes a user's sync operations for the transaction's
// lifetime. This makes the change cursor airtight: no write for this user
// can commit with a lower sequence number after a reader has computed the
// cursor, so "changes since cursor" can never skip a row.
func lockUser(ctx context.Context, tx pgx.Tx, uid string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1, 42))", uid)
	return err
}

func userCursor(ctx context.Context, tx pgx.Tx, uid string) (int64, error) {
	var cursor int64
	err := tx.QueryRow(ctx,
		"SELECT COALESCE(MAX(seq), 0) FROM records WHERE user_id = $1", uid).Scan(&cursor)
	return cursor, err
}

func (s *server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockUser(ctx, tx, uid); err != nil {
		s.fail(w, err)
		return
	}
	cursor, err := userCursor(ctx, tx, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	rows, err := tx.Query(ctx, `
		SELECT table_name, (data || jsonb_build_object('_v', version))::text
		FROM records WHERE user_id = $1 AND NOT deleted`, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	tables := map[string][]json.RawMessage{}
	for rows.Next() {
		var table, data string
		if err := rows.Scan(&table, &data); err != nil {
			s.fail(w, err)
			return
		}
		tables[table] = append(tables[table], json.RawMessage(data))
	}
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"tables": tables, "cursor": cursor})
}

// handleChanges returns everything that changed for this user after the
// given cursor — including tombstones, which is how deletions propagate to
// incremental clients. A cursor from the future (e.g. a rebuilt database)
// answers full=true so the client falls back to a snapshot.
func (s *server) handleChanges(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	since, err := strconv.ParseInt(r.URL.Query().Get("since"), 10, 64)
	if err != nil || since < 0 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cursor"})
		return
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockUser(ctx, tx, uid); err != nil {
		s.fail(w, err)
		return
	}
	cursor, err := userCursor(ctx, tx, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	if since > cursor {
		s.writeJSON(w, http.StatusOK, map[string]any{"full": true, "cursor": cursor})
		return
	}
	rows, err := tx.Query(ctx, `
		SELECT table_name, id, deleted, (data || jsonb_build_object('_v', version))::text
		FROM records WHERE user_id = $1 AND seq > $2 ORDER BY seq`, uid, since)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer rows.Close()
	changes := []map[string]any{}
	for rows.Next() {
		var table, id, data string
		var deleted bool
		if err := rows.Scan(&table, &id, &deleted, &data); err != nil {
			s.fail(w, err)
			return
		}
		if deleted {
			changes = append(changes, map[string]any{"table": table, "op": "delete", "key": id})
		} else {
			changes = append(changes, map[string]any{
				"table": table, "op": "put", "key": id, "data": json.RawMessage(data),
			})
		}
	}
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"changes": changes, "cursor": cursor})
}

type change struct {
	Table       string          `json:"table"`
	Op          string          `json:"op"`
	Key         string          `json:"key"`
	Data        json.RawMessage `json:"data"`
	BaseVersion int64           `json:"baseVersion"`
}

func validChange(c change) bool {
	if !syncTables[c.Table] {
		return false
	}
	switch c.Op {
	case "put":
		return c.Key != "" && len(c.Key) <= 300 && len(c.Data) > 0
	case "delete":
		return c.Key != "" && len(c.Key) <= 300
	case "clear":
		return true
	}
	return false
}

type appliedRow struct {
	Table   string `json:"table"`
	Key     string `json:"key"`
	Version int64  `json:"version"`
}

type conflictRow struct {
	Table string `json:"table"`
	Key   string `json:"key"`
}

type mergedRow struct {
	Table   string          `json:"table"`
	Key     string          `json:"key"`
	Version int64           `json:"version"`
	Data    json.RawMessage `json:"data"`
}

// Tables reconciled with a per-field LWW map instead of whole-row CAS.
var lwwTables = map[string]bool{"tasks": true, "projects": true}

/* ---- tag OR-Set (add-wins) ---- */

type tagClock struct {
	A float64 `json:"a"`
	R float64 `json:"r,omitempty"`
}

func asTagClocks(v any) (map[string]tagClock, bool) {
	if v == nil {
		return nil, false
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, false
	}
	var clocks map[string]tagClock
	if err := json.Unmarshal(raw, &clocks); err != nil {
		return nil, false
	}
	return clocks, true
}

// mergeTagSets merges the OR-Set clocks of two rows: per tag, take the max
// of the add and remove clocks; a tag is a member iff its latest add is at
// least as new as its latest remove (add wins ties). Returns the merged
// clocks and the membership list ordered by add time.
func mergeTagSets(a, b map[string]tagClock) (map[string]tagClock, []string) {
	clocks := map[string]tagClock{}
	for id, c := range a {
		clocks[id] = c
	}
	for id, c := range b {
		existing, ok := clocks[id]
		if !ok {
			clocks[id] = c
			continue
		}
		if c.A > existing.A {
			existing.A = c.A
		}
		if c.R > existing.R {
			existing.R = c.R
		}
		clocks[id] = existing
	}
	type member struct {
		id string
		at float64
	}
	members := []member{}
	for id, c := range clocks {
		if c.A >= c.R && c.A > 0 {
			members = append(members, member{id, c.A})
		}
	}
	sort.Slice(members, func(i, j int) bool {
		if members[i].at != members[j].at {
			return members[i].at < members[j].at
		}
		return members[i].id < members[j].id
	})
	ids := make([]string, len(members))
	for i, m := range members {
		ids[i] = m.id
	}
	return clocks, ids
}

func fieldClocks(obj map[string]any) map[string]float64 {
	clocks := map[string]float64{}
	raw, ok := obj["_f"].(map[string]any)
	if !ok {
		return clocks
	}
	for field, v := range raw {
		if t, ok := v.(float64); ok {
			clocks[field] = t
		}
	}
	return clocks
}

/* ---- description text CRDT (positions are client-generated) ---- */

type crdtElement struct {
	P string `json:"p"`
	C string `json:"c"`
	D int    `json:"d,omitempty"`
}

func asCrdt(v any) ([]crdtElement, bool) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, false
	}
	var els []crdtElement
	if err := json.Unmarshal(raw, &els); err != nil {
		return nil, false
	}
	return els, len(els) >= 0 && v != nil
}

// mergeCrdt is a state merge: union by position, tombstones win. This is
// order-independent and idempotent — the CRDT property that makes
// concurrent description edits combine instead of one side losing.
func mergeCrdt(a, b []crdtElement) []crdtElement {
	byP := map[string]crdtElement{}
	for _, el := range a {
		byP[el.P] = el
	}
	for _, el := range b {
		if existing, ok := byP[el.P]; ok {
			if el.D == 1 {
				existing.D = 1
				byP[el.P] = existing
			}
		} else {
			byP[el.P] = el
		}
	}
	out := make([]crdtElement, 0, len(byP))
	for _, el := range byP {
		out = append(out, el)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].P < out[j].P })
	return out
}

func crdtText(els []crdtElement) string {
	var sb strings.Builder
	for _, el := range els {
		if el.D == 0 {
			sb.WriteString(el.C)
		}
	}
	return sb.String()
}

// mergeLWW combines two versions of a row field-by-field: for each field,
// the side whose per-field clock is newer wins (the description CRDT is
// instead merged element-wise). Ties keep the server value.
func mergeLWW(serverData, clientData json.RawMessage) (json.RawMessage, error) {
	var serverObj, clientObj map[string]any
	if err := json.Unmarshal(serverData, &serverObj); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(clientData, &clientObj); err != nil {
		return nil, err
	}
	serverClocks := fieldClocks(serverObj)
	clientClocks := fieldClocks(clientObj)

	fields := map[string]bool{}
	for f := range serverObj {
		fields[f] = true
	}
	for f := range clientObj {
		fields[f] = true
	}
	for f := range serverClocks {
		fields[f] = true
	}
	for f := range clientClocks {
		fields[f] = true
	}
	delete(fields, "_f")
	delete(fields, "_v")

	merged := map[string]any{}
	mergedClocks := map[string]any{}
	for f := range fields {
		st, ct := serverClocks[f], clientClocks[f]
		src := serverObj
		if ct > st {
			src = clientObj
		}
		if v, ok := src[f]; ok {
			merged[f] = v
		}
		// A field absent from the winner stays absent (field deletion),
		// but its clock is kept so the deletion itself wins later merges.
		if st > ct {
			mergedClocks[f] = st
		} else {
			mergedClocks[f] = ct
		}
	}

	// Description: when both sides carry the CRDT, merge it element-wise
	// and re-derive the visible string — concurrent text edits combine.
	if sCrdt, ok := asCrdt(serverObj["descriptionCrdt"]); ok {
		if cCrdt, ok := asCrdt(clientObj["descriptionCrdt"]); ok {
			combined := mergeCrdt(sCrdt, cCrdt)
			merged["descriptionCrdt"] = combined
			text := crdtText(combined)
			if text == "" {
				delete(merged, "description")
			} else {
				merged["description"] = text
			}
		}
	}

	// Tags: when both sides carry OR-Set clocks, merge them element-wise —
	// concurrent tag adds/removes from different devices all survive.
	if sTags, ok := asTagClocks(serverObj["tagClocks"]); ok {
		if cTags, ok := asTagClocks(clientObj["tagClocks"]); ok {
			clocks, members := mergeTagSets(sTags, cTags)
			merged["tagClocks"] = clocks
			merged["tagIds"] = members
		}
	}

	merged["_f"] = mergedClocks
	return json.Marshal(merged)
}

func (s *server) handlePush(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	var body struct {
		ClientID string   `json:"clientId"`
		Changes  []change `json:"changes"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 50<<20)).Decode(&body); err != nil ||
		body.Changes == nil || len(body.Changes) > 10_000 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid changes"})
		return
	}
	for _, c := range body.Changes {
		if !validChange(c) {
			s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid change entry"})
			return
		}
	}
	ctx := r.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		s.fail(w, err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockUser(ctx, tx, uid); err != nil {
		s.fail(w, err)
		return
	}

	applied := []appliedRow{}
	conflicts := []conflictRow{}
	merged := []mergedRow{}
	events := []map[string]any{}

	for _, c := range body.Changes {
		switch c.Op {
		case "put":
			var current int64
			var deleted bool
			var serverData []byte
			err := tx.QueryRow(ctx,
				"SELECT version, deleted, data FROM records WHERE user_id = $1 AND table_name = $2 AND id = $3",
				uid, c.Table, c.Key).Scan(&current, &deleted, &serverData)
			switch {
			case errors.Is(err, pgx.ErrNoRows):
				// New row: only accept as version 1.
				if _, err := tx.Exec(ctx, `
					INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
					VALUES ($1, $2, $3, $4, 1, false, now(), nextval('records_seq'))`,
					uid, c.Table, c.Key, string(c.Data)); err != nil {
					s.fail(w, err)
					return
				}
				applied = append(applied, appliedRow{c.Table, c.Key, 1})
				events = append(events, map[string]any{
					"table": c.Table, "op": "put", "key": c.Key,
					"data": withVersion(c.Data, 1),
				})
			case err != nil:
				s.fail(w, err)
				return
			case deleted:
				// Tombstone wins: no resurrection.
				conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			case c.BaseVersion != current && lwwTables[c.Table]:
				// Concurrent edit on an LWW table: merge field-by-field —
				// both writers' non-overlapping changes survive.
				mergedData, err := mergeLWW(serverData, c.Data)
				if err != nil {
					s.fail(w, err)
					return
				}
				next := current + 1
				if _, err := tx.Exec(ctx, `
					UPDATE records SET data = $4, version = $5, updated_at = now(), seq = nextval('records_seq')
					WHERE user_id = $1 AND table_name = $2 AND id = $3`,
					uid, c.Table, c.Key, string(mergedData), next); err != nil {
					s.fail(w, err)
					return
				}
				withV := withVersion(mergedData, next)
				merged = append(merged, mergedRow{c.Table, c.Key, next, withV})
				events = append(events, map[string]any{
					"table": c.Table, "op": "put", "key": c.Key, "data": withV,
				})
			case c.BaseVersion != current:
				// Stale write on a CAS table: the server state wins; the
				// client re-pulls and converges. Nothing is silently
				// overwritten.
				conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			default:
				next := current + 1
				if _, err := tx.Exec(ctx, `
					UPDATE records SET data = $4, version = $5, updated_at = now(), seq = nextval('records_seq')
					WHERE user_id = $1 AND table_name = $2 AND id = $3`,
					uid, c.Table, c.Key, string(c.Data), next); err != nil {
					s.fail(w, err)
					return
				}
				applied = append(applied, appliedRow{c.Table, c.Key, next})
				events = append(events, map[string]any{
					"table": c.Table, "op": "put", "key": c.Key,
					"data": withVersion(c.Data, next),
				})
			}
		case "delete":
			// Deletes always win and leave a tombstone.
			if _, err := tx.Exec(ctx, `
				INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
				VALUES ($1, $2, $3, 'null'::jsonb, 1, true, now(), nextval('records_seq'))
				ON CONFLICT (table_name, id) DO UPDATE
				SET deleted = true, version = records.version + 1, updated_at = now(), seq = nextval('records_seq')`,
				uid, c.Table, c.Key); err != nil {
				s.fail(w, err)
				return
			}
			events = append(events, map[string]any{"table": c.Table, "op": "delete", "key": c.Key})
		case "clear":
			if _, err := tx.Exec(ctx, `
				UPDATE records SET deleted = true, version = version + 1, updated_at = now(), seq = nextval('records_seq')
				WHERE user_id = $1 AND table_name = $2 AND NOT deleted`,
				uid, c.Table); err != nil {
				s.fail(w, err)
				return
			}
			events = append(events, map[string]any{"table": c.Table, "op": "clear"})
		}
	}
	// Cross-row invariants (focused ⇔ one open session) cannot be enforced
	// by per-row merges; repair them whenever tasks or sessions changed.
	touchedFocus := false
	for _, c := range body.Changes {
		if c.Table == "tasks" || c.Table == "focusSessions" {
			touchedFocus = true
			break
		}
	}
	if touchedFocus {
		repaired, repairEvents, err := repairFocusInvariants(ctx, tx, uid)
		if err != nil {
			s.fail(w, err)
			return
		}
		merged = append(merged, repaired...)
		events = append(events, repairEvents...)
	}

	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}

	if len(events) > 0 {
		payload, _ := json.Marshal(map[string]any{"changes": events})
		s.hub.broadcast(uid, body.ClientID, payload)
	}
	s.writeJSON(w, http.StatusOK, map[string]any{
		"applied": applied, "conflicts": conflicts, "merged": merged,
	})
}

func withVersion(data json.RawMessage, version int64) json.RawMessage {
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return data
	}
	obj["_v"] = version
	out, err := json.Marshal(obj)
	if err != nil {
		return data
	}
	return out
}

/* ---- focus invariant repair ---- */

func newUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

type recordRow struct {
	id      string
	version int64
	data    map[string]any
}

func loadUserRows(ctx context.Context, tx pgx.Tx, uid, table, extraWhere string) ([]recordRow, error) {
	rows, err := tx.Query(ctx,
		"SELECT id, version, data FROM records WHERE user_id = $1 AND table_name = $2 AND NOT deleted"+extraWhere,
		uid, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []recordRow
	for rows.Next() {
		var r recordRow
		var raw []byte
		if err := rows.Scan(&r.id, &r.version, &raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &r.data); err != nil {
			continue
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

// repairFocusInvariants enforces, across whatever concurrent devices did:
//   - open sessions belong to live, focused, unpaused tasks
//   - a focused unpaused task has exactly one open session
//
// Cross-row rules like these cannot be expressed by per-row merges, so the
// server repairs them transactionally after every push that touches tasks
// or sessions. Repaired/created rows are returned so the pushing client
// adopts them; they are also broadcast to other windows.
func repairFocusInvariants(ctx context.Context, tx pgx.Tx, uid string) ([]mergedRow, []map[string]any, error) {
	tasks, err := loadUserRows(ctx, tx, uid, "tasks", "")
	if err != nil {
		return nil, nil, err
	}
	// Only open sessions matter; closed history can be arbitrarily large.
	sessions, err := loadUserRows(ctx, tx, uid, "focusSessions", " AND NOT (data ? 'endedAt')")
	if err != nil {
		return nil, nil, err
	}

	taskByID := map[string]recordRow{}
	for _, t := range tasks {
		taskByID[t.id] = t
	}
	wantsSession := func(t recordRow) bool {
		if str(t.data["status"]) != "focus" {
			return false
		}
		if _, archived := t.data["archivedAt"]; archived {
			return false
		}
		if paused, _ := t.data["focusPaused"].(bool); paused {
			return false
		}
		return true
	}

	now := time.Now().UTC()
	nowISO := now.Format("2006-01-02T15:04:05.000Z")
	var repaired []mergedRow
	var events []map[string]any

	saveRow := func(table string, r recordRow) error {
		raw, err := json.Marshal(r.data)
		if err != nil {
			return err
		}
		next := r.version + 1
		if _, err := tx.Exec(ctx, `
			INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
			VALUES ($1, $2, $3, $4, $5, false, now(), nextval('records_seq'))
			ON CONFLICT (table_name, id) DO UPDATE
			SET data = EXCLUDED.data, version = EXCLUDED.version, updated_at = now(), seq = nextval('records_seq')`,
			uid, table, r.id, string(raw), next); err != nil {
			return err
		}
		withV := withVersion(raw, next)
		repaired = append(repaired, mergedRow{table, r.id, next, withV})
		events = append(events, map[string]any{"table": table, "op": "put", "key": r.id, "data": withV})
		return nil
	}

	closeSession := func(sess recordRow) error {
		started, _ := time.Parse(time.RFC3339, str(sess.data["startedAt"]))
		duration := now.Sub(started).Milliseconds()
		if duration < 0 {
			duration = 0
		}
		sess.data["endedAt"] = nowISO
		sess.data["durationMs"] = duration
		return saveRow("focusSessions", sess)
	}

	openByTask := map[string][]recordRow{}
	for _, sess := range sessions {
		if _, ended := sess.data["endedAt"]; ended {
			continue
		}
		taskID := str(sess.data["taskId"])
		task, exists := taskByID[taskID]
		if !exists || !wantsSession(task) {
			if err := closeSession(sess); err != nil {
				return nil, nil, err
			}
			continue
		}
		openByTask[taskID] = append(openByTask[taskID], sess)
	}

	for taskID, opens := range openByTask {
		if len(opens) <= 1 {
			continue
		}
		// Concurrent double-focus: keep the newest session, close the rest.
		sort.Slice(opens, func(i, j int) bool {
			return str(opens[i].data["startedAt"]) > str(opens[j].data["startedAt"])
		})
		for _, sess := range opens[1:] {
			if err := closeSession(sess); err != nil {
				return nil, nil, err
			}
		}
		openByTask[taskID] = opens[:1]
	}

	for _, t := range tasks {
		if !wantsSession(t) || len(openByTask[t.id]) > 0 {
			continue
		}
		session := recordRow{
			id:      newUUID(),
			version: 0,
			data: map[string]any{
				"id":        "",
				"taskId":    t.id,
				"projectId": str(t.data["projectId"]),
				"startedAt": nowISO,
			},
		}
		session.data["id"] = session.id
		if err := saveRow("focusSessions", session); err != nil {
			return nil, nil, err
		}
	}
	return repaired, events, nil
}

func (s *server) handleEvents(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	flusher, canFlush := w.(http.Flusher)
	if !canFlush {
		s.writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "streaming unsupported"})
		return
	}
	clientID := r.URL.Query().Get("client")
	ch := s.hub.subscribe(uid, clientID)
	defer s.hub.unsubscribe(uid, ch)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, ": connected\n\n")
	flusher.Flush()

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()
	writer := bufio.NewWriter(w)
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case payload := <-ch:
			fmt.Fprintf(writer, "data: %s\n\n", payload)
			_ = writer.Flush()
			flusher.Flush()
		}
	}
}

/* ---------------------------------------------------------------- boot */

func ensureSchema(ctx context.Context, pool *pgxpool.Pool) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS users (
			id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
			username      text UNIQUE NOT NULL,
			password_hash text NOT NULL,
			created_at    timestamptz NOT NULL DEFAULT now()
		)`,
		`CREATE TABLE IF NOT EXISTS sessions (
			token      text PRIMARY KEY,
			user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			created_at timestamptz NOT NULL DEFAULT now()
		)`,
		`CREATE TABLE IF NOT EXISTS records (
			table_name text NOT NULL,
			id         text NOT NULL,
			data       jsonb NOT NULL,
			updated_at timestamptz NOT NULL DEFAULT now(),
			PRIMARY KEY (table_name, id)
		)`,
		`ALTER TABLE records ADD COLUMN IF NOT EXISTS user_id uuid`,
		`ALTER TABLE records ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1`,
		`ALTER TABLE records ADD COLUMN IF NOT EXISTS deleted boolean NOT NULL DEFAULT false`,
		`CREATE INDEX IF NOT EXISTS records_user_idx ON records (user_id, table_name)`,
		// Incremental sync: every accepted write gets a global sequence
		// number; clients pull "changes since cursor" instead of snapshots.
		`CREATE SEQUENCE IF NOT EXISTS records_seq`,
		`ALTER TABLE records ADD COLUMN IF NOT EXISTS seq bigint NOT NULL DEFAULT 0`,
		`UPDATE records SET seq = nextval('records_seq') WHERE seq = 0`,
		`CREATE INDEX IF NOT EXISTS records_user_seq_idx ON records (user_id, seq)`,
	}
	for _, stmt := range statements {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func migratePostgresFiles(ctx context.Context, pool *pgxpool.Pool, store storage) error {
	var exists bool
	err := pool.QueryRow(ctx,
		"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'files')").
		Scan(&exists)
	if err != nil || !exists {
		return err
	}
	rows, err := pool.Query(ctx, "SELECT key, mime_type, bytes FROM files")
	if err != nil {
		return err
	}
	type fileRow struct {
		key, mime string
		body      []byte
	}
	var files []fileRow
	for rows.Next() {
		var f fileRow
		if err := rows.Scan(&f.key, &f.mime, &f.body); err != nil {
			rows.Close()
			return err
		}
		files = append(files, f)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, f := range files {
		if err := store.save(ctx, f.key, f.mime, bytes.NewReader(f.body), int64(len(f.body))); err != nil {
			return err
		}
		if _, err := pool.Exec(ctx, "DELETE FROM files WHERE key = $1", f.key); err != nil {
			return err
		}
	}
	if len(files) > 0 {
		log.Printf("[focus-server] migrated %d file(s) from postgres to object storage", len(files))
	}
	return nil
}

func main() {
	ctx := context.Background()
	port := env("PORT", "3001")
	dbURL := env("DATABASE_URL", "postgres://focus:focus@localhost:5432/focus")

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		log.Fatalf("[focus-server] invalid DATABASE_URL: %v", err)
	}

	driverName := env("STORAGE_DRIVER", "")
	if driverName == "" {
		if os.Getenv("S3_ENDPOINT") != "" {
			driverName = "s3"
		} else {
			driverName = "postgres"
		}
	}
	var store storage
	if driverName == "s3" {
		store, err = newS3Storage(ctx)
		if err != nil {
			log.Fatalf("[focus-server] s3 config: %v", err)
		}
	} else {
		store = &pgStorage{pool: pool}
	}

	for attempt := 1; ; attempt++ {
		err = store.init(ctx)
		if err == nil {
			err = ensureSchema(ctx, pool)
		}
		if err == nil {
			break
		}
		if attempt >= 30 {
			log.Fatalf("[focus-server] init failed: %v", err)
		}
		log.Printf("[focus-server] waiting for backends (%d/30)...", attempt)
		time.Sleep(time.Second)
	}
	if store.name() == "s3" {
		if err := migratePostgresFiles(ctx, pool, store); err != nil {
			log.Printf("[focus-server] postgres migration skipped: %v", err)
		}
	}

	srv := &server{pool: pool, store: store, hub: newHub()}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", srv.handleHealth)
	mux.HandleFunc("GET /api/time", srv.handleTime)
	mux.HandleFunc("POST /api/auth/register", srv.handleRegister)
	mux.HandleFunc("POST /api/auth/login", srv.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", srv.handleLogout)
	mux.HandleFunc("GET /api/me", srv.handleMe)
	mux.HandleFunc("PUT /api/files/{key}", srv.handlePutFile)
	mux.HandleFunc("GET /api/files/{key}", srv.handleGetFile)
	mux.HandleFunc("DELETE /api/files/{key}", srv.handleDeleteFile)
	mux.HandleFunc("GET /api/sync/snapshot", srv.handleSnapshot)
	mux.HandleFunc("GET /api/sync/changes", srv.handleChanges)
	mux.HandleFunc("POST /api/sync/push", srv.handlePush)
	mux.HandleFunc("GET /api/sync/events", srv.handleEvents)

	log.Printf("[focus-server] multi-user API listening on :%s (driver: %s)", port, store.name())
	if err := http.ListenAndServe(fmt.Sprintf(":%s", port), mux); err != nil {
		log.Fatal(err)
	}
}
