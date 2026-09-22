package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/jackc/pgx/v5/pgxpool"
)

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
	exists(ctx context.Context, key string) (bool, error)
	// stat returns the stored size (-1 when unknown) and existence.
	stat(ctx context.Context, key string) (int64, bool, error)
	// list returns every stored object key with the given prefix and its
	// modification time ("" = all objects).
	list(ctx context.Context, prefix string) ([]storedObject, error)
}

type storedObject struct {
	key      string
	modified time.Time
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

func migratePostgresFiles(ctx context.Context, pool *pgxpool.Pool, store storage) error {
	var exists bool
	err := pool.QueryRow(ctx,
		"SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'files')").
		Scan(&exists)
	if err != nil || !exists {
		return err
	}
	// Bounded batches: each row is moved and checkpointed (deleted) before
	// the next batch loads, so memory stays flat and a crash resumes where
	// it stopped (P07).
	migrated := 0
	for {
		type fileRow struct {
			key, mime string
			body      []byte
		}
		var files []fileRow
		rows, err := pool.Query(ctx, "SELECT key, mime_type, bytes FROM files LIMIT 100")
		if err != nil {
			return err
		}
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
		if len(files) == 0 {
			break
		}
		for _, f := range files {
			if err := store.save(ctx, f.key, f.mime, bytes.NewReader(f.body), int64(len(f.body))); err != nil {
				return err
			}
			if _, err := pool.Exec(ctx, "DELETE FROM files WHERE key = $1", f.key); err != nil {
				return err
			}
			migrated++
		}
	}
	if migrated > 0 {
		log.Printf("[focus-server] migrated %d file(s) from postgres to object storage", migrated)
	}
	return nil
}

func storageSmokeTest(ctx context.Context, store storage) error {
	const key = "__smoke__"
	payload := []byte("focus-storage-smoke")
	if err := store.save(ctx, key, "text/plain", bytes.NewReader(payload), int64(len(payload))); err != nil {
		return fmt.Errorf("save: %w", err)
	}
	obj, found, err := store.get(ctx, key, "")
	if err != nil || !found {
		return fmt.Errorf("get: found=%v err=%w", found, err)
	}
	got, err := io.ReadAll(obj.body)
	obj.body.Close()
	if err != nil || string(got) != string(payload) {
		return fmt.Errorf("read back mismatch: %w", err)
	}
	if err := store.delete(ctx, key); err != nil {
		return fmt.Errorf("delete: %w", err)
	}
	return nil
}
