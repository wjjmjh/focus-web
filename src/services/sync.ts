import type { DBCore, DBCoreMutateRequest, Middleware } from "dexie";
import { db } from "../db/database";
import { hlcNow, observeClock, setServerTime } from "./clock";

/**
 * Sync engine: IndexedDB is the fast local replica, PostgreSQL (behind the
 * API) is the durable, per-user system of record.
 *
 *  - A Dexie DBCore middleware records every committed local mutation into a
 *    persistent outbox pushed to the server. Each row carries a server
 *    version (`_v`); pushes are compare-and-set, so concurrent edits from
 *    another device/window are never silently overwritten — conflicts drop
 *    the stale write and re-pull server truth.
 *  - Deletes tombstone server-side, so a late edit cannot resurrect a row.
 *  - An SSE stream applies other windows'/devices' changes live.
 *  - On boot the replica catches up incrementally: it remembers the last
 *    applied server change sequence (cursor) and asks only for changes
 *    since it. First boot, a user switch, or an unusable cursor fall back
 *    to a full snapshot replace.
 */

const SYNCED_TABLES = [
  "projects",
  "tasks",
  "tags",
  "focusSessions",
  "taskActivities",
  "attachments",
  "settings",
] as const;
const SYNCED = new Set<string>(SYNCED_TABLES);

const OUTBOX_KEY = "focus:outbox";
const NO_SYNC_KEY = "focus:no-sync";
const RETRY_MS = 30_000;
const PUSH_BATCH = 500;

/** Identifies this window to the SSE hub so it never echoes its own pushes. */
const CLIENT_ID = crypto.randomUUID();

/**
 * Tables merged per-field (LWW map) instead of whole-row CAS: concurrent
 * edits to different fields of the same row both survive.
 */
const LWW_TABLES = new Set(["tasks", "projects"]);

/**
 * Stamps `next._f[field]` for every field that differs from the prior
 * replica row, so the server can merge by newest-writer-per-field.
 */
function stampFieldClocks(
  prior: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): void {
  const clocks: Record<string, number> = {
    ...((prior?._f as Record<string, number> | undefined) ?? {}),
  };
  const fields = new Set([...Object.keys(prior ?? {}), ...Object.keys(next)]);
  fields.delete("_f");
  fields.delete("_v");
  for (const field of fields) {
    const before = prior ? JSON.stringify(prior[field]) : undefined;
    const after = JSON.stringify(next[field]);
    if (!prior || before !== after) clocks[field] = hlcNow();
  }
  next._f = clocks;
}

interface Change {
  table: string;
  op: "put" | "delete" | "clear";
  key?: string;
  data?: unknown;
  baseVersion?: number;
}

export interface CurrentUser {
  id: string;
  username: string;
}

let currentUser: CurrentUser | undefined;
export function getCurrentUser(): CurrentUser | undefined {
  return currentUser;
}

let serverAvailable = false;
let applyingRemote = false;
let flushing = false;
let retryTimer: number | undefined;

function syncDisabled(): boolean {
  try {
    return localStorage.getItem(NO_SYNC_KEY) === "1";
  } catch {
    return true;
  }
}

function loadOutbox(): Change[] {
  try {
    return JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? "[]") as Change[];
  } catch {
    return [];
  }
}

const outbox: Change[] = loadOutbox();

function saveOutbox(): void {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
  } catch {
    // Quota/read-only storage: sync degrades, local data is unaffected.
  }
}

function enqueue(changes: Change[]): void {
  outbox.push(...changes);
  saveOutbox();
  void flush();
}

/** Collapses repeated ops on the same row so a batch holds one op per key. */
function coalesce(changes: Change[]): Change[] {
  const out: (Change | null)[] = [];
  const index = new Map<string, number>();
  for (let c of changes) {
    if (c.op === "clear") {
      for (const [k, i] of [...index]) {
        if (k.startsWith(`${c.table}|`)) {
          out[i] = null;
          index.delete(k);
        }
      }
      out.push(c);
      continue;
    }
    const k = `${c.table}|${c.key}`;
    const prev = index.get(k);
    if (prev !== undefined) {
      // Keep the first op's base version — the row's server version hasn't
      // changed between the local edits being merged here.
      const prevChange = out[prev];
      if (c.op === "put" && prevChange?.op === "put") {
        c = { ...c, baseVersion: prevChange.baseVersion };
      }
      out[prev] = null;
    }
    index.set(k, out.length);
    out.push(c);
  }
  return out.filter((c): c is Change => c !== null);
}

interface PushResult {
  applied: { table: string; key: string; version: number }[];
  conflicts: { table: string; key: string }[];
  /** Rows the server field-merged; the replica adopts the merged result. */
  merged?: { table: string; key: string; version: number; data: unknown }[];
}

async function flush(): Promise<void> {
  if (flushing || !serverAvailable || outbox.length === 0) return;
  flushing = true;
  try {
    const compact = coalesce(outbox);
    outbox.length = 0;
    outbox.push(...compact);
    saveOutbox();

    let hadConflicts = false;
    while (outbox.length > 0) {
      const batch = outbox.slice(0, PUSH_BATCH);
      const res = await fetch("/api/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: CLIENT_ID, changes: batch }),
      });
      if (!res.ok) throw new Error(`push failed: ${res.status}`);
      const result = (await res.json()) as PushResult;
      outbox.splice(0, batch.length);
      saveOutbox();

      // Applied rows got a new server version; record it locally so the
      // next edit of the same row carries the right base version.
      applyingRemote = true;
      try {
        for (const row of result.applied) {
          await db.table(row.table).update(row.key, { _v: row.version });
        }
        for (const row of result.merged ?? []) {
          observeRowClocks(row.data);
          await db.table(row.table).put(row.data);
        }
      } finally {
        applyingRemote = false;
      }
      if (result.conflicts.length > 0) hadConflicts = true;
    }
    if (hadConflicts) {
      // Stale writes were dropped in favor of server state — converge.
      await pullLatest();
    }
  } catch {
    if (retryTimer === undefined) {
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void flush();
      }, RETRY_MS);
    }
  } finally {
    flushing = false;
  }
}

/* ------------------------------------------------- outbox middleware */

const txChanges = new WeakMap<object, Change[]>();

function recordOnCommit(trans: object, changes: Change[]): void {
  let list = txChanges.get(trans);
  if (!list) {
    list = [];
    txChanges.set(trans, list);
    (trans as IDBTransaction).addEventListener?.("complete", () => {
      const committed = txChanges.get(trans);
      if (committed && committed.length > 0) enqueue(committed);
    });
  }
  list.push(...changes);
}

function changesFor(table: string, keyPath: string, req: DBCoreMutateRequest): Change[] {
  if (req.type === "add" || req.type === "put") {
    return req.values.map((v) => {
      const row = v as Record<string, unknown>;
      return {
        table,
        op: "put" as const,
        key: String(row[keyPath]),
        data: v,
        baseVersion: Number(row._v ?? 0),
      };
    });
  }
  if (req.type === "delete") {
    return req.keys.map((k) => ({ table, op: "delete" as const, key: String(k) }));
  }
  // deleteRange is handled separately (expanded to per-key deletes before
  // the write); reaching here means a range we failed to expand — record
  // nothing rather than risk over-deleting server-side.
  return [];
}

const outboxMiddleware: Middleware<DBCore> = {
  stack: "dbcore",
  name: "sync-outbox",
  create(down) {
    return {
      ...down,
      table(name) {
        const table = down.table(name);
        if (!SYNCED.has(name)) return table;
        const keyPath = table.schema.primaryKey.keyPath as string;
        return {
          ...table,
          mutate(req) {
            const active = !applyingRemote && !syncDisabled();
            // LWW tables: stamp per-field clocks against the prior row
            // before the write lands, so both replica and server carry them.
            if (active && LWW_TABLES.has(name) && (req.type === "add" || req.type === "put")) {
              const keys = req.values.map((v) => (v as Record<string, unknown>)[keyPath]);
              return table.getMany({ trans: req.trans, keys }).then((priors) => {
                req.values.forEach((v, i) =>
                  stampFieldClocks(
                    priors[i] as Record<string, unknown> | undefined,
                    v as Record<string, unknown>,
                  ),
                );
                return table.mutate(req).then((res) => {
                  recordOnCommit(req.trans, changesFor(name, keyPath, req));
                  return res;
                });
              });
            }
            // Range deletes (incl. table.clear()): resolve the affected
            // primary keys BEFORE deleting and record per-key deletes.
            // Never map a range to a table-level clear — Dexie also uses
            // deleteRange for partial ranges, and a whole-table clear op
            // would wipe rows this client never touched.
            if (active && req.type === "deleteRange") {
              return table
                .query({
                  trans: req.trans,
                  values: false,
                  query: { index: table.schema.primaryKey, range: req.range },
                })
                .then(({ result }) =>
                  table.mutate(req).then((res) => {
                    recordOnCommit(
                      req.trans,
                      (result as unknown[]).map((k) => ({
                        table: name,
                        op: "delete" as const,
                        key: String(k),
                      })),
                    );
                    return res;
                  }),
                );
            }
            return table.mutate(req).then((res) => {
              if (active) {
                recordOnCommit(req.trans, changesFor(name, keyPath, req));
              }
              return res;
            });
          },
        };
      },
    };
  },
};

db.use(outboxMiddleware);

/* ---------------------------------------------------- remote applies */

interface Snapshot {
  tables: Record<string, unknown[]>;
  cursor: number;
}

/**
 * Incremental sync cursor: the last server change sequence this replica
 * has applied, per user. cursor 0 / unknown user → full snapshot.
 */
const LAST_USER_KEY = "focus:last-user";

function cursorKey(userId: string): string {
  return `focus:cursor:${userId}`;
}

function loadCursor(userId: string): number {
  try {
    if (localStorage.getItem(LAST_USER_KEY) !== userId) return 0;
    return Number(localStorage.getItem(cursorKey(userId)) ?? 0) || 0;
  } catch {
    return 0;
  }
}

function saveCursor(userId: string, cursor: number): void {
  try {
    localStorage.setItem(LAST_USER_KEY, userId);
    localStorage.setItem(cursorKey(userId), String(cursor));
  } catch {
    // Sync falls back to full snapshots; correctness unaffected.
  }
}

/**
 * Ratchets the HLC past every clock riding in a remote row (`_f` field
 * clocks, OR-Set tag clocks), so this device's next edit outranks
 * everything it has seen — the causality half of clock-skew safety.
 */
function observeRowClocks(row: unknown): void {
  if (typeof row !== "object" || row === null) return;
  const r = row as Record<string, unknown>;
  const fields = r._f as Record<string, number> | undefined;
  if (fields) for (const ts of Object.values(fields)) observeClock(ts);
  const tags = r.tagClocks as Record<string, { a: number; r?: number }> | undefined;
  if (tags) {
    for (const clock of Object.values(tags)) {
      observeClock(clock.a);
      if (clock.r !== undefined) observeClock(clock.r);
    }
  }
}

/** Measures the server clock against ours around a health round-trip. */
async function syncServerClock(): Promise<void> {
  const sentAt = Date.now();
  const res = await fetch("/api/health", { signal: AbortSignal.timeout(4000) });
  const receivedAt = Date.now();
  if (!res.ok) return;
  const health = (await res.json()) as { now?: number };
  if (typeof health.now === "number") setServerTime(health.now, sentAt, receivedAt);
}

async function replaceLocalFromSnapshot(snapshot: Snapshot): Promise<void> {
  applyingRemote = true;
  try {
    await db.transaction(
      "rw",
      SYNCED_TABLES.map((n) => db.table(n)),
      async () => {
        for (const name of SYNCED_TABLES) {
          const rows = snapshot.tables[name] ?? [];
          rows.forEach(observeRowClocks);
          await db.table(name).clear();
          if (rows.length > 0) await db.table(name).bulkAdd(rows);
        }
      },
    );
  } finally {
    applyingRemote = false;
  }
}

async function pullSnapshot(): Promise<void> {
  const res = await fetch("/api/sync/snapshot");
  if (!res.ok) throw new Error(`snapshot failed: ${res.status}`);
  const snapshot = (await res.json()) as Snapshot;
  await replaceLocalFromSnapshot(snapshot);
  if (currentUser) saveCursor(currentUser.id, snapshot.cursor);
}

interface Delta {
  full?: boolean;
  changes?: RemoteEvent["changes"];
  cursor: number;
}

/**
 * Brings the replica up to date: a cheap "changes since cursor" delta when
 * possible, the full snapshot otherwise. Cost is proportional to what
 * changed, not to workspace size.
 */
async function pullLatest(): Promise<void> {
  const uid = currentUser?.id;
  const since = uid ? loadCursor(uid) : 0;
  if (!uid || since === 0) {
    await pullSnapshot();
    return;
  }
  const res = await fetch(`/api/sync/changes?since=${since}`);
  if (!res.ok) {
    await pullSnapshot();
    return;
  }
  const delta = (await res.json()) as Delta;
  if (delta.full || !delta.changes) {
    await pullSnapshot();
    return;
  }
  if (delta.changes.length > 0) {
    await applyRemoteEvent({ changes: delta.changes });
  }
  saveCursor(uid, delta.cursor);
}

interface RemoteEvent {
  changes: { table: string; op: "put" | "delete" | "clear"; key?: string; data?: unknown }[];
}

async function applyRemoteEvent(event: RemoteEvent): Promise<void> {
  applyingRemote = true;
  try {
    for (const c of event.changes) {
      if (!SYNCED.has(c.table)) continue;
      const table = db.table(c.table);
      if (c.op === "put" && c.data) {
        observeRowClocks(c.data);
        await table.put(c.data);
      }
      else if (c.op === "delete" && c.key !== undefined) await table.delete(c.key);
      else if (c.op === "clear") await table.clear();
    }
  } finally {
    applyingRemote = false;
  }
}

let eventSource: EventSource | undefined;

/** Live updates from other windows/devices of the same user. */
function startEventStream(): void {
  if (eventSource) return;
  eventSource = new EventSource(`/api/sync/events?client=${CLIENT_ID}`);
  eventSource.onmessage = (msg) => {
    try {
      const event = JSON.parse(msg.data) as RemoteEvent;
      void applyRemoteEvent(event);
    } catch {
      // Malformed frame — the next boot pull converges regardless.
    }
  };
  // EventSource reconnects automatically after errors; anything broadcast
  // while we were disconnected was missed, so catch up from the cursor.
  let dropped = false;
  eventSource.onerror = () => {
    dropped = true;
  };
  eventSource.onopen = () => {
    if (!dropped) return;
    dropped = false;
    // A drop may mean the device slept/travelled — re-measure the clock
    // offset alongside catching up on missed changes.
    void syncServerClock().catch(() => {});
    void pullLatest().catch(() => {
      // Server briefly unreachable — the flush retry loop reconverges.
    });
  };
}

/* ------------------------------------------------------ boot sequence */

export type SyncStatus = "ok" | "offline" | "unauthenticated" | "disabled";

/**
 * Runs before first render. The backend is required: "offline" blocks the
 * app, "unauthenticated" shows the sign-in screen. "disabled" is the
 * test-only escape hatch (e2e sets the no-sync flag).
 */
export async function initSync(): Promise<SyncStatus> {
  if (syncDisabled()) return "disabled";
  try {
    const sentAt = Date.now();
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(4000) });
    const receivedAt = Date.now();
    if (!res.ok) return "offline";
    const health = (await res.json()) as { sync?: boolean; now?: number };
    if (!health.sync) return "offline";
    if (typeof health.now === "number") setServerTime(health.now, sentAt, receivedAt);
  } catch {
    return "offline";
  }

  try {
    const me = await fetch("/api/me");
    if (me.status === 401) return "unauthenticated";
    if (!me.ok) return "offline";
    currentUser = (await me.json()) as CurrentUser;
  } catch {
    return "offline";
  }

  serverAvailable = true;
  try {
    // Changes queued while the server was down go up before pulling.
    await flush();
    await pullLatest();
    startEventStream();
    return "ok";
  } catch (err) {
    console.error("[focus-sync] initial sync failed:", err);
    return "offline";
  }
}
