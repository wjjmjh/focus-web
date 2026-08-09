// Focus storage & sync server.
//
// Same-origin API in front of the storage backends:
//   - file bytes  → S3-compatible object storage (SeaweedFS), or Postgres
//     bytea rows with STORAGE_DRIVER=postgres
//   - app data    → Postgres "records" table (system of record; the web
//     client keeps IndexedDB as its local replica and syncs via
//     /api/sync/snapshot + /api/sync/push)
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
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var keyPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,200}$`)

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

// parseSize understands "200mb", "1gb", "512kb" or plain bytes.
func parseSize(s string) int64 {
	s = strings.ToLower(strings.TrimSpace(s))
	mult := int64(1)
	switch {
	case strings.HasSuffix(s, "gb"):
		mult, s = 1<<30, strings.TrimSuffix(s, "gb")
	case strings.HasSuffix(s, "mb"):
		mult, s = 1<<20, strings.TrimSuffix(s, "mb")
	case strings.HasSuffix(s, "kb"):
		mult, s = 1<<10, strings.TrimSuffix(s, "kb")
	}
	n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64)
	if err != nil || n <= 0 {
		return 200 << 20
	}
	return n * mult
}

/* ------------------------------------------------------------- storage */

type storage interface {
	name() string
	init(ctx context.Context) error
	health(ctx context.Context) error
	save(ctx context.Context, key, mime string, body []byte) error
	// get returns (mime, reader, found).
	get(ctx context.Context, key string) (string, io.ReadCloser, bool, error)
	delete(ctx context.Context, key string) error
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

func (p *pgStorage) health(ctx context.Context) error {
	return p.pool.Ping(ctx)
}

func (p *pgStorage) save(ctx context.Context, key, mime string, body []byte) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO files (key, mime_type, bytes) VALUES ($1, $2, $3)
		ON CONFLICT (key) DO UPDATE SET mime_type = EXCLUDED.mime_type, bytes = EXCLUDED.bytes`,
		key, mime, body)
	return err
}

func (p *pgStorage) get(ctx context.Context, key string) (string, io.ReadCloser, bool, error) {
	var mime string
	var body []byte
	err := p.pool.QueryRow(ctx,
		"SELECT mime_type, bytes FROM files WHERE key = $1", key).Scan(&mime, &body)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, false, nil
	}
	if err != nil {
		return "", nil, false, err
	}
	return mime, io.NopCloser(bytes.NewReader(body)), true, nil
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

func (s *s3Storage) save(ctx context.Context, key, mime string, body []byte) error {
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      &s.bucket,
		Key:         &key,
		Body:        bytes.NewReader(body),
		ContentType: &mime,
	})
	return err
}

func (s *s3Storage) get(ctx context.Context, key string) (string, io.ReadCloser, bool, error) {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &s.bucket, Key: &key})
	if err != nil {
		if isS3Code(err, "NoSuchKey") {
			return "", nil, false, nil
		}
		return "", nil, false, err
	}
	mime := "application/octet-stream"
	if out.ContentType != nil {
		mime = *out.ContentType
	}
	return mime, out.Body, true, nil
}

func (s *s3Storage) delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &key})
	return err
}

/* ------------------------------------------------------------- server */

type server struct {
	pool    *pgxpool.Pool
	store   storage
	maxSize int64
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
	s.writeJSON(w, status, map[string]any{"ok": storageOk, "storage": storageName, "sync": syncOk})
}

func (s *server) fileKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := r.PathValue("key")
	if !keyPattern.MatchString(key) {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid key"})
		return "", false
	}
	return key, true
}

func (s *server) handlePutFile(w http.ResponseWriter, r *http.Request) {
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, s.maxSize))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			s.writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "file too large"})
			return
		}
		s.fail(w, err)
		return
	}
	if len(body) == 0 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty body"})
		return
	}
	mime := r.Header.Get("Content-Type")
	if mime == "" {
		mime = "application/octet-stream"
	}
	if err := s.store.save(r.Context(), key, mime, body); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleGetFile(w http.ResponseWriter, r *http.Request) {
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	mime, body, found, err := s.store.get(r.Context(), key)
	if err != nil {
		s.fail(w, err)
		return
	}
	if !found {
		s.writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	defer body.Close()
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	_, _ = io.Copy(w, body)
}

func (s *server) handleDeleteFile(w http.ResponseWriter, r *http.Request) {
	key, ok := s.fileKey(w, r)
	if !ok {
		return
	}
	if err := s.store.delete(r.Context(), key); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) handleSnapshot(w http.ResponseWriter, r *http.Request) {
	rows, err := s.pool.Query(r.Context(), "SELECT table_name, data::text FROM records")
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
	s.writeJSON(w, http.StatusOK, map[string]any{"tables": tables})
}

type change struct {
	Table string          `json:"table"`
	Op    string          `json:"op"`
	Key   string          `json:"key"`
	Data  json.RawMessage `json:"data"`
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

func (s *server) handlePush(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Changes []change `json:"changes"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 50<<20))
	if err := decoder.Decode(&body); err != nil || body.Changes == nil || len(body.Changes) > 10_000 {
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
	for _, c := range body.Changes {
		switch c.Op {
		case "put":
			_, err = tx.Exec(ctx, `
				INSERT INTO records (table_name, id, data, updated_at) VALUES ($1, $2, $3, now())
				ON CONFLICT (table_name, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
				c.Table, c.Key, string(c.Data))
		case "delete":
			_, err = tx.Exec(ctx, "DELETE FROM records WHERE table_name = $1 AND id = $2", c.Table, c.Key)
		case "clear":
			_, err = tx.Exec(ctx, "DELETE FROM records WHERE table_name = $1", c.Table)
		}
		if err != nil {
			s.fail(w, err)
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

/* ---------------------------------------------------------------- boot */

func ensureSyncSchema(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS records (
			table_name text NOT NULL,
			id         text NOT NULL,
			data       jsonb NOT NULL,
			updated_at timestamptz NOT NULL DEFAULT now(),
			PRIMARY KEY (table_name, id)
		)`)
	return err
}

// Any file bytes previously stored in Postgres move to object storage on
// boot, so existing workspaces upgrade transparently.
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
		if err := store.save(ctx, f.key, f.mime, f.body); err != nil {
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
	maxSize := parseSize(env("MAX_FILE_SIZE", "200mb"))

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

	// Dependencies may still be starting (docker compose); retry briefly.
	for attempt := 1; ; attempt++ {
		err = store.init(ctx)
		if err == nil {
			break
		}
		if attempt >= 30 {
			log.Fatalf("[focus-server] storage init failed: %v", err)
		}
		log.Printf("[focus-server] waiting for storage backend (%d/30)...", attempt)
		time.Sleep(time.Second)
	}
	if err := ensureSyncSchema(ctx, pool); err != nil {
		log.Printf("[focus-server] sync schema unavailable: %v", err)
	}
	if store.name() == "s3" {
		if err := migratePostgresFiles(ctx, pool, store); err != nil {
			log.Printf("[focus-server] postgres migration skipped: %v", err)
		}
	}

	srv := &server{pool: pool, store: store, maxSize: maxSize}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", srv.handleHealth)
	mux.HandleFunc("PUT /api/files/{key}", srv.handlePutFile)
	mux.HandleFunc("GET /api/files/{key}", srv.handleGetFile)
	mux.HandleFunc("DELETE /api/files/{key}", srv.handleDeleteFile)
	mux.HandleFunc("GET /api/sync/snapshot", srv.handleSnapshot)
	mux.HandleFunc("POST /api/sync/push", srv.handlePush)

	log.Printf("[focus-server] file storage & sync API listening on :%s (driver: %s)", port, store.name())
	if err := http.ListenAndServe(fmt.Sprintf(":%s", port), mux); err != nil {
		log.Fatal(err)
	}
}
