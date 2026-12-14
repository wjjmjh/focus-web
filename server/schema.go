package main

import (
	"context"
	"fmt"
	"log"

	"github.com/jackc/pgx/v5/pgxpool"
)

// ensureSchema runs EVERY migration statement on EVERY boot, atomically,
// under one advisory lock. There is deliberately no version bookkeeping:
// the previous position-keyed gating (version = index+1) silently skipped
// statements that were inserted mid-list, because a long-lived database
// had already recorded those version numbers as applied - while every
// disposable test stack started fresh, ran the full list, and stayed
// green. Running the whole list always makes schema drift self-healing.
//
// The contract this relies on: every statement in `migrations` MUST be
// idempotent (IF NOT EXISTS / DROP ... IF EXISTS / guarded UPDATE or
// DELETE). A statement that cannot be expressed idempotently needs its
// own guarded check, not a version number.
//
// The legacy schema_migrations table is no longer read or written; it is
// left in place on databases that have it.
func ensureSchema(ctx context.Context, pool *pgxpool.Pool) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(7452901)"); err != nil {
		return err
	}
	for i, stmt := range migrations {
		if _, err := tx.Exec(ctx, stmt); err != nil {
			return fmt.Errorf("migration %d: %w", i+1, err)
		}
	}
	return tx.Commit(ctx)
}

var migrations = []string{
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
	`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_seen timestamptz NOT NULL DEFAULT now()`,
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
	// Tenant-scoped identity: two accounts may hold rows with the same
	// id (e.g. the fixed settings key, or restored backups), and one
	// account's upsert must never land on another account's row. The
	// legacy primary key (table_name, id) is global, so it is replaced
	// by a per-user unique identity. Ownerless pre-auth rows are kept
	// distinct (NULLS NOT DISTINCT) until adoption assigns them.
	`ALTER TABLE records DROP CONSTRAINT IF EXISTS records_pkey`,
	`CREATE UNIQUE INDEX IF NOT EXISTS records_identity
			ON records (user_id, table_name, id) NULLS NOT DISTINCT`,
	// Deployments that predate accounts: if exactly one account exists,
	// any still-ownerless rows belong to it.
	`UPDATE records SET user_id = (SELECT id FROM users)
			WHERE user_id IS NULL AND (SELECT count(*) FROM users) = 1`,
	// Expired sessions are useless rows; sweep them at startup.
	`DELETE FROM sessions WHERE created_at < now() - interval '365 days'
		OR last_seen < now() - interval '60 days'`,
	// Restore support: replacing a workspace bumps its generation so other
	// devices know deltas cannot describe what happened (F06).
	`ALTER TABLE users ADD COLUMN IF NOT EXISTS sync_generation bigint NOT NULL DEFAULT 1`,
	// Idempotent pushes: a retried operation is recognized, not re-applied (C02).
	`CREATE TABLE IF NOT EXISTS applied_ops (
		user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		op_id      text NOT NULL,
		applied_at timestamptz NOT NULL DEFAULT now(),
		PRIMARY KEY (user_id, op_id)
	)`,
	// R01: an operation id is only interchangeable with the exact payload
	// it was recorded for; a replayed id with different bytes is a client
	// bug and must conflict, not silently ack.
	`ALTER TABLE applied_ops ADD COLUMN IF NOT EXISTS payload_hash text NOT NULL DEFAULT ''`,
	// T02: a replayed operation must be answered with its ORIGINAL
	// authoritative outcome (merge data included) - a bare current version
	// cannot tell the client what its retry actually did.
	`ALTER TABLE applied_ops ADD COLUMN IF NOT EXISTS result_kind text NOT NULL DEFAULT ''`,
	`ALTER TABLE applied_ops ADD COLUMN IF NOT EXISTS result_version bigint NOT NULL DEFAULT 0`,
	`ALTER TABLE applied_ops ADD COLUMN IF NOT EXISTS result_data jsonb`,
	// Deferred object deletion with a grace period (D01).
	`CREATE TABLE IF NOT EXISTS file_cleanup (
		object_key text PRIMARY KEY,
		queued_at  timestamptz NOT NULL DEFAULT now()
	)`,
}

func sweepExpired(ctx context.Context, pool *pgxpool.Pool) {
	if _, err := pool.Exec(ctx, "DELETE FROM applied_ops WHERE applied_at < now() - interval '30 days'"); err != nil {
		log.Printf("[focus-server] applied_ops sweep: %v", err)
	}
}
