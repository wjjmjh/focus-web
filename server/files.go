package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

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
	// Keys are immutable (clients cache them for a year): re-uploading an
	// existing key is a no-op ack, never an overwrite (D06). Restores that
	// re-upload identical content become idempotent for free.
	if size, already, err := s.store.stat(r.Context(), uid+"/"+key); err == nil && already {
		// Same length → idempotent re-upload of the same content: ack.
		// Different length → the caller is trying to change an immutable
		// object: refuse loudly instead of silently keeping the old bytes.
		if r.ContentLength > 0 && size >= 0 && size != r.ContentLength {
			s.writeError(w, http.StatusConflict, "immutable_conflict",
				"a different file already exists under this key")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	body := io.Reader(r.Body)
	if s.maxFileSize > 0 {
		if r.ContentLength > s.maxFileSize {
			// Early rejection: nothing is read or stored.
			s.writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "file too large"})
			return
		}
		body = http.MaxBytesReader(w, r.Body, s.maxFileSize)
	}
	mime := r.Header.Get("Content-Type")
	if mime == "" {
		mime = "application/octet-stream"
	}
	// The body is streamed straight into storage; with no configured limit
	// nothing caps the size.
	if err := s.store.save(r.Context(), uid+"/"+key, mime, body, r.ContentLength); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			s.writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "file too large"})
			return
		}
		s.fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// inlineSafeMime lists the only types the browser may render in place;
func inlineSafeMime(mime string) bool {
	if mime == "image/svg+xml" {
		return false
	}
	return strings.HasPrefix(mime, "image/") ||
		strings.HasPrefix(mime, "video/") ||
		strings.HasPrefix(mime, "audio/")
}

// migrateLegacyFileOwnership moves pre-auth objects stored at bare keys
// into their owner's namespace, using the attachment records (which carry
// both owner and storage key) as the authoritative ownership map. After
// this, bare-key access is gone entirely.
func migrateLegacyFileOwnership(ctx context.Context, pool *pgxpool.Pool, store storage) error {
	rows, err := pool.Query(ctx, `
		SELECT user_id::text,
		       data->>'storageKey' AS storage_key,
		       COALESCE(data->>'thumbKey', '') AS thumb_key
		FROM records
		WHERE table_name = 'attachments' AND NOT deleted AND user_id IS NOT NULL`)
	if err != nil {
		return err
	}
	type ref struct{ uid, key string }
	var refs []ref
	for rows.Next() {
		var uid, key, thumb string
		if err := rows.Scan(&uid, &key, &thumb); err != nil {
			rows.Close()
			return err
		}
		if key != "" {
			refs = append(refs, ref{uid, key})
		}
		if thumb != "" {
			refs = append(refs, ref{uid, thumb})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	moved := 0
	for _, r := range refs {
		obj, found, err := store.get(ctx, r.key, "")
		if err != nil || !found {
			continue // no bare-key object: nothing to migrate
		}
		owned, alreadyOwned, err := store.get(ctx, r.uid+"/"+r.key, "")
		if err == nil && alreadyOwned {
			owned.body.Close()
			obj.body.Close()
			// The owned copy is authoritative; drop the stale bare object.
			_ = store.delete(ctx, r.key)
			continue
		}
		if err := store.save(ctx, r.uid+"/"+r.key, obj.mime, obj.body, obj.length); err != nil {
			obj.body.Close()
			return err
		}
		obj.body.Close()
		if err := store.delete(ctx, r.key); err != nil {
			return err
		}
		moved++
	}
	if moved > 0 {
		log.Printf("[focus-server] migrated %d legacy file(s) into owner namespaces", moved)
	}
	return nil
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
	// Cache identity (R08): the client appends its full account id so the
	// browser HTTP cache cannot serve one account's bytes to another. A
	// mismatched id is a foreign account's stale URL. Legacy URLs without
	// the parameter still work but are served uncacheable, so they retire
	// from every HTTP cache instead of lingering for a year.
	acct := r.URL.Query().Get("acct")
	if acct != "" && acct != uid && !strings.HasPrefix(uid, acct) {
		s.writeError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	byteRange := r.Header.Get("Range")
	// Only the owner's namespace is consulted: knowing another account's
	// object key must never grant access. Pre-auth files are moved into
	// their owner's namespace by the startup migration.
	obj, found, err := s.store.get(r.Context(), uid+"/"+key, byteRange)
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
	if acct == "" {
		// Legacy unscoped URL: serve, but never cache — its cache identity
		// is not account-scoped (R08 retirement path).
		h.Set("Cache-Control", "private, no-store")
	} else {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	h.Set("Accept-Ranges", "bytes")
	// Uploaded content is untrusted: never let it run with this origin's
	// authority. The sandbox CSP neutralizes scripts if something active is
	// ever rendered; nosniff stops MIME guessing; anything that is not a
	// safe inline media type is offered as a download instead.
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")
	if !inlineSafeMime(obj.mime) {
		h.Set("Content-Disposition", "attachment")
	}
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
	w.WriteHeader(http.StatusNoContent)
}

func queueAttachmentCleanup(ctx context.Context, tx pgx.Tx, uid, attachmentID string) error {
	var raw []byte
	err := tx.QueryRow(ctx, `
		SELECT data FROM records
		WHERE user_id = $1 AND table_name = 'attachments' AND id = $2 AND NOT deleted`,
		uid, attachmentID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return nil
	}
	for _, field := range []string{"storageKey", "thumbKey"} {
		if key, _ := obj[field].(string); key != "" {
			if _, err := tx.Exec(ctx, `
				INSERT INTO file_cleanup (object_key) VALUES ($1) ON CONFLICT DO NOTHING`,
				uid+"/"+key); err != nil {
				return err
			}
		}
	}
	return nil
}

// runFileCleanup deletes queued objects whose grace period has passed.
func (s *server) runFileCleanup(ctx context.Context) {
	rows, err := s.pool.Query(ctx, `
		SELECT object_key FROM file_cleanup WHERE queued_at < now() - interval '24 hours'`)
	if err != nil {
		log.Printf("[focus-server] file cleanup query: %v", err)
		return
	}
	var keys []string
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			rows.Close()
			return
		}
		keys = append(keys, k)
	}
	rows.Close()
	removed := 0
	for _, k := range keys {
		deleted, err := s.cleanupOneObject(ctx, k)
		if err != nil {
			log.Printf("[focus-server] file cleanup of %s: %v", k, err)
			continue
		}
		if deleted {
			removed++
		}
	}
	if removed > 0 {
		log.Printf("[focus-server] cleaned up %d deleted attachment object(s)", removed)
	}
}

// cleanupOneObject removes one queued object — unless a live attachment
// references it again (a restore can resurrect a deleted attachment during
// the grace period, R07). The reference check and queue-row removal run in
// one transaction holding the owner's user lock, so they cannot race a
// concurrent restore or push; the object delete afterwards is safe because
// the queue row is gone and any later re-reference re-verifies existence.
func (s *server) cleanupOneObject(ctx context.Context, objectKey string) (bool, error) {
	uid, bareKey, found := strings.Cut(objectKey, "/")
	if !found {
		// Not user-namespaced (should not happen): drop the row only.
		_, err := s.pool.Exec(ctx, "DELETE FROM file_cleanup WHERE object_key = $1", objectKey)
		return false, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockUser(ctx, tx, uid); err != nil {
		return false, err
	}
	var referenced bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM records
		WHERE user_id = $1 AND table_name = 'attachments' AND NOT deleted
		  AND (data->>'storageKey' = $2 OR data->>'thumbKey' = $2))`,
		uid, bareKey).Scan(&referenced); err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM file_cleanup WHERE object_key = $1", objectKey); err != nil {
		return false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return false, err
	}
	if referenced {
		return false, nil
	}
	if err := s.store.delete(ctx, objectKey); err != nil {
		// The queue row is gone but the object survived: the weekly orphan
		// sweep is the safety net.
		return false, err
	}
	return true, nil
}

// sweepOrphanObjects removes stored objects that no live attachment record
// references and that are old enough to not be an in-flight upload (D02).
func (s *server) sweepOrphanObjects(ctx context.Context) {
	objects, err := s.store.list(ctx, "")
	if err != nil {
		log.Printf("[focus-server] orphan scan list: %v", err)
		return
	}
	rows, err := s.pool.Query(ctx, `
		SELECT user_id::text, data->>'storageKey', COALESCE(data->>'thumbKey', '')
		FROM records WHERE table_name = 'attachments' AND NOT deleted AND user_id IS NOT NULL`)
	if err != nil {
		log.Printf("[focus-server] orphan scan records: %v", err)
		return
	}
	referenced := map[string]bool{}
	for rows.Next() {
		var uid, key, thumb string
		if err := rows.Scan(&uid, &key, &thumb); err != nil {
			rows.Close()
			return
		}
		if key != "" {
			referenced[uid+"/"+key] = true
			referenced[key] = true // pre-migration location, if any remains
		}
		if thumb != "" {
			referenced[uid+"/"+thumb] = true
			referenced[thumb] = true
		}
	}
	rows.Close()
	removed := 0
	for _, obj := range objects {
		if referenced[obj.key] || time.Since(obj.modified) < 7*24*time.Hour {
			continue
		}
		if err := s.store.delete(ctx, obj.key); err == nil {
			removed++
		}
	}
	if removed > 0 {
		log.Printf("[focus-server] removed %d orphaned object(s)", removed)
	}
}
