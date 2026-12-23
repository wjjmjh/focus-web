/**
 * Wire and storage types for the sync protocol, kept separate from the
 * engine so the shape of what travels and what persists is explicit.
 */

/** Bumped when the client/server exchange changes incompatibly.
 * 3: workspace-generation fencing became mandatory on every write (T04). */
export const PROTOCOL_VERSION = 3;

/** One replicated mutation as it travels to the server. */
export interface Change {
  table: string;
  op: "put" | "delete" | "clear";
  key?: string;
  data?: unknown;
  /** Server version this write was based on (CAS / merge input). */
  baseVersion?: number;
  /** Idempotency key: retrying after a lost response never re-applies. */
  opId?: string;
}

/**
 * A queued-but-unpushed change. Rows are written in the same IndexedDB
 * transaction as the domain mutation (crash-safe), tagged with the account
 * that made them (never pushed with anyone else's session) and the local
 * transaction they belonged to (never split across push batches).
 */
export interface OutboxRow {
  seq?: number;
  userId: string;
  groupId: string;
  change: Change;
  /**
   * The workspace generation this mutation was recorded under (T01),
   * stamped in the same transaction as the mutation itself. Work from an
   * older generation is quarantined at the transition - it must never be
   * silently relabelled as belonging to a restored workspace.
   */
  generation?: number;
  /**
   * Set when the server refused this work (stale workspace generation
   * after a restore, or a poisoned payload). Quarantined rows are never
   * pushed or overlaid; the user can inspect, export, or discard them.
   */
  quarantined?: 1;
}

/**
 * A push frozen at send time (R01): the retry after a lost response must
 * resend these exact bytes - the server may already have recorded their
 * operation ids, and an id is only interchangeable with its payload.
 */
export interface InflightRequest {
  userId: string;
  changes: Change[];
  /** Queue rows this request carries; deleted only on acknowledgement. */
  seqs: number[];
  /**
   * Queue rows behind each entry of `changes` (coalescing can fold several
   * rows into one change). Lets a rejection that names invalid change
   * indices quarantine only those rows instead of the whole push. Absent
   * on requests frozen by older builds.
   */
  sources?: number[][];
  generation: number;
}

/** Shared replica metadata row (the workspace generation, per account). */
export interface MetaRow {
  key: string;
  value: number;
}

/**
 * The quiet paper trail of autonomous sync recovery: whenever the engine
 * resolves trouble on its own (archiving changes the server refused, or
 * replaying pre-restore work onto a restored workspace), the full payload
 * lands here instead of demanding the user's attention. Local-only, never
 * synced; surfaced read-only in Settings for download or cleanup.
 */
export interface RecoveryEntry {
  id?: number;
  userId: string;
  /** ISO timestamp of the recovery. */
  at: string;
  kind: "refused" | "restore-replay";
  /** The changes that were refused, or that were replayed after a restore. */
  changes: Change[];
  /** restore-replay only: the restored server rows the replay overlaid. */
  replaced?: Record<string, unknown>[];
}

/**
 * An authoritative remote row that catch-up deliberately did not apply
 * because local intent for the same key was still pending (V01). The
 * cursor has already passed it, so it is the ONLY remaining copy of that
 * server state; acknowledgement processing reconciles and deletes it.
 */
export interface ShadowRow {
  /** `${userId}|${table}|${rowKey}` */
  key: string;
  table: string;
  rowKey: string;
  userId: string;
  version: number;
  data?: unknown;
  /** The known state is "this row does not exist". */
  deleted?: 1;
  /**
   * Distinguishes a CONFIRMED deletion (absence of a previously
   * acknowledged row - tombstone-wins makes that irreversible for the id)
   * from an OBSERVED absence of a sent-but-unacknowledged creation, which
   * is only "absent at this snapshot's boundary" and must yield to later
   * authoritative evidence that the creation succeeded (Y01).
   */
  confirmed?: 1;
  /** Snapshot cursor at which the absence was observed. */
  boundary?: number;
}

export interface PushResult {
  applied: { table: string; key: string; version: number }[];
  conflicts: { table: string; key: string }[];
  /** Rows the server field-merged; the replica adopts the merged result. */
  merged?: { table: string; key: string; version: number; data: unknown }[];
}

export interface RemoteChange {
  table: string;
  op: "put" | "delete" | "clear";
  key?: string;
  data?: unknown;
}

export interface Snapshot {
  tables: Record<string, unknown[]>;
  cursor: number;
}

export interface Delta {
  full?: boolean;
  changes?: RemoteChange[];
  cursor: number;
}

export interface CurrentUser {
  id: string;
  username: string;
}

/** A row as persisted/synced: user fields plus merge metadata. */
export type SyncedRow<T> = T & {
  /** Server version of this row (CAS base for the next push). */
  _v?: number;
  /** Per-field last-writer clocks for LWW-merged tables. */
  _f?: Record<string, number>;
};

export const SYNCED_TABLES = [
  "projects",
  "tasks",
  "tags",
  "focusSessions",
  "taskActivities",
  "attachments",
  "comments",
  "settings",
] as const;

export const SYNCED = new Set<string>(SYNCED_TABLES);

/**
 * Tables merged per-field (LWW map) instead of whole-row CAS: concurrent
 * edits to different fields of the same row both survive.
 */
export const LWW_TABLES = new Set(["tasks", "projects"]);
