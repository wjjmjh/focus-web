import Dexie, { type DBCore, type DBCoreMutateRequest, type Middleware } from "dexie";
import { db } from "../../db/database";
import { hlcNow } from "../clock";
import { reportSync } from "./status";
import { LWW_TABLES, SYNCED, type Change, type OutboxRow } from "./types";

/**
 * Outbox recording (F03): every committed local mutation of a synced table
 * writes a queue row *in the same IndexedDB transaction*, so a crash can
 * never leave a committed change without its sync operation. Multi-tab
 * safety comes from the queue living in shared IndexedDB plus a Web-Locks
 * dispatcher (see dispatch.ts); persistence failures abort the user's
 * mutation instead of silently claiming success.
 */

const NO_SYNC_KEY = "focus:no-sync";

export function syncDisabled(): boolean {
  try {
    return localStorage.getItem(NO_SYNC_KEY) === "1";
  } catch {
    return true;
  }
}

/**
 * The account all newly recorded work belongs to. "" until boot identifies
 * the user; ""-rows are never pushed (they only occur in tests - the app
 * gates rendering, and therefore mutations, behind boot).
 */
let activeUserId = "";
export function setActiveUser(id: string): void {
  activeUserId = id;
}
export function getActiveUserId(): string {
  return activeUserId;
}

/**
 * Generation access (T01/U01): the value lives in the shared `_meta` table,
 * transactional with the replica it describes and visible to every tab the
 * moment a transition commits. localStorage only mirrors it as a fallback
 * for pre-upgrade state; there is deliberately NO per-tab module copy - a
 * per-window variable is exactly what let one tab keep stamping under an
 * obsolete generation (U01).
 */
export function generationMetaKey(userId: string): string {
  return `generation:${userId}`;
}

function generationFallback(userId: string): number {
  try {
    return Number(localStorage.getItem(`focus:generation:${userId}`) ?? 0) || 0;
  } catch {
    return 0;
  }
}

export async function getGeneration(userId: string): Promise<number> {
  const row = await db._meta.get(generationMetaKey(userId));
  return row?.value ?? generationFallback(userId);
}

/** Mirrors to localStorage for legacy readers; _meta is the truth. */
export async function setGeneration(userId: string, generation: number): Promise<void> {
  await db._meta.put({ key: generationMetaKey(userId), value: generation });
  try {
    localStorage.setItem(`focus:generation:${userId}`, String(generation));
  } catch {
    // Mirror only.
  }
}

export function cursorMetaKey(userId: string): string {
  return `cursor:${userId}`;
}

function cursorFallback(userId: string): number {
  try {
    if (localStorage.getItem("focus:last-user") !== userId) return 0;
    return Number(localStorage.getItem(`focus:cursor:${userId}`) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/**
 * The shared committed cursor (Z01): `_meta` is the transactional truth
 * (written in the same transaction as the rows it describes); the
 * localStorage mirror covers pre-upgrade state and synchronous writers.
 * The max of the two is monotonic within a generation across tabs.
 */
export async function getSharedCursor(userId: string): Promise<number> {
  const row = await db._meta.get(cursorMetaKey(userId));
  return Math.max(row?.value ?? 0, cursorFallback(userId));
}

/** Test seam kept for the adopted review probes. */
export function setActiveGeneration(gen: number): void {
  try {
    localStorage.setItem(`focus:generation:${activeUserId}`, String(gen));
  } catch {
    // Fallback store only.
  }
  void db._meta.put({ key: generationMetaKey(activeUserId), value: gen });
}

/** Marks a Dexie transaction as server-originated so it is not re-recorded. */
export function markServerOrigin(trans: unknown): void {
  (trans as { __fromServer?: boolean }).__fromServer = true;
}

function isServerOrigin(): boolean {
  const t = Dexie.currentTransaction as { __fromServer?: boolean } | null;
  return !!t?.__fromServer;
}

/** One group per local transaction: batches never split it (C02). */
const groupIds = new WeakMap<object, string>();
function groupIdFor(trans: object): string {
  let id = groupIds.get(trans);
  if (!id) {
    id = crypto.randomUUID();
    groupIds.set(trans, id);
  }
  return id;
}

/**
 * Every read-write transaction that touches a synced table transparently
 * includes the outbox store, so queue rows commit atomically with the
 * domain write. This is the dexie-observable technique.
 */
export function widenTransactionScope(): void {
  const dbAny = db as unknown as {
    _createTransaction: (
      mode: IDBTransactionMode,
      storeNames: string[],
      dbSchema: unknown,
      parent?: unknown,
    ) => unknown;
  };
  const original = dbAny._createTransaction.bind(db);
  dbAny._createTransaction = (mode, storeNames, dbSchema, parent) => {
    let names = storeNames;
    if (mode === "readwrite" && storeNames.some((n) => SYNCED.has(n))) {
      const extra = ["_outbox", "_meta"].filter((n) => !storeNames.includes(n));
      if (extra.length > 0) names = [...storeNames, ...extra];
    }
    return original(mode, names, dbSchema, parent);
  };
}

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
        opId: crypto.randomUUID(),
      };
    });
  }
  if (req.type === "delete") {
    return req.keys.map((k) => ({
      table,
      op: "delete" as const,
      key: String(k),
      opId: crypto.randomUUID(),
    }));
  }
  // deleteRange is expanded to per-key deletes before the write; reaching
  // here means a range we failed to expand - record nothing rather than
  // risk over-deleting server-side.
  return [];
}

/** Called by dispatch.ts after a commit lands new queue rows. */
let onEnqueued: (() => void) | undefined;
export function setOnEnqueued(fn: () => void): void {
  onEnqueued = fn;
}

function writeOutboxRows(
  outboxCore: ReturnType<DBCore["table"]>,
  metaCore: ReturnType<DBCore["table"]>,
  req: DBCoreMutateRequest,
  changes: Change[],
  failures?: { [index: number]: unknown },
): Promise<unknown> {
  // A bulk write can partially fail with the caller catching the error and
  // committing the successful siblings - the failed rows never landed and
  // must not be queued.
  const succeeded =
    failures && Object.keys(failures).length > 0
      ? changes.filter((_, i) => failures[i] === undefined)
      : changes;
  if (succeeded.length === 0) return Promise.resolve();
  const groupId = groupIdFor(req.trans);
  // The generation is read from the SAME transaction that records the
  // mutation (U01): a write that lands before a transition commits is
  // stamped with the old generation (and quarantined by that transition);
  // one after it reads the new generation. No window in between exists.
  return metaCore
    .get({ trans: req.trans, key: generationMetaKey(activeUserId) })
    .then((meta) => {
      const generation =
        (meta as { value?: number } | undefined)?.value ?? generationFallback(activeUserId);
      const rows: OutboxRow[] = succeeded.map((change) => ({
        userId: activeUserId,
        groupId,
        generation,
        change,
      }));
      return outboxCore.mutate({ type: "add", trans: req.trans, values: rows });
    })
    .then((res) => {
      if (res.numFailures > 0) {
        // Queue write failed: fail the whole transaction rather than let a
        // committed change exist without its sync operation.
        throw res.failures[0];
      }
      const idb = req.trans as unknown as IDBTransaction;
      idb.addEventListener?.("complete", () => {
        reportSync({ state: "pending" });
        onEnqueued?.();
      });
      return res;
    });
}

export const outboxMiddleware: Middleware<DBCore> = {
  stack: "dbcore",
  name: "sync-outbox",
  create(down) {
    return {
      ...down,
      table(name) {
        const table = down.table(name);
        if (!SYNCED.has(name)) return table;
        const keyPath = table.schema.primaryKey.keyPath as string;
        const outboxCore = () => down.table("_outbox");
        const metaCore = () => down.table("_meta");
        return {
          ...table,
          mutate(req) {
            const active = !isServerOrigin() && !syncDisabled();
            if (!active) return table.mutate(req);
            if (req.type === "add" || req.type === "put") {
              const keys = req.values.map((v) => (v as Record<string, unknown>)[keyPath]);
              return table.getMany({ trans: req.trans, keys }).then((priors) => {
                req.values.forEach((v, i) => {
                  const prior = priors[i] as Record<string, unknown> | undefined;
                  const row = v as Record<string, unknown>;
                  // A caller that rebuilds the object (settings, saved
                  // views) drops the acknowledged server version; restore
                  // it from the stored row so the queued change carries the
                  // right CAS base instead of 0 (R05).
                  if (prior && row._v === undefined && prior._v !== undefined) {
                    row._v = prior._v;
                  }
                  // LWW tables additionally stamp per-field clocks so both
                  // replica and server can merge by newest writer.
                  if (LWW_TABLES.has(name)) stampFieldClocks(prior, row);
                });
                return table
                  .mutate(req)
                  .then((res) =>
                    writeOutboxRows(
                      outboxCore(),
                      metaCore(),
                      req,
                      changesFor(name, keyPath, req),
                      res.failures,
                    ).then(() => res),
                  );
              });
            }
            // Range deletes (incl. table.clear()): resolve the affected
            // primary keys BEFORE deleting and record per-key deletes.
            // Never map a range to a table-level clear - Dexie also uses
            // deleteRange for partial ranges, and a whole-table clear op
            // would wipe rows this client never touched.
            if (req.type === "deleteRange") {
              return table
                .query({
                  trans: req.trans,
                  values: false,
                  query: { index: table.schema.primaryKey, range: req.range },
                })
                .then(({ result }) =>
                  table.mutate(req).then((res) =>
                    writeOutboxRows(
                      outboxCore(),
                      metaCore(),
                      req,
                      (result as unknown[]).map((k) => ({
                        table: name,
                        op: "delete" as const,
                        key: String(k),
                        opId: crypto.randomUUID(),
                      })),
                      res.failures,
                    ).then(() => res),
                  ),
                );
            }
            return table
              .mutate(req)
              .then((res) =>
                writeOutboxRows(
                  outboxCore(),
                  metaCore(),
                  req,
                  changesFor(name, keyPath, req),
                  res.failures,
                ).then(() => res),
              );
          },
        };
      },
    };
  },
};

/* ------------------------------------------------ queue inspection API */

export async function pendingRowsFor(userId: string): Promise<OutboxRow[]> {
  const rows = await db._outbox.where("userId").equals(userId).sortBy("seq");
  return rows.filter((r) => !r.quarantined);
}

export async function pendingCountFor(userId: string): Promise<number> {
  return (await pendingRowsFor(userId)).length;
}

/** Rows the server refused (stale generation / poisoned payload). */
export async function quarantinedRowsFor(userId: string): Promise<OutboxRow[]> {
  const rows = await db._outbox.where("userId").equals(userId).sortBy("seq");
  return rows.filter((r) => r.quarantined === 1);
}

/** Marks queue rows as quarantined instead of deleting them: the work is
 * preserved for explicit inspection, export, or discard (R06). Legacy
 * path - the autonomous engine archives instead (archiveRefused); this
 * remains for tests and for clearing rows written by older builds. */
export async function quarantineRows(seqs: number[]): Promise<void> {
  await db._outbox
    .where("seq")
    .anyOf(seqs)
    .modify((r) => {
      r.quarantined = 1;
    });
}

/**
 * Autonomous handling of server-refused work (R06, revised): the payloads
 * move to the local recovery archive and leave the queue in one
 * transaction - sync continues without attention, nothing is lost, and
 * the archive is inspectable in Settings. Retrying refused bytes can
 * never succeed, so removal is the only move that unwedges the queue.
 */
export async function archiveRefused(userId: string, seqs: number[]): Promise<void> {
  await db.transaction("rw", [db._outbox, db._recovery], async () => {
    const rows = (await db._outbox.where("seq").anyOf(seqs).toArray()).sort(
      (a, b) => a.seq! - b.seq!,
    );
    if (rows.length === 0) return;
    await db._recovery.add({
      userId,
      at: new Date().toISOString(),
      kind: "refused",
      changes: rows.map((r) => r.change),
    });
    await db._outbox.bulkDelete(rows.map((r) => r.seq!));
  });
}

/** Keys (table|key) with still-queued local intent - remote data must not clobber them. */
export async function pendingKeySet(userId: string): Promise<Set<string>> {
  const rows = await pendingRowsFor(userId);
  const keys = new Set<string>();
  for (const r of rows) {
    if (r.change.key !== undefined) keys.add(`${r.change.table}|${r.change.key}`);
  }
  return keys;
}

/** Test seam: all queued changes regardless of account, in commit order. */
export async function pendingChanges(): Promise<readonly Change[]> {
  const rows = await db._outbox.orderBy("seq").toArray();
  return rows.map((r) => r.change);
}

/** Test seam: drops every queued change. */
export async function clearPendingChanges(): Promise<void> {
  await db._outbox.clear();
}

/**
 * One-time adoption of the pre-v2 localStorage queues into IndexedDB. Only
 * the signed-in account's queue is adopted; other accounts' queues stay
 * quarantined in localStorage until their owner signs in.
 */
export async function migrateLegacyOutbox(userId: string): Promise<void> {
  try {
    // The unscoped pre-F02 queue belonged to whoever the replica marker
    // named; move it under that account's scoped key first.
    const legacy = localStorage.getItem("focus:outbox");
    if (legacy !== null) {
      const owner = localStorage.getItem("focus:last-user");
      if (owner && localStorage.getItem(`focus:outbox:${owner}`) === null) {
        localStorage.setItem(`focus:outbox:${owner}`, legacy);
      }
      localStorage.removeItem("focus:outbox");
    }
    const scopedKey = `focus:outbox:${userId}`;
    const scoped = localStorage.getItem(scopedKey);
    if (scoped !== null) {
      const changes = JSON.parse(scoped) as Change[];
      if (changes.length > 0) {
        const groupId = crypto.randomUUID();
        await db._outbox.bulkAdd(
          changes.map((change) => ({
            userId,
            groupId,
            change: { opId: crypto.randomUUID(), ...change },
          })),
        );
      }
      localStorage.removeItem(scopedKey);
    }
  } catch {
    // Storage unavailable: nothing to adopt.
  }
}

/**
 * Boot-time adoption of pre-generation queue rows (T01/T04): their
 * workspace is the one this device last synced (the stored generation) -
 * stamping them with it means a restore that happened while this device
 * was offline quarantines them at the next transition instead of letting
 * them slip through as "unknown".
 */
export async function adoptLegacyGenerations(userId: string, generation: number): Promise<void> {
  await db._outbox
    .where("userId")
    .equals(userId)
    .filter((r) => r.generation === undefined)
    .modify((r) => {
      r.generation = generation;
    });
}
