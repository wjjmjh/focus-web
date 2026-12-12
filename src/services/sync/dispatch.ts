import { db } from "../../db/database";
import {
  getActiveUserId,
  getGeneration,
  markServerOrigin,
  pendingCountFor,
  quarantineRows,
} from "./outbox";
import { saveGeneration, observeRowClocks, scheduleCatchUp } from "./remote";
import { mergeLwwRows } from "./rowMerge";
import { reportSync, useSyncStatus } from "./status";
import {
  LWW_TABLES,
  SYNCED_TABLES,
  type Change,
  type InflightRequest,
  type OutboxRow,
  type PushResult,
} from "./types";

/**
 * Push dispatch (F03/C02/R01-R03): drains the shared IndexedDB queue to the
 * server. A Web Lock elects one flusher across tabs. Each push is FROZEN
 * verbatim before it is sent (R01): a retry after a lost response resends
 * the exact same bytes and operation ids - never a recompacted payload -
 * because the server may already have recorded those ids. Compaction only
 * ever touches rows that have never been sent, and preserves each row's
 * original position so a parent's creation stays ahead of its children
 * (R02). Acknowledgement processing - queue deletion, version adoption,
 * and rebasing still-pending edits onto merged rows - happens in one
 * IndexedDB transaction (R03).
 */

const PUSH_BATCH = 500;
const RETRY_MS = 30_000;
const FLUSH_LOCK = "focus-sync:flush";

/** Identifies this window to the SSE hub so it never echoes its own pushes. */
export const CLIENT_ID = crypto.randomUUID();

let serverAvailable = false;
export function setServerAvailable(v: boolean): void {
  serverAvailable = v;
}
export function isServerAvailable(): boolean {
  return serverAvailable;
}

let retryTimer: number | undefined;
let onConflicts: (() => void) | undefined;
export function setOnConflicts(fn: () => void): void {
  onConflicts = fn;
}

let onQuarantine: ((count: number, reason: "stale_generation" | "rejected") => void) | undefined;
export function setOnQuarantine(fn: typeof onQuarantine): void {
  onQuarantine = fn;
}

let unauthorizedHandler: (() => void) | undefined;
export function setUnauthorizedHandler(fn: () => void): void {
  unauthorizedHandler = fn;
}

/** Restore holds this exclusively so no push can interleave with it (R06). */
export async function withExclusiveFlushLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(FLUSH_LOCK, fn);
  }
  return fn();
}

async function withFlushLock(fn: () => Promise<void>): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    await navigator.locks.request(FLUSH_LOCK, { ifAvailable: true }, async (lock) => {
      if (lock) await fn();
    });
    return;
  }
  // No Web Locks (tests / very old engines): single-context execution.
  await fn();
}

/** Extends the slice so the last included group is complete (C02). */
function groupAligned(rows: OutboxRow[], limit: number): OutboxRow[] {
  if (rows.length <= limit) return rows;
  let end = limit;
  const lastGroup = rows[limit - 1].groupId;
  while (end < rows.length && rows[end].groupId === lastGroup) end++;
  return rows.slice(0, end);
}

/**
 * Collapses repeated never-sent ops on the same row so a batch holds one op
 * per key. The compacted op keeps the EARLIEST position (a later parent
 * rename must not move the parent's creation behind its children - R02),
 * the first op's base version (the row's server version did not change
 * between the local edits merged here), and the first op's idempotency key
 * (safe precisely because none of these rows has ever been sent - R01).
 */
function coalesceRows(rows: OutboxRow[]): { compact: Change[]; sources: number[][] } {
  const out: ({ change: Change; seqs: number[] } | null)[] = [];
  const index = new Map<string, number>();
  for (const row of rows) {
    let c = row.change;
    const seq = row.seq!;
    if (c.op === "clear") {
      for (const [k, i] of [...index]) {
        if (k.startsWith(`${c.table}|`)) {
          out[i] = null;
          index.delete(k);
        }
      }
      out.push({ change: c, seqs: [seq] });
      continue;
    }
    const k = `${c.table}|${c.key}`;
    const prev = index.get(k);
    if (prev !== undefined) {
      const prevEntry = out[prev];
      if (prevEntry) {
        if (c.op === "put" && prevEntry.change.op === "put") {
          c = { ...c, baseVersion: prevEntry.change.baseVersion, opId: prevEntry.change.opId };
        }
        // Replace in place: dependency order is positional.
        out[prev] = { change: c, seqs: [...prevEntry.seqs, seq] };
        continue;
      }
    }
    index.set(k, out.length);
    out.push({ change: c, seqs: [seq] });
  }
  const entries = out.filter((e): e is { change: Change; seqs: number[] } => e !== null);
  return { compact: entries.map((e) => e.change), sources: entries.map((e) => e.seqs) };
}

/**
 * Rows to set aside for a rejected push: the rows behind the server-named
 * invalid changes, widened to their whole transaction groups (C02 - a group
 * must never apply in part). Falls back to every row the request carried
 * when the response names nothing usable (an older server, or indices that
 * point nowhere), so a rejected push always quarantines something and the
 * flush loop cannot spin on the same poison.
 */
async function poisonedSeqs(request: InflightRequest, indices: unknown): Promise<number[]> {
  const { sources } = request;
  if (!sources || !Array.isArray(indices)) return request.seqs;
  const direct = new Set<number>();
  for (const i of indices) {
    if (typeof i === "number" && sources[i]) for (const seq of sources[i]) direct.add(seq);
  }
  if (direct.size === 0) return request.seqs;
  const rows = await db._outbox.where("seq").anyOf(request.seqs).toArray();
  const groups = new Set(rows.filter((r) => direct.has(r.seq!)).map((r) => r.groupId));
  return rows
    .filter((r) => direct.has(r.seq!) || groups.has(r.groupId))
    .map((r) => r.seq!);
}

async function refreshPendingStatus(userId: string): Promise<void> {
  const pendingCount = await pendingCountFor(userId);
  reportSync({
    pendingCount,
    ...(pendingCount === 0 && serverAvailable
      ? { state: "synced" as const, lastSyncedAt: Date.now() }
      : {}),
  });
}

export type FlushOutcome = "clean" | "pending" | "unauthorized";

/** Builds and persists the next frozen request, or returns the current one. */
async function nextInflight(userId: string): Promise<InflightRequest | undefined> {
  const existing = await db._inflight.get(userId);
  if (existing) return existing;
  // ONE generation read (from the shared transactional metadata) decides
  // both eligibility and the request's fence - no second read after an
  // await can disagree with the first (U01).
  const currentGeneration = await getGeneration(userId);
  const rows = (await db._outbox.where("userId").equals(userId).sortBy("seq")).filter(
    // Only work made in the CURRENT workspace generation is eligible;
    // anything else waits for the transition quarantine (T01). Unknown
    // generations were adopted at boot.
    (r) => !r.quarantined && (r.generation ?? 0) === currentGeneration,
  );
  if (rows.length === 0) return undefined;
  const batch = groupAligned(rows, PUSH_BATCH);
  const { compact, sources } = coalesceRows(batch);
  const request: InflightRequest = {
    userId,
    changes: compact,
    seqs: sources.flat(),
    sources,
    generation: currentGeneration,
  };
  // Persisted BEFORE the send: if the response is lost, the retry resends
  // exactly this (R01).
  await db._inflight.put(request);
  return request;
}

/** Acknowledgement: everything in ONE transaction (R03). */
async function applyPushResult(userId: string, request: InflightRequest, result: PushResult) {
  let versionJump = false;
  await db.transaction(
    "rw",
    [...SYNCED_TABLES.map((n) => db.table(n)), db._outbox, db._inflight, db._shadow],
    async (trans) => {
      markServerOrigin(trans);
      await db._outbox.bulkDelete(request.seqs);
      await db._inflight.delete(userId);

      // Later queued edits (never sent) for the acked rows, read inside
      // this transaction so no new write can slip between decision and
      // application.
      const remaining = (
        await db._outbox.where("userId").equals(userId).toArray()
      ).filter((r) => !r.quarantined);
      const laterPutsByKey = new Map<string, OutboxRow[]>();
      for (const r of remaining) {
        if (r.change.op !== "put") continue;
        const key = `${r.change.table}|${r.change.key}`;
        const list = laterPutsByKey.get(key) ?? [];
        list.push(r);
        laterPutsByKey.set(key, list);
      }

      const adoptVersion = async (table: string, key: string, version: number) => {
        for (const r of laterPutsByKey.get(`${table}|${key}`) ?? []) {
          await db._outbox.update(r.seq!, {
            change: { ...r.change, baseVersion: version },
          });
        }
      };

      // A receipt records what the OPERATION did; a shadow records the
      // newest authoritative row catch-up had to defer while this very
      // operation was pending (V01). When the shadow is newer, IT is the
      // truth the replica (and any still-pending rebase) must converge to -
      // the cursor has already passed it, no delta will bring it again.
      const shadowFor = async (table: string, key: string) =>
        db._shadow.get(`${userId}|${table}|${key}`);
      const clearShadow = (table: string, key: string) =>
        db._shadow.delete(`${userId}|${table}|${key}`);

      for (const row of result.applied) {
        // Delete acknowledgements first (X02): the frozen request tells us
        // what the operation WAS. A successful deletion means tombstone -
        // the server never accepts a put after it - so an older retained
        // live-row shadow is obsolete, whatever its version number; the
        // two must never be compared as if both were put versions.
        const sentDelete = request.changes.find(
          (c) => c.op === "delete" && c.table === row.table && c.key === row.key,
        );
        if (sentDelete) {
          await db.table(row.table).delete(row.key);
          await clearShadow(row.table, row.key);
          continue;
        }
        // The version this ack SHOULD carry is base+1 of the acked change.
        // A jump means the server state contains contributions this client
        // has not seen (e.g. a merge whose response was lost, T02): the
        // acked version must NOT be adopted - neither into the stored row
        // nor into pending bases. Pending edits then push with their stale
        // base, which the server field-merges (LWW) or conflicts (CAS)
        // into a correct converged outcome; a catch-up fetches the
        // authoritative row.
        const sentPut = request.changes.find(
          (c) => c.op === "put" && c.table === row.table && c.key === row.key,
        );
        const shadow = await shadowFor(row.table, row.key);
        if (shadow?.deleted) {
          // Authoritative absence (W01): the ack cannot resurrect the row.
          await db.table(row.table).delete(row.key);
          await clearShadow(row.table, row.key);
          continue;
        }
        if (shadow && shadow.version >= row.version) {
          // Catch-up retained a row at least as new as this receipt while
          // the operation was pending: the shadow is current server truth.
          // ">=" matters for a retried creation whose fresh row catch-up
          // already consumed at the SAME version (Y01) - the local row is
          // absent and only the shadow can restore it. Apply it (unless
          // yet-later local intent exists, which then rebases onto it) and
          // never let the ack finalize the replica behind it (V01).
          const later = laterPutsByKey.get(`${row.table}|${row.key}`) ?? [];
          if (later.length === 0) {
            await db.table(row.table).put(shadow.data);
          } else {
            for (const r of later) {
              const rebased = LWW_TABLES.has(row.table)
                ? {
                    ...mergeLwwRows(
                      shadow.data as Record<string, unknown>,
                      r.change.data as Record<string, unknown>,
                    ),
                    _v: shadow.version,
                  }
                : { ...(r.change.data as Record<string, unknown>), _v: shadow.version };
              await db._outbox.update(r.seq!, {
                change: { ...r.change, data: rebased, baseVersion: shadow.version },
              });
              await db.table(row.table).put(rebased);
            }
          }
          await clearShadow(row.table, row.key);
          continue;
        }
        await clearShadow(row.table, row.key);
        if (!sentPut || row.version === (sentPut.baseVersion ?? 0) + 1) {
          // Delete acks, or a put whose version is exactly base+1: nothing
          // was missed - adopt, but never regress a row that catch-up has
          // already moved past this acknowledgement (U02).
          const existing = (await db.table(row.table).get(row.key)) as
            | { _v?: number }
            | undefined;
          if (existing !== undefined && (existing._v ?? 0) < row.version) {
            await db.table(row.table).update(row.key, { _v: row.version });
          }
          await adoptVersion(row.table, row.key, row.version);
        } else {
          versionJump = true;
        }
      }
      for (const row of result.merged ?? []) {
        observeRowClocks(row.data);
        // An operation receipt proves what the operation DID - not that its
        // row is still current (U02). Catch-up may already have consumed a
        // newer deletion (row absent) or a newer version (higher _v);
        // applying the historical row would resurrect or regress it, and
        // the cursor has no delta left to repair that.
        const existing = (await db.table(row.table).get(row.key)) as
          | { _v?: number }
          | undefined;
        if (existing === undefined || (existing._v ?? 0) >= row.version) {
          await clearShadow(row.table, row.key);
          continue;
        }
        // A newer authoritative row was skipped while this operation was
        // pending: the shadow supersedes the historical receipt (V01).
        const shadow = await shadowFor(row.table, row.key);
        if (shadow?.deleted) {
          // The authoritative state is "gone" (snapshot absence, W01):
          // a historical receipt cannot resurrect it. Any still-pending
          // local intent pushes, meets the tombstone, and conflicts.
          await db.table(row.table).delete(row.key);
          await clearShadow(row.table, row.key);
          continue;
        }
        const authoritative =
          shadow && shadow.version > row.version
            ? { data: shadow.data as Record<string, unknown>, version: shadow.version }
            : { data: row.data as Record<string, unknown>, version: row.version };
        await clearShadow(row.table, row.key);
        const later = laterPutsByKey.get(`${row.table}|${row.key}`) ?? [];
        if (later.length === 0) {
          await db.table(row.table).put(authoritative.data);
          continue;
        }
        // A later local edit is pending: a version bump alone would let its
        // stale full-row body revert the other device's merged fields.
        // Rebase the pending payload onto the merged server row with the
        // same field-LWW rule the server uses (R03).
        for (const r of later) {
          const rebased = LWW_TABLES.has(row.table)
            ? {
                ...mergeLwwRows(authoritative.data, r.change.data as Record<string, unknown>),
                _v: authoritative.version,
              }
            : { ...(r.change.data as Record<string, unknown>), _v: authoritative.version };
          await db._outbox.update(r.seq!, {
            change: { ...r.change, data: rebased, baseVersion: authoritative.version },
          });
          // The replica shows the rebased row (local intent + merged remote
          // fields) rather than either side alone.
          await db.table(row.table).put(rebased);
        }
      }
    },
  );
  if (versionJump) {
    // Fetch the authoritative rows we evidently missed.
    void scheduleCatchUp();
  }
}

export async function flush(): Promise<FlushOutcome> {
  const userId = getActiveUserId();
  if (!serverAvailable || !userId) return "pending";
  let outcome: FlushOutcome = "clean";
  await withFlushLock(async () => {
    let hadConflicts = false;
    try {
      for (;;) {
        const request = await nextInflight(userId);
        if (!request) break;

        const res = await fetch("/api/sync/push", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clientId: CLIENT_ID,
            account: userId,
            generation: request.generation,
            changes: request.changes,
          }),
          signal: AbortSignal.timeout(60_000),
        });
        if (res.status === 401) {
          outcome = "unauthorized";
          reportSync({ state: "unauthenticated" });
          unauthorizedHandler?.();
          return;
        }
        if (res.status === 400) {
          // The server rejected the payload outright. Retrying identical
          // bytes can never succeed - quarantine instead of wedging the
          // queue forever, and surface it (never silent loss). When the
          // server names the invalid changes, set aside only their rows
          // (whole transaction groups - C02) so innocent co-batched work
          // is pushed again on the next loop instead of quarantined.
          const body = (await res.json().catch(() => ({}))) as { indices?: unknown };
          const poisoned = await poisonedSeqs(request, body.indices);
          await quarantineRows(poisoned);
          await db._inflight.delete(userId);
          onQuarantine?.(poisoned.length, "rejected");
          continue;
        }
        if (res.status === 409) {
          const body = (await res.json().catch(() => ({}))) as {
            code?: string;
            generation?: number;
          };
          if (body.code === "stale_generation" || body.code === "generation_required") {
            // The workspace was replaced by a restore (or this queue
            // predates fencing): the rows belong to another generation.
            // Quarantine exactly those, adopt the server's generation, and
            // re-snapshot (R06/T01/T04).
            const serverGen = body.generation ?? 0;
            const all = await db._outbox.where("userId").equals(userId).toArray();
            await quarantineRows(
              all
                .filter((r) => !r.quarantined && (r.generation ?? 0) !== serverGen)
                .map((r) => r.seq!),
            );
            await db._inflight.delete(userId);
            if (body.generation !== undefined) saveGeneration(userId, body.generation);
            onQuarantine?.(request.seqs.length, "stale_generation");
            hadConflicts = true;
            break;
          }
          if (body.code === "account_mismatch") {
            // Another tab switched accounts under us: reboot cleanly.
            unauthorizedHandler?.();
            return;
          }
          throw new Error("push failed: 409");
        }
        if (!res.ok) throw new Error(`push failed: ${res.status}`);
        const result = (await res.json()) as PushResult;
        await applyPushResult(userId, request, result);
        if (result.conflicts.length > 0) {
          hadConflicts = true;
          reportSync({
            conflictCount: useSyncStatus.getState().conflictCount + result.conflicts.length,
          });
        }
      }
      if (hadConflicts) onConflicts?.();
    } catch {
      outcome = "pending";
      reportSync({ state: serverAvailable ? "pending" : "offline" });
      if (retryTimer === undefined) {
        retryTimer = window.setTimeout(() => {
          retryTimer = undefined;
          void flush();
        }, RETRY_MS);
      }
    } finally {
      await refreshPendingStatus(userId).catch(() => undefined);
    }
  });
  return outcome;
}
