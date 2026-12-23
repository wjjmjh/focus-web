// Focus storage & sync server.
//
//   - accounts & cookie sessions (bcrypt) - every workspace is per-user
//   - app data     → Postgres "records" (system of record; versioned rows,
//     tombstoned deletes, compare-and-set pushes - no silent clobbering)
//   - live updates → per-user SSE hub (/api/sync/events)
//   - file bytes   → S3-compatible object storage (SeaweedFS), keys
//     namespaced per user; or Postgres bytea with STORAGE_DRIVER=postgres
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	smithyhttp "github.com/aws/smithy-go/transport/http"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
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
	"comments":       true,
	"settings":       true,
}

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

/* ------------------------------------------------------------- storage */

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

func (p *pgStorage) stat(ctx context.Context, key string) (int64, bool, error) {
	var size int64
	err := p.pool.QueryRow(ctx,
		"SELECT length(bytes) FROM files WHERE key = $1", key).Scan(&size)
	if errors.Is(err, pgx.ErrNoRows) {
		return -1, false, nil
	}
	if err != nil {
		return -1, false, err
	}
	return size, true, nil
}

func (p *pgStorage) exists(ctx context.Context, key string) (bool, error) {
	var found bool
	err := p.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM files WHERE key = $1)", key).Scan(&found)
	return found, err
}

func (p *pgStorage) list(ctx context.Context, prefix string) ([]storedObject, error) {
	rows, err := p.pool.Query(ctx,
		"SELECT key, created_at FROM files WHERE key LIKE $1 || '%'", prefix)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []storedObject
	for rows.Next() {
		var o storedObject
		if err := rows.Scan(&o.key, &o.modified); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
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

func (s *s3Storage) stat(ctx context.Context, key string) (int64, bool, error) {
	out, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &s.bucket, Key: &key})
	if err != nil {
		if isS3Code(err, "NotFound", "NoSuchKey") {
			return -1, false, nil
		}
		var respErr *smithyhttp.ResponseError
		if errors.As(err, &respErr) && respErr.HTTPStatusCode() == 404 {
			return -1, false, nil
		}
		return -1, false, err
	}
	size := int64(-1)
	if out.ContentLength != nil {
		size = *out.ContentLength
	}
	return size, true, nil
}

func (s *s3Storage) exists(ctx context.Context, key string) (bool, error) {
	_, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &s.bucket, Key: &key})
	if err != nil {
		if isS3Code(err, "NotFound", "NoSuchKey") {
			return false, nil
		}
		// HeadObject errors often surface as generic 404s without a code.
		var respErr *smithyhttp.ResponseError
		if errors.As(err, &respErr) && respErr.HTTPStatusCode() == 404 {
			return false, nil
		}
		return false, err
	}
	return true, nil
}

func (s *s3Storage) list(ctx context.Context, prefix string) ([]storedObject, error) {
	var out []storedObject
	var token *string
	for {
		page, err := s.client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{
			Bucket: &s.bucket, Prefix: &prefix, ContinuationToken: token,
		})
		if err != nil {
			return nil, err
		}
		for _, obj := range page.Contents {
			o := storedObject{key: *obj.Key}
			if obj.LastModified != nil {
				o.modified = *obj.LastModified
			}
			out = append(out, o)
		}
		if page.IsTruncated == nil || !*page.IsTruncated {
			return out, nil
		}
		token = page.NextContinuationToken
	}
}

/* ------------------------------------------------------------ SSE hub */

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
		default:
			// Slow consumer: disconnect it so its EventSource reconnects
			// and catches up from its cursor - silence would leave it
			// unaware it missed anything (F05).
			delete(h.conns[userID], ch)
			close(ch)
		}
	}
}

/* ------------------------------------------------------------- server */

type server struct {
	pool    *pgxpool.Pool
	store   storage
	hub     *hub
	limiter *rateLimiter
	// Optional per-file upload cap from MAX_FILE_SIZE ("500mb", "2gb").
	// 0 means unlimited - the operator's default for this deployment.
	maxFileSize int64
}

func (s *server) writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *server) writeError(w http.ResponseWriter, status int, code, msg string) {
	s.writeJSON(w, status, map[string]string{"error": msg, "code": code})
}

func (s *server) fail(w http.ResponseWriter, err error) {
	log.Printf("[focus-server] error: %v", err)
	s.writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
}

/* ---- auth ---- */

func (s *server) setSessionCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "focus_session",
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   env("COOKIE_SECURE", "") == "true",
		MaxAge:   60 * 60 * 24 * 365,
	})
}

// userID returns the authenticated user id or "".
func (s *server) userID(r *http.Request) string {
	c, err := r.Cookie("focus_session")
	if err != nil || c.Value == "" {
		return ""
	}
	var id string
	err = s.pool.QueryRow(r.Context(), `
		SELECT user_id FROM sessions
		WHERE token = $1
		  AND created_at > now() - interval '365 days'
		  AND last_seen  > now() - interval '60 days'`, c.Value).Scan(&id)
	if err != nil {
		return ""
	}
	// Sliding idle window, touched at most hourly to avoid a write per request.
	_, _ = s.pool.Exec(r.Context(), `
		UPDATE sessions SET last_seen = now()
		WHERE token = $1 AND last_seen < now() - interval '1 hour'`, c.Value)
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

/**
 * Fixed-window rate limiter for authentication attempts (S03): per
 * client+username, generous enough for humans, hostile to guessing.
 */
func (rl *rateLimiter) allow(key string, limit int, window time.Duration) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	now := time.Now()
	b := rl.buckets[key]
	if b == nil || now.Sub(b.start) > window {
		// Opportunistic sweep keeps the map bounded.
		if len(rl.buckets) > 10_000 {
			for k, v := range rl.buckets {
				if now.Sub(v.start) > window {
					delete(rl.buckets, k)
				}
			}
		}
		rl.buckets[key] = &rateBucket{count: 1, start: now}
		return true
	}
	b.count++
	return b.count <= limit
}

func (s *server) readCredentials(w http.ResponseWriter, r *http.Request) (credentialsBody, bool) {
	var body credentialsBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return body, false
	}
	body.Username = strings.ToLower(strings.TrimSpace(body.Username))
	if !usernamePattern.MatchString(body.Username) {
		s.writeError(w, http.StatusBadRequest, "invalid_username", "username must be 2-40 letters, digits, . _ -")
		return body, false
	}
	if body.Password == "" {
		s.writeError(w, http.StatusBadRequest, "invalid_password", "password is required")
		return body, false
	}
	return body, true
}

// newPasswordOK enforces the policy for NEW passwords only - existing
// accounts with shorter passwords can still sign in (S04). The upper bound
// is bcrypt's 72-byte input limit, reported as validation instead of a 500.
/* ---- restore (F06) ---- */

// handleRestore atomically replaces the caller's workspace with a verified
// dataset. File objects are uploaded by the client BEFORE this call; the
// request lists them and each must exist. On success the user's sync
// generation is bumped, which forces every device to take a fresh
// snapshot - deltas cannot describe a workspace swap. Old objects that the
// new workspace does not reference are queued for deferred cleanup.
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
		// Wire-protocol version (A5/T04): bumped to 3 when generation
		// fencing became mandatory - protocol-2 clients (no fencing) are
		// locked out by their own exact-match check, and their writes are
		// refused by the generation_required guard regardless.
		"protocol": 3,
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

// SVG is excluded because it can carry script.
/* ---- sync ---- */

// lockUser serializes a user's sync operations for the transaction's
// lifetime. This makes the change cursor airtight: no write for this user
// can commit with a lower sequence number after a reader has computed the
// cursor, so "changes since cursor" can never skip a row.
// Tables reconciled with a per-field LWW map instead of whole-row CAS.
var lwwTables = map[string]bool{"tasks": true, "projects": true}

/* ---- tag OR-Set (add-wins) ---- */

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
// order-independent and idempotent - the CRDT property that makes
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
/* ---- focus invariant repair ---- */

// Cross-row rules like these cannot be expressed by per-row merges, so the
// server repairs them transactionally after every push that touches tasks
// or sessions. Repaired/created rows are returned so the pushing client
// adopts them; they are also broadcast to other windows.
// repairFocusInvariants restores focused ⇔ one-open-session. With a
// non-empty taskIDs scope only those tasks and their open sessions are
// examined (P05); an empty scope means a full pass.
// Idempotent: a missing object just clears its row.
/* ---------------------------------------------------------------- boot */

// Migrations are numbered and recorded, applied one transaction each under
// an advisory lock so concurrent instances cannot interleave DDL (O04).
// Entries are append-only: never edit an applied migration, add a new one.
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
	if driverName != "s3" && driverName != "postgres" {
		log.Fatalf("[focus-server] unsupported STORAGE_DRIVER %q (supported: s3, postgres)", driverName)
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
	// Adapter smoke test (O10): a real write/read/delete round trip, so a
	// misconfigured "S3-compatible" target fails loudly at startup instead
	// of on the first user upload.
	if err := storageSmokeTest(ctx, store); err != nil {
		log.Fatalf("[focus-server] storage smoke test failed: %v", err)
	}
	if store.name() == "s3" {
		if err := migratePostgresFiles(ctx, pool, store); err != nil {
			log.Printf("[focus-server] postgres migration skipped: %v", err)
		}
	}
	if err := migrateLegacyFileOwnership(ctx, pool, store); err != nil {
		log.Printf("[focus-server] legacy file ownership migration incomplete: %v", err)
	}

	srv := &server{pool: pool, store: store, hub: newHub(), limiter: newRateLimiter(), maxFileSize: parseSize(os.Getenv("MAX_FILE_SIZE"))}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", srv.handleHealth)
	mux.HandleFunc("GET /api/time", srv.handleTime)
	mux.HandleFunc("POST /api/auth/register", srv.handleRegister)
	mux.HandleFunc("POST /api/auth/login", srv.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", srv.handleLogout)
	mux.HandleFunc("POST /api/auth/password", srv.handleChangePassword)
	mux.HandleFunc("POST /api/restore", srv.handleRestore)
	mux.HandleFunc("GET /api/me", srv.handleMe)
	mux.HandleFunc("PUT /api/files/{key}", srv.handlePutFile)
	mux.HandleFunc("GET /api/files/{key}", srv.handleGetFile)
	mux.HandleFunc("DELETE /api/files/{key}", srv.handleDeleteFile)
	mux.HandleFunc("GET /api/sync/snapshot", srv.handleSnapshot)
	mux.HandleFunc("GET /api/sync/changes", srv.handleChanges)
	mux.HandleFunc("POST /api/sync/push", srv.handlePush)
	mux.HandleFunc("GET /api/sync/events", srv.handleEvents)

	// Background maintenance: expired sessions/ops at startup and daily;
	// deferred file cleanup hourly; orphan objects daily (D01/D02).
	sweepExpired(ctx, pool)
	go func() {
		hourly := time.NewTicker(time.Hour)
		daily := time.NewTicker(24 * time.Hour)
		for {
			select {
			case <-hourly.C:
				srv.runFileCleanup(ctx)
			case <-daily.C:
				sweepExpired(ctx, pool)
				srv.sweepOrphanObjects(ctx)
			}
		}
	}()

	handler := withRequestLogging(withCSRFGuard(mux))

	// Header/idle limits and graceful shutdown; no blanket write timeout -
	// SSE streams and large uploads/downloads are long-lived by design (O02).
	httpSrv := &http.Server{
		Addr:              fmt.Sprintf(":%s", port),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	shutdownCtx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-shutdownCtx.Done()
		log.Printf("[focus-server] shutting down")
		graceCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(graceCtx)
		pool.Close()
	}()
	log.Printf("[focus-server] multi-user API listening on :%s (driver: %s)", port, store.name())
	if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

/* ------------------------------------------------------- http middleware */

// withCSRFGuard rejects state-changing requests the browser itself labels
// cross-site (S05). Sec-Fetch-Site is browser-controlled metadata; requests
// without it (curl, the desktop shell) pass - SameSite=Lax cookies remain
// the base layer.
func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// withRequestLogging emits one structured line per request: method, path,
// status, duration. Never bodies, tokens, or user content (O08/S10).
