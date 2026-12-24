package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type hub struct {
	mu    sync.Mutex
	conns map[string]map[chan []byte]string // userID -> conn -> clientID
}

func newHub() *hub {
	return &hub{conns: map[string]map[chan []byte]string{}}
}

func (s *server) handleRestore(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	var body struct {
		Tables    map[string][]json.RawMessage `json:"tables"`
		Files     []string                     `json:"files"`
		Checksums map[string]string            `json:"checksums"`
		OpID      string                       `json:"opId"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 200<<20)).Decode(&body); err != nil {
		s.writeError(w, http.StatusBadRequest, "invalid_body", "invalid restore payload")
		return
	}
	if len(body.Files) > 100_000 {
		s.writeError(w, http.StatusBadRequest, "invalid_body", "too many files")
		return
	}
	if body.OpID != "" && !opIDPattern.MatchString(body.OpID) {
		s.writeError(w, http.StatusBadRequest, "invalid_body", "invalid opId")
		return
	}
	// The activation identity is bound to this exact payload (T03): the
	// same id with a different dataset is a client bug, and two concurrent
	// requests with the same unseen id must activate exactly once - the
	// duplicate check therefore happens INSIDE the locked transaction.
	restoreHash := func() string {
		h := sha256.New()
		for _, table := range []string{"projects", "tasks", "tags", "focusSessions", "taskActivities", "attachments", "comments", "settings"} {
			for _, raw := range body.Tables[table] {
				h.Write(raw)
				h.Write([]byte{0})
			}
		}
		return hex.EncodeToString(h.Sum(nil))
	}()
	// Validate every row with the same contract as pushes; reject the whole
	// restore before any destructive work.
	type stagedRow struct {
		table string
		key   string
		data  json.RawMessage
	}
	var staged []stagedRow
	for table, rows := range body.Tables {
		if !syncTables[table] {
			s.writeError(w, http.StatusBadRequest, "invalid_change", "unknown table "+table)
			return
		}
		idField := "id"
		if table == "settings" {
			idField = "key"
		}
		for _, raw := range rows {
			var obj map[string]any
			if err := json.Unmarshal(raw, &obj); err != nil {
				s.writeError(w, http.StatusBadRequest, "invalid_change", "malformed row in "+table)
				return
			}
			key, _ := obj[idField].(string)
			c := change{Table: table, Op: "put", Key: key, Data: raw}
			if msg := validateChange(c); msg != "" {
				s.writeError(w, http.StatusBadRequest, "invalid_change",
					fmt.Sprintf("invalid %s row: %s", table, msg))
				return
			}
			staged = append(staged, stagedRow{table, key, raw})
		}
	}
	// The whole relationship graph is validated before any destructive
	// work - restore is the one endpoint that replaces everything, so a
	// dangling reference here would corrupt the replacement (R10).
	if msg := validateRestoreGraph(body.Tables); msg != "" {
		s.writeError(w, http.StatusBadRequest, "invalid_change", msg)
		return
	}
	// Required objects are derived from the restored attachment rows -
	// never trusted from the caller's list (R10). The caller may not stage
	// unrelated objects either; they would become instant orphans.
	requiredKeys := requiredFileKeys(body.Tables)
	for _, key := range body.Files {
		if !keyPattern.MatchString(key) {
			s.writeError(w, http.StatusBadRequest, "invalid_body", "invalid file key")
			return
		}
		if !requiredKeys[key] {
			s.writeError(w, http.StatusBadRequest, "invalid_body",
				"staged file is not referenced by the restored workspace: "+key)
			return
		}
	}
	for key := range requiredKeys {
		found, err := s.store.exists(r.Context(), uid+"/"+key)
		if err != nil {
			s.fail(w, err)
			return
		}
		if !found {
			s.writeError(w, http.StatusConflict, "missing_file",
				"restore file not uploaded: "+key)
			return
		}
		// Staged object identity: when the client provides a checksum, the
		// stored bytes must match it - an immutable-PUT ack against an
		// older object with the same key is caught here (R10/D06).
		if want := body.Checksums[key]; want != "" {
			got, err := s.objectSHA256(r.Context(), uid+"/"+key)
			if err != nil {
				s.fail(w, err)
				return
			}
			if got != want {
				s.writeError(w, http.StatusConflict, "checksum_mismatch",
					"stored file does not match the archive: "+key)
				return
			}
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
	// Retry-safe activation (T03), decided under the user lock: a replay of
	// an already-activated restore confirms it (same payload) or is refused
	// (different payload) - it never runs the replacement again.
	if body.OpID != "" {
		var storedHash string
		err := tx.QueryRow(ctx,
			"SELECT payload_hash FROM applied_ops WHERE user_id = $1 AND op_id = $2",
			uid, "restore:"+body.OpID).Scan(&storedHash)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			s.fail(w, err)
			return
		}
		if err == nil {
			if storedHash != "" && storedHash != restoreHash {
				s.writeError(w, http.StatusConflict, "restore_id_reuse",
					"this restore id was already used for a different archive")
				return
			}
			var gen int64
			if err := tx.QueryRow(ctx,
				"SELECT sync_generation FROM users WHERE id = $1", uid).Scan(&gen); err != nil {
				s.fail(w, err)
				return
			}
			s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "generation": gen})
			return
		}
	}
	// Objects the old workspace referenced but the new one does not are
	// queued for deferred deletion (grace period allows recovery).
	oldRefs, err := tx.Query(ctx, `
		SELECT data->>'storageKey', COALESCE(data->>'thumbKey', '')
		FROM records WHERE user_id = $1 AND table_name = 'attachments' AND NOT deleted`, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	oldKeys := map[string]bool{}
	for oldRefs.Next() {
		var key, thumb string
		if err := oldRefs.Scan(&key, &thumb); err != nil {
			oldRefs.Close()
			s.fail(w, err)
			return
		}
		if key != "" {
			oldKeys[key] = true
		}
		if thumb != "" {
			oldKeys[thumb] = true
		}
	}
	oldRefs.Close()
	for key := range oldKeys {
		if !requiredKeys[key] {
			if _, err := tx.Exec(ctx,
				"INSERT INTO file_cleanup (object_key) VALUES ($1) ON CONFLICT DO NOTHING",
				uid+"/"+key); err != nil {
				s.fail(w, err)
				return
			}
		}
	}
	// An object the replacement references again must not stay scheduled
	// for deletion from an earlier delete (R07).
	for key := range requiredKeys {
		if _, err := tx.Exec(ctx,
			"DELETE FROM file_cleanup WHERE object_key = $1", uid+"/"+key); err != nil {
			s.fail(w, err)
			return
		}
	}
	// Hard replace: tombstones included. The generation bump makes every
	// replica discard its local state for a fresh snapshot, so cross-restore
	// tombstone semantics cannot resurrect or shadow anything.
	if _, err := tx.Exec(ctx, "DELETE FROM records WHERE user_id = $1", uid); err != nil {
		s.fail(w, err)
		return
	}
	// Ordinary operation receipts belong to the replaced workspace; restore
	// RECEIPTS must survive, or replaying restore A after restore B would
	// activate A again (T03).
	if _, err := tx.Exec(ctx,
		"DELETE FROM applied_ops WHERE user_id = $1 AND op_id NOT LIKE 'restore:%'", uid); err != nil {
		s.fail(w, err)
		return
	}
	for _, row := range staged {
		if _, err := tx.Exec(ctx, `
			INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
			VALUES ($1, $2, $3, $4, 1, false, now(), nextval('records_seq'))`,
			uid, row.table, row.key, string(row.data)); err != nil {
			s.fail(w, err)
			return
		}
	}
	if body.OpID != "" {
		// Inside the same transaction as the activation, bound to the
		// payload, so the receipt survives exactly when the restore does.
		if _, err := tx.Exec(ctx,
			"INSERT INTO applied_ops (user_id, op_id, payload_hash) VALUES ($1, $2, $3)",
			uid, "restore:"+body.OpID, restoreHash); err != nil {
			s.fail(w, err)
			return
		}
	}
	var generation int64
	if err := tx.QueryRow(ctx, `
		UPDATE users SET sync_generation = sync_generation + 1
		WHERE id = $1 RETURNING sync_generation`, uid).Scan(&generation); err != nil {
		s.fail(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	// Other devices: catch up now (they will see the generation change).
	payload, _ := json.Marshal(map[string]any{"restore": true})
	s.hub.broadcast(uid, "", payload)
	s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "generation": generation})
}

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

func userGeneration(ctx context.Context, tx pgx.Tx, uid string) (int64, error) {
	var gen int64
	err := tx.QueryRow(ctx,
		"SELECT sync_generation FROM users WHERE id = $1", uid).Scan(&gen)
	return gen, err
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
	generation, err := userGeneration(ctx, tx, uid)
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
	tables := map[string][]json.RawMessage{}
	for rows.Next() {
		var table, data string
		if err := rows.Scan(&table, &data); err != nil {
			rows.Close()
			s.fail(w, err)
			return
		}
		tables[table] = append(tables[table], json.RawMessage(data))
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	// Serialization happens after the advisory lock is released, so a slow
	// client download cannot block this user's pushes (P06).
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{
		"tables": tables, "cursor": cursor, "generation": generation,
	})
}

// handleChanges returns everything that changed for this user after the
// given cursor - including tombstones, which is how deletions propagate to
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
	generation, err := userGeneration(ctx, tx, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	if since > cursor {
		s.writeJSON(w, http.StatusOK, map[string]any{
			"full": true, "cursor": cursor, "generation": generation,
		})
		return
	}
	rows, err := tx.Query(ctx, `
		SELECT table_name, id, deleted, (data || jsonb_build_object('_v', version))::text
		FROM records WHERE user_id = $1 AND seq > $2 ORDER BY seq`, uid, since)
	if err != nil {
		s.fail(w, err)
		return
	}
	changes := []map[string]any{}
	for rows.Next() {
		var table, id, data string
		var deleted bool
		if err := rows.Scan(&table, &id, &deleted, &data); err != nil {
			rows.Close()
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
	rows.Close()
	if err := rows.Err(); err != nil {
		s.fail(w, err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		s.fail(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{
		"changes": changes, "cursor": cursor, "generation": generation,
	})
}

type change struct {
	Table       string          `json:"table"`
	Op          string          `json:"op"`
	Key         string          `json:"key"`
	Data        json.RawMessage `json:"data"`
	BaseVersion int64           `json:"baseVersion"`
	OpID        string          `json:"opId"`
}

var opIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

var taskStatuses = map[string]bool{"backlog": true, "ready": true, "focus": true, "done": true}
var taskPriorities = map[string]bool{"none": true, "low": true, "medium": true, "high": true, "critical": true}
var taskDifficulties = map[string]bool{"easy": true, "medium": true, "hard": true, "brutal": true, "boss": true}
var recurrenceFreqs = map[string]bool{"daily": true, "weekly": true, "monthly": true}

// validRecurrence checks a task's repeat rule: {freq, interval} with a
// known frequency and a whole interval between 1 and 365.
func validRecurrence(rec any) bool {
	m, ok := rec.(map[string]any)
	if !ok {
		return false
	}
	freq, _ := m["freq"].(string)
	iv, ivOk := m["interval"].(float64)
	return recurrenceFreqs[freq] && ivOk && iv >= 1 && iv <= 365 && iv == float64(int(iv))
}

// isFlexibleDate accepts full timestamps and bare dates ("2026-08-09"),
// which due dates legitimately use (R11).
func isFlexibleDate(v any) bool {
	str, ok := v.(string)
	if !ok || str == "" {
		return false
	}
	if _, err := time.Parse(time.RFC3339, str); err == nil {
		return true
	}
	if _, err := time.Parse("2006-01-02", str); err == nil {
		return true
	}
	// Date-time without zone (older datetime-local inputs).
	if _, err := time.Parse("2006-01-02T15:04:05", str); err == nil {
		return true
	}
	return false
}

// validCrdt bounds and shape-checks a description CRDT array (R11).
func validCrdt(v any, present bool) bool {
	if !present {
		return true
	}
	arr, ok := v.([]any)
	if !ok || len(arr) > 400_000 {
		return false
	}
	for _, el := range arr {
		obj, ok := el.(map[string]any)
		if !ok {
			return false
		}
		// Sanity bound only: honest positions deepen with document history
		// (the 2MB record cap is the real size limit), so this must sit far
		// above anything the client allocator can reach in practice.
		if p, _ := obj["p"].(string); p == "" || len(p) > 10_000 {
			return false
		}
		if _, ok := obj["c"].(string); !ok {
			return false
		}
	}
	return true
}

func validStringArray(v any) bool {
	arr, ok := v.([]any)
	if !ok {
		return false
	}
	for _, el := range arr {
		if _, ok := el.(string); !ok {
			return false
		}
	}
	return true
}

func isISODate(v any) bool {
	str, ok := v.(string)
	if !ok || str == "" {
		return false
	}
	_, err := time.Parse(time.RFC3339, str)
	return err == nil
}

func optionalISODate(obj map[string]any, field string) bool {
	v, present := obj[field]
	return !present || isISODate(v)
}

// isString bounds by rune count, not bytes: client-side limits count
// characters, and a byte bound a third their size silently rejected
// CJK/emoji text an honest client allowed (same defect family as the CRDT
// position cap). Bytes stay bounded at 4x the cap by UTF-8 itself.
func isString(v any, maxLen int) bool {
	str, ok := v.(string)
	return ok && utf8.RuneCountInString(str) <= maxLen
}

// validateChange checks the full record contract, not just envelope shape:
// identity, required fields, enums, dates, and bounds. A malformed record
// is rejected before it can enter storage and crash a replica (C01).
func validateChange(c change) string {
	if !syncTables[c.Table] {
		return "unknown table"
	}
	if c.OpID != "" && !opIDPattern.MatchString(c.OpID) {
		return "invalid opId"
	}
	switch c.Op {
	case "clear":
		return ""
	case "delete":
		if c.Key == "" || len(c.Key) > 300 {
			return "invalid key"
		}
		return ""
	case "put":
		if c.Key == "" || len(c.Key) > 300 {
			return "invalid key"
		}
		// 8MiB: must exceed the largest record an honest client can build
		// (a MAX_TEXT_CHARS description's CRDT serializes to ~2.5MiB, and
		// validCrdt's own 400k-element bound is only reachable past 6MiB).
		if len(c.Data) == 0 || len(c.Data) > 8<<20 {
			return "record too large or empty"
		}
		var obj map[string]any
		if err := json.Unmarshal(c.Data, &obj); err != nil {
			return "record is not a JSON object"
		}
		idField := "id"
		if c.Table == "settings" {
			idField = "key"
		}
		if id, _ := obj[idField].(string); id != c.Key {
			return "record identity does not match key"
		}
		return validateRecordShape(c.Table, obj)
	}
	return "unknown op"
}

func validateRecordShape(table string, obj map[string]any) string {
	switch table {
	case "projects":
		if !isString(obj["name"], 500) {
			return "project name invalid"
		}
		if !isISODate(obj["createdAt"]) || !isISODate(obj["updatedAt"]) {
			return "project dates invalid"
		}
		if tagIds, present := obj["tagIds"]; present && !validStringArray(tagIds) {
			return "project tagIds invalid"
		}
		if desc, present := obj["description"]; present && !isString(desc, 200_000) {
			return "project description invalid"
		}
		// Icons are emoji or a client-downscaled inline image (~4-8KB as a
		// data URL; the client refuses anything over 64K units).
		if icon, present := obj["icon"]; present && !isString(icon, 150_000) {
			return "project icon invalid"
		}
		if so, present := obj["sortOrder"]; present && !isString(so, 300) {
			return "project sortOrder invalid"
		}
		if crdt, present := obj["descriptionCrdt"]; present && !validCrdt(crdt, true) {
			return "project descriptionCrdt invalid"
		}
	case "tasks":
		if !isString(obj["projectId"], 300) || obj["projectId"] == "" {
			return "task projectId invalid"
		}
		if !isString(obj["title"], 2000) {
			return "task title invalid"
		}
		if status, _ := obj["status"].(string); !taskStatuses[status] {
			return "task status invalid"
		}
		if pr, _ := obj["priority"].(string); !taskPriorities[pr] {
			return "task priority invalid"
		}
		if d, present := obj["difficulty"]; present {
			if s, ok := d.(string); !ok || !taskDifficulties[s] {
				return "task difficulty invalid"
			}
		}
		if !validStringArray(obj["tagIds"]) {
			return "task tagIds invalid"
		}
		if !isISODate(obj["createdAt"]) || !isISODate(obj["updatedAt"]) ||
			!optionalISODate(obj, "completedAt") || !optionalISODate(obj, "archivedAt") {
			return "task dates invalid"
		}
		if due, present := obj["dueDate"]; present && !isFlexibleDate(due) {
			return "task dueDate invalid"
		}
		if rec, present := obj["recurrence"]; present && !validRecurrence(rec) {
			return "task recurrence invalid"
		}
		if v, present := obj["recurringSourceId"]; present && !isString(v, 400) {
			return "task recurringSourceId invalid"
		}
		if v, present := obj["recurrenceSpawnedThrough"]; present && !isString(v, 30) {
			return "task recurrenceSpawnedThrough invalid"
		}
		if v, present := obj["recurrencePausedUntil"]; present && !isString(v, 30) {
			return "task recurrencePausedUntil invalid"
		}
		switch obj["sortOrder"].(type) {
		case string, float64:
		default:
			return "task sortOrder invalid"
		}
		if desc, present := obj["description"]; present && !isString(desc, 200_000) {
			return "task description invalid"
		}
		if crdt, present := obj["descriptionCrdt"]; present && !validCrdt(crdt, true) {
			return "task descriptionCrdt invalid"
		}
	case "tags":
		if name, _ := obj["name"].(string); name == "" || utf8.RuneCountInString(name) > 200 {
			return "tag name invalid"
		}
		if c, present := obj["color"]; present && !isString(c, 32) {
			return "tag color invalid"
		}
		if !isISODate(obj["createdAt"]) {
			return "tag date invalid"
		}
	case "focusSessions":
		if !isString(obj["taskId"], 300) || obj["taskId"] == "" ||
			!isString(obj["projectId"], 300) || obj["projectId"] == "" {
			return "session references invalid"
		}
		if !isISODate(obj["startedAt"]) || !optionalISODate(obj, "endedAt") {
			return "session dates invalid"
		}
		if d, present := obj["durationMs"]; present {
			n, ok := d.(float64)
			if !ok || n < 0 {
				return "session duration invalid"
			}
		}
	case "taskActivities":
		if !isString(obj["taskId"], 300) || obj["taskId"] == "" || !isString(obj["type"], 100) {
			return "activity shape invalid"
		}
		if !isISODate(obj["createdAt"]) {
			return "activity date invalid"
		}
	case "attachments":
		if !isString(obj["taskId"], 300) || obj["taskId"] == "" ||
			!isString(obj["projectId"], 300) || obj["projectId"] == "" {
			return "attachment references invalid"
		}
		if !isString(obj["name"], 500) || !isString(obj["mimeType"], 200) {
			return "attachment name or type invalid"
		}
		if key, _ := obj["storageKey"].(string); !keyPattern.MatchString(key) {
			return "attachment storage key invalid"
		}
		if size, ok := obj["size"].(float64); !ok || size < 0 {
			return "attachment size invalid"
		}
		if v, present := obj["commentId"]; present {
			if s, ok := v.(string); !ok || s == "" || len(s) > 300 {
				return "attachment comment reference invalid"
			}
		}
	case "comments":
		if !isString(obj["taskId"], 300) || obj["taskId"] == "" ||
			!isString(obj["projectId"], 300) || obj["projectId"] == "" {
			return "comment references invalid"
		}
		if !isString(obj["text"], 50000) {
			return "comment text invalid"
		}
		if !isISODate(obj["createdAt"]) || !optionalISODate(obj, "editedAt") {
			return "comment dates invalid"
		}
		if v, present := obj["authorId"]; present && !isString(v, 300) {
			return "comment author invalid"
		}
		if v, present := obj["authorName"]; present && !isString(v, 200) {
			return "comment author invalid"
		}
	case "settings":
		// key identity already checked; value is free-form.
	}
	return ""
}

// parentTableOf names the record a child row must reference (C09).
func parentRef(table string, obj map[string]any) (parentTable, parentID string) {
	switch table {
	case "tasks":
		id, _ := obj["projectId"].(string)
		return "projects", id
	case "focusSessions", "taskActivities", "attachments", "comments":
		id, _ := obj["taskId"].(string)
		return "tasks", id
	}
	return "", ""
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

func (s *server) handlePush(w http.ResponseWriter, r *http.Request) {
	uid, ok := s.requireUser(w, r)
	if !ok {
		return
	}
	var body struct {
		ClientID   string   `json:"clientId"`
		Account    string   `json:"account"`
		Generation int64    `json:"generation"`
		Changes    []change `json:"changes"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 50<<20)).Decode(&body); err != nil ||
		body.Changes == nil || len(body.Changes) > 10_000 {
		s.writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid changes"})
		return
	}
	var badIndices []int
	badMsg := ""
	for i, c := range body.Changes {
		if msg := validateChange(c); msg != "" {
			if badMsg == "" {
				badMsg = fmt.Sprintf("invalid %s change: %s", c.Table, msg)
			}
			badIndices = append(badIndices, i)
		}
	}
	if len(badIndices) > 0 {
		// The whole push is rejected before any write: a client with a
		// corrupted queue must not half-apply (C01). Naming every invalid
		// index lets the client set aside only the poisoned records instead
		// of quarantining innocent co-batched changes.
		s.writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": badMsg, "code": "invalid_change", "indices": badIndices,
		})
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
	// Account fencing: a request assembled for one account must never apply
	// under another account's cookie (tab switched accounts mid-flight).
	if body.Account != "" && body.Account != uid {
		s.writeError(w, http.StatusConflict, "account_mismatch",
			"this request was prepared for a different account")
		return
	}
	// Generation fencing (R06/T04): every write MUST name the workspace
	// generation it was made against - omitting it is no longer a
	// permissive legacy path an old client could slip through. Protocol 3
	// clients always send it; anything else is refused with a distinct code
	// so the client can recover explicitly.
	gen, err := userGeneration(ctx, tx, uid)
	if err != nil {
		s.fail(w, err)
		return
	}
	if body.Generation <= 0 {
		s.writeJSON(w, http.StatusConflict, map[string]any{
			"error": "this write does not identify its workspace generation",
			"code":  "generation_required", "generation": gen,
		})
		return
	}
	if gen != body.Generation {
		s.writeJSON(w, http.StatusConflict, map[string]any{
			"error": "workspace was replaced since these changes were made",
			"code":  "stale_generation", "generation": gen,
		})
		return
	}

	applied := []appliedRow{}
	conflicts := []conflictRow{}
	merged := []mergedRow{}
	events := []map[string]any{}

	// A change with an opId that was already applied is acknowledged with
	// the row's current version instead of being re-applied (C02). The id
	// is only interchangeable with its exact payload: a replay carrying
	// different bytes means a client compacted an already-sent operation -
	// treating it as applied would silently discard the newer edit (R01).
	type replayState int
	const (
		opNew replayState = iota
		opReplayed
		opMismatched
	)
	type opOutcome struct {
		kind    string // "applied" | "merged" | "conflict"
		version int64
		data    []byte // merged row for kind "merged"
	}
	changeHash := func(c change) string {
		sum := sha256.Sum256(append([]byte(c.Op+"|"+c.Table+"|"+c.Key+"|"), c.Data...))
		return hex.EncodeToString(sum[:])
	}
	alreadyApplied := func(c change) (replayState, *opOutcome, error) {
		if c.OpID == "" {
			return opNew, nil, nil
		}
		var storedHash, kind string
		var version int64
		var data []byte
		err := tx.QueryRow(ctx, `
			SELECT payload_hash, result_kind, result_version, result_data
			FROM applied_ops WHERE user_id = $1 AND op_id = $2`,
			uid, c.OpID).Scan(&storedHash, &kind, &version, &data)
		if errors.Is(err, pgx.ErrNoRows) {
			return opNew, nil, nil
		}
		if err != nil {
			return opNew, nil, err
		}
		if storedHash != "" && storedHash != changeHash(c) {
			return opMismatched, nil, nil
		}
		return opReplayed, &opOutcome{kind: kind, version: version, data: data}, nil
	}
	// The authoritative outcome is stored WITH the id (T02): a replay is
	// answered with what the operation actually did - including the merged
	// row - never with whatever the record looks like by retry time.
	recordOp := func(c change, out opOutcome) error {
		if c.OpID == "" {
			return nil
		}
		var data any
		if out.data != nil {
			data = json.RawMessage(out.data)
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO applied_ops (user_id, op_id, payload_hash, result_kind, result_version, result_data)
			VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
			uid, c.OpID, changeHash(c), out.kind, out.version, data)
		return err
	}
	// C09: a child row whose parent is gone (deleted or never existed) is
	// tombstoned instead of stored, so every replica converges to "it does
	// not exist" rather than a dangling child living on one device.
	// A parent that is created LATER in this same request counts as alive:
	// queue compaction may legally order a child before its parent, and a
	// valid child must never be tombstoned for that (R02).
	putInRequest := map[string]bool{}
	for _, c := range body.Changes {
		if c.Op == "put" {
			putInRequest[c.Table+"|"+c.Key] = true
		}
	}
	// Server-side lifecycle: deleting a parent tombstones its children too,
	// so a project/task delete converges to the same final graph on every
	// replica even when some device never saw the client-side cascade.
	childIDs := func(childTable, refField, parentID string) ([]string, error) {
		rows, err := tx.Query(ctx, `
			SELECT id FROM records
			WHERE user_id = $1 AND table_name = $2 AND NOT deleted AND data->>$3 = $4`,
			uid, childTable, refField, parentID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return nil, err
			}
			ids = append(ids, id)
		}
		return ids, rows.Err()
	}
	tombstone := func(c change) (int64, error) {
		var version int64
		err := tx.QueryRow(ctx, `
			INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
			VALUES ($1, $2, $3, 'null'::jsonb, 1, true, now(), nextval('records_seq'))
			ON CONFLICT (user_id, table_name, id) DO UPDATE
			SET deleted = true, version = records.version + 1, updated_at = now(), seq = nextval('records_seq')
			RETURNING version`,
			uid, c.Table, c.Key).Scan(&version)
		return version, err
	}

	// T05: a parent put appearing in the request is not proof it will be
	// ACCEPTED (it may hit a tombstone or a CAS conflict). Children are
	// therefore validated against parents that actually committed: a child
	// arriving before its parent (legal after compaction) is deferred and
	// re-checked after the whole pass.
	acceptedInRequest := map[string]bool{}
	parentState := func(table string, data json.RawMessage) (alive, pendingLater bool, err error) {
		var obj map[string]any
		if err := json.Unmarshal(data, &obj); err != nil {
			return false, false, err
		}
		parentTable, parentID := parentRef(table, obj)
		if parentTable == "" || parentID == "" {
			return true, false, nil
		}
		key := parentTable + "|" + parentID
		if acceptedInRequest[key] {
			return true, false, nil
		}
		var inDB bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM records
			WHERE user_id = $1 AND table_name = $2 AND id = $3 AND NOT deleted)`,
			uid, parentTable, parentID).Scan(&inDB); err != nil {
			return false, false, err
		}
		return inDB, putInRequest[key], nil
	}

	// processPut applies one put; deferred=true means "parent not processed
	// yet, try again after the pass".
	processPut := func(c change, allowDefer bool) (out opOutcome, deferredNow bool, err error) {
		alive, pendingLater, err := parentState(c.Table, c.Data)
		if err != nil {
			return opOutcome{}, false, err
		}
		if !alive {
			if allowDefer && pendingLater {
				return opOutcome{}, true, nil
			}
			// Parent gone (or its creation was rejected): converge to
			// "does not exist" everywhere (C09/T05).
			if _, err := tombstone(c); err != nil {
				return opOutcome{}, false, err
			}
			conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			events = append(events, map[string]any{"table": c.Table, "op": "delete", "key": c.Key})
			return opOutcome{kind: "conflict"}, false, nil
		}
		var current int64
		var deleted bool
		var serverData []byte
		qerr := tx.QueryRow(ctx,
			"SELECT version, deleted, data FROM records WHERE user_id = $1 AND table_name = $2 AND id = $3",
			uid, c.Table, c.Key).Scan(&current, &deleted, &serverData)
		switch {
		case errors.Is(qerr, pgx.ErrNoRows):
			// New row: only accept as version 1.
			if _, err := tx.Exec(ctx, `
				INSERT INTO records (user_id, table_name, id, data, version, deleted, updated_at, seq)
				VALUES ($1, $2, $3, $4, 1, false, now(), nextval('records_seq'))`,
				uid, c.Table, c.Key, string(c.Data)); err != nil {
				return opOutcome{}, false, err
			}
			applied = append(applied, appliedRow{c.Table, c.Key, 1})
			events = append(events, map[string]any{
				"table": c.Table, "op": "put", "key": c.Key,
				"data": withVersion(c.Data, 1),
			})
			acceptedInRequest[c.Table+"|"+c.Key] = true
			return opOutcome{kind: "applied", version: 1}, false, nil
		case qerr != nil:
			return opOutcome{}, false, qerr
		case deleted:
			// Tombstone wins: no resurrection.
			conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			return opOutcome{kind: "conflict"}, false, nil
		case c.BaseVersion != current && lwwTables[c.Table]:
			// Concurrent edit on an LWW table: merge field-by-field -
			// both writers' non-overlapping changes survive.
			mergedData, err := mergeLWW(serverData, c.Data)
			if err != nil {
				return opOutcome{}, false, err
			}
			next := current + 1
			if _, err := tx.Exec(ctx, `
				UPDATE records SET data = $4, version = $5, updated_at = now(), seq = nextval('records_seq')
				WHERE user_id = $1 AND table_name = $2 AND id = $3`,
				uid, c.Table, c.Key, string(mergedData), next); err != nil {
				return opOutcome{}, false, err
			}
			withV := withVersion(mergedData, next)
			merged = append(merged, mergedRow{c.Table, c.Key, next, withV})
			events = append(events, map[string]any{
				"table": c.Table, "op": "put", "key": c.Key, "data": withV,
			})
			acceptedInRequest[c.Table+"|"+c.Key] = true
			raw, _ := json.Marshal(withV)
			return opOutcome{kind: "merged", version: next, data: raw}, false, nil
		case c.BaseVersion != current:
			// Stale write on a CAS table: the server state wins; the
			// client re-pulls and converges. Nothing is silently
			// overwritten.
			conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			return opOutcome{kind: "conflict"}, false, nil
		default:
			next := current + 1
			if _, err := tx.Exec(ctx, `
				UPDATE records SET data = $4, version = $5, updated_at = now(), seq = nextval('records_seq')
				WHERE user_id = $1 AND table_name = $2 AND id = $3`,
				uid, c.Table, c.Key, string(c.Data), next); err != nil {
				return opOutcome{}, false, err
			}
			applied = append(applied, appliedRow{c.Table, c.Key, next})
			events = append(events, map[string]any{
				"table": c.Table, "op": "put", "key": c.Key,
				"data": withVersion(c.Data, next),
			})
			acceptedInRequest[c.Table+"|"+c.Key] = true
			return opOutcome{kind: "applied", version: next}, false, nil
		}
	}

	processDelete := func(c change) (opOutcome, error) {
		var rootVersion int64
		// The full cascade set: this row plus every live descendant, so
		// a parent delete converges server-side even for replicas that
		// never saw the client's own cascade.
		// Deduplicated: a comment's attachment is reachable both through
		// its task and through its comment, and must be tombstoned (and
		// its bytes queued) exactly once.
		toDelete := []change{c}
		queued := map[string]bool{c.Table + "|" + c.Key: true}
		enqueue := func(table, id string) {
			if queued[table+"|"+id] {
				return
			}
			queued[table+"|"+id] = true
			toDelete = append(toDelete, change{Table: table, Op: "delete", Key: id})
		}
		if c.Table == "projects" {
			taskIDs, err := childIDs("tasks", "projectId", c.Key)
			if err != nil {
				return opOutcome{}, err
			}
			for _, id := range taskIDs {
				enqueue("tasks", id)
			}
		}
		type childRef struct{ table, field string }
		for i := 0; i < len(toDelete); i++ {
			d := toDelete[i]
			var children []childRef
			switch d.Table {
			case "tasks":
				children = []childRef{
					{"focusSessions", "taskId"},
					{"taskActivities", "taskId"},
					{"attachments", "taskId"},
					{"comments", "taskId"},
				}
			case "comments":
				children = []childRef{{"attachments", "commentId"}}
			}
			for _, ch := range children {
				ids, err := childIDs(ch.table, ch.field, d.Key)
				if err != nil {
					return opOutcome{}, err
				}
				for _, id := range ids {
					enqueue(ch.table, id)
				}
			}
		}
		for _, d := range toDelete {
			// Attachment deletes queue their object bytes for deferred,
			// idempotent cleanup after a grace period (D01).
			if d.Table == "attachments" {
				if err := queueAttachmentCleanup(ctx, tx, uid, d.Key); err != nil {
					return opOutcome{}, err
				}
			}
			// Deletes always win and leave a tombstone. The ROOT row's
			// tombstone version becomes the receipt's ordering boundary,
			// so a replayed delete is unambiguous (X02): it can never be
			// mistaken for a version-0 put acknowledgement.
			v, err := tombstone(d)
			if err != nil {
				return opOutcome{}, err
			}
			if d.Table == c.Table && d.Key == c.Key {
				rootVersion = v
			}
			// An earlier acceptance in this request is no longer proof of
			// life (V03): a child created AFTER this delete must consult
			// the tombstoned record, not the stale cache.
			delete(acceptedInRequest, d.Table+"|"+d.Key)
			events = append(events, map[string]any{"table": d.Table, "op": "delete", "key": d.Key})
		}
		return opOutcome{kind: "deleted", version: rootVersion}, nil
	}

	replay := func(c change, prior *opOutcome) {
		// The stored outcome IS the answer (T02): a merge replays as that
		// merge (data included); a conflict replays as a conflict. Only
		// legacy receipts without an outcome fall back to reporting the
		// row's current version.
		switch prior.kind {
		case "merged":
			if len(prior.data) > 0 {
				merged = append(merged, mergedRow{c.Table, c.Key, prior.version, json.RawMessage(prior.data)})
				return
			}
			applied = append(applied, appliedRow{c.Table, c.Key, prior.version})
		case "conflict":
			conflicts = append(conflicts, conflictRow{c.Table, c.Key})
		case "deleted":
			// A replayed deletion acknowledges with its tombstone version -
			// a real ordering boundary, never a zero a client could compare
			// against a retained put (X02).
			applied = append(applied, appliedRow{c.Table, c.Key, prior.version})
		case "applied":
			if c.Op == "put" || c.Op == "delete" {
				applied = append(applied, appliedRow{c.Table, c.Key, prior.version})
			}
		default:
			if c.Op == "put" || c.Op == "delete" {
				var version int64
				if tx.QueryRow(ctx,
					"SELECT version FROM records WHERE user_id = $1 AND table_name = $2 AND id = $3",
					uid, c.Table, c.Key).Scan(&version) == nil {
					applied = append(applied, appliedRow{c.Table, c.Key, version})
				}
			}
		}
	}

	var deferredPuts []change
	for _, c := range body.Changes {
		state, prior, err := alreadyApplied(c)
		if err != nil {
			s.fail(w, err)
			return
		}
		if state == opMismatched {
			// Same id, different payload: refuse to ack - the client must
			// re-queue this edit under a fresh operation id (R01).
			conflicts = append(conflicts, conflictRow{c.Table, c.Key})
			continue
		}
		if state == opReplayed {
			replay(c, prior)
			continue
		}
		var out opOutcome
		switch c.Op {
		case "put":
			var deferredNow bool
			out, deferredNow, err = processPut(c, true)
			if err != nil {
				s.fail(w, err)
				return
			}
			if deferredNow {
				deferredPuts = append(deferredPuts, c)
				continue
			}
		case "delete":
			out, err = processDelete(c)
			if err != nil {
				s.fail(w, err)
				return
			}
		case "clear":
			if _, err := tx.Exec(ctx, `
				UPDATE records SET deleted = true, version = version + 1, updated_at = now(), seq = nextval('records_seq')
				WHERE user_id = $1 AND table_name = $2 AND NOT deleted`,
				uid, c.Table); err != nil {
				s.fail(w, err)
				return
			}
			events = append(events, map[string]any{"table": c.Table, "op": "clear"})
			out = opOutcome{kind: "applied"}
		}
		if err := recordOp(c, out); err != nil {
			s.fail(w, err)
			return
		}
	}
	// Deferred passes run to a FIXPOINT (U03): a valid multi-level graph
	// submitted in any order (activity → task → project) resolves one level
	// per pass; only when a pass makes no progress are the remaining
	// references genuinely unsatisfiable and tombstoned. Bounded by the
	// number of deferred operations.
	for len(deferredPuts) > 0 {
		var still []change
		progressed := false
		for _, c := range deferredPuts {
			out, deferredAgain, err := processPut(c, true)
			if err != nil {
				s.fail(w, err)
				return
			}
			if deferredAgain {
				still = append(still, c)
				continue
			}
			progressed = true
			if err := recordOp(c, out); err != nil {
				s.fail(w, err)
				return
			}
		}
		if !progressed {
			// No parent can appear anymore: classify the rest as orphans.
			for _, c := range still {
				out, _, err := processPut(c, false)
				if err != nil {
					s.fail(w, err)
					return
				}
				if err := recordOp(c, out); err != nil {
					s.fail(w, err)
					return
				}
			}
			break
		}
		deferredPuts = still
	}

	// Cross-row invariants (focused ⇔ one open session) cannot be enforced
	// by per-row merges; repair them whenever tasks or sessions changed -
	// scoped to the touched tasks so a push never rescans the whole
	// workspace (P05). A session tombstone hides its taskId, so that case
	// falls back to a full repair.
	scope := map[string]bool{}
	fullRepair := false
	touchedFocus := false
	for _, c := range body.Changes {
		switch {
		case c.Table == "tasks" && (c.Op == "put" || c.Op == "delete"):
			touchedFocus = true
			scope[c.Key] = true
		case c.Table == "focusSessions" && c.Op == "put":
			touchedFocus = true
			var obj map[string]any
			if err := json.Unmarshal(c.Data, &obj); err == nil {
				if id, _ := obj["taskId"].(string); id != "" {
					scope[id] = true
					continue
				}
			}
			fullRepair = true
		case c.Table == "focusSessions" || c.Table == "tasks":
			touchedFocus = true
			fullRepair = true
		}
	}
	if touchedFocus {
		var taskIDs []string
		if !fullRepair {
			for id := range scope {
				taskIDs = append(taskIDs, id)
			}
		}
		repaired, repairEvents, err := repairFocusInvariants(ctx, tx, uid, taskIDs)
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
	return loadUserRowsArgs(ctx, tx, uid, table, extraWhere)
}

// loadUserRowsArgs binds extra placeholders starting at $3.
func loadUserRowsArgs(ctx context.Context, tx pgx.Tx, uid, table, extraWhere string, extra ...any) ([]recordRow, error) {
	args := append([]any{uid, table}, extra...)
	rows, err := tx.Query(ctx,
		"SELECT id, version, data FROM records WHERE user_id = $1 AND table_name = $2 AND NOT deleted"+extraWhere,
		args...)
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
func repairFocusInvariants(ctx context.Context, tx pgx.Tx, uid string, taskIDs []string) ([]mergedRow, []map[string]any, error) {
	taskFilter, sessionFilter := "", " AND NOT (data ? 'endedAt')"
	var args []any
	if len(taskIDs) > 0 {
		taskFilter = " AND id = ANY($3)"
		sessionFilter += " AND data->>'taskId' = ANY($3)"
		args = append(args, taskIDs)
	}
	tasks, err := loadUserRowsArgs(ctx, tx, uid, "tasks", taskFilter, args...)
	if err != nil {
		return nil, nil, err
	}
	// Only open sessions matter; closed history can be arbitrarily large.
	sessions, err := loadUserRowsArgs(ctx, tx, uid, "focusSessions", sessionFilter, args...)
	if err != nil {
		return nil, nil, err
	}
	// A focused task inside an archived or deleted project must not keep an
	// open session (C09): resolve each scoped task's project state.
	projectAlive := map[string]bool{}
	for _, t := range tasks {
		pid := str(t.data["projectId"])
		if pid == "" {
			continue
		}
		if _, seen := projectAlive[pid]; seen {
			continue
		}
		var alive bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM records
			WHERE user_id = $1 AND table_name = 'projects' AND id = $2
			  AND NOT deleted AND NOT (data ? 'archivedAt'))`, uid, pid).Scan(&alive); err != nil {
			return nil, nil, err
		}
		projectAlive[pid] = alive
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
		return projectAlive[str(t.data["projectId"])]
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
			ON CONFLICT (user_id, table_name, id) DO UPDATE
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

// queueAttachmentCleanup records the tombstoned attachment's objects for
// deferred deletion after a grace period (D01). Reading the record before
// it is tombstoned yields the storage keys.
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

	sessionToken := ""
	if c, err := r.Cookie("focus_session"); err == nil {
		sessionToken = c.Value
	}
	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()
	writer := bufio.NewWriter(w)
	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			// A revoked or expired session must not keep receiving data
			// just because the stream predates the revocation (S02).
			var stillValid bool
			err := s.pool.QueryRow(r.Context(), `
				SELECT EXISTS(SELECT 1 FROM sessions WHERE token = $1
				  AND created_at > now() - interval '90 days'
				  AND last_seen  > now() - interval '14 days')`, sessionToken).Scan(&stillValid)
			if err != nil || !stillValid {
				return
			}
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case payload, open := <-ch:
			if !open {
				return
			}
			fmt.Fprintf(writer, "data: %s\n\n", payload)
			_ = writer.Flush()
			flusher.Flush()
		}
	}
}

// requiredFileKeys derives every object the restored workspace references.
func requiredFileKeys(tables map[string][]json.RawMessage) map[string]bool {
	keys := map[string]bool{}
	for _, raw := range tables["attachments"] {
		var obj map[string]any
		if json.Unmarshal(raw, &obj) != nil {
			continue
		}
		if k, _ := obj["storageKey"].(string); k != "" {
			keys[k] = true
		}
		if k, _ := obj["thumbKey"].(string); k != "" {
			keys[k] = true
		}
	}
	return keys
}

// validateRestoreGraph checks identity uniqueness and every parent
// reference across the restored dataset (R10).
func validateRestoreGraph(tables map[string][]json.RawMessage) string {
	ids := func(table, field string) (map[string]bool, string) {
		out := map[string]bool{}
		for _, raw := range tables[table] {
			var obj map[string]any
			if json.Unmarshal(raw, &obj) != nil {
				return nil, "malformed row in " + table
			}
			id, _ := obj[field].(string)
			if out[id] {
				return nil, "duplicate id in " + table
			}
			out[id] = true
		}
		return out, ""
	}
	projects, msg := ids("projects", "id")
	if msg != "" {
		return msg
	}
	tasks, msg := ids("tasks", "id")
	if msg != "" {
		return msg
	}
	for _, table := range []string{"tags", "focusSessions", "taskActivities", "attachments", "comments"} {
		if _, m := ids(table, "id"); m != "" {
			return m
		}
	}
	for _, raw := range tables["tasks"] {
		var obj map[string]any
		_ = json.Unmarshal(raw, &obj)
		if pid, _ := obj["projectId"].(string); !projects[pid] {
			return "task references a missing project"
		}
	}
	for _, table := range []string{"focusSessions", "taskActivities", "attachments", "comments"} {
		for _, raw := range tables[table] {
			var obj map[string]any
			_ = json.Unmarshal(raw, &obj)
			if tid, _ := obj["taskId"].(string); !tasks[tid] {
				return table + " row references a missing task"
			}
		}
	}
	return ""
}

// objectSHA256 streams a stored object and returns its hex digest.
func (s *server) objectSHA256(ctx context.Context, key string) (string, error) {
	obj, found, err := s.store.get(ctx, key, "")
	if err != nil || !found {
		return "", fmt.Errorf("object %s unreadable: %w", key, err)
	}
	defer obj.body.Close()
	h := sha256.New()
	if _, err := io.Copy(h, obj.body); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
