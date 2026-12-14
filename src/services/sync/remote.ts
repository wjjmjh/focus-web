import { db } from "../../db/database";
import { observeClock, syncServerClock } from "../clock";
import { CLIENT_ID } from "./dispatch";
import {
  cursorMetaKey,
  generationMetaKey,
  getActiveUserId,
  getGeneration,
  getSharedCursor,
  markServerOrigin,
  pendingRowsFor,
  setGeneration,
} from "./outbox";
import { reportSync } from "./status";
import { validateRemoteRow } from "./validate";
import { SYNCED, SYNCED_TABLES, type Delta, type RemoteChange, type Snapshot } from "./types";

/**
 * Remote application (F04/F05): everything the server sends is applied in
 * one marked, atomic transaction, strictly serialized through a single
 * catch-up chain - a remote apply can never interleave with another, and a
 * local edit during an apply is recorded normally because origin is marked
 * per transaction, not by a global flag.
 *
 * SSE is treated as an invalidation signal: every event, reconnect, and a
 * periodic reconciliation timer all funnel into the same serialized
 * "pull changes since cursor" path. Rows with still-queued local intent are
 * never clobbered by remote data - the queued push will merge server-side.
 */

const LAST_USER_KEY = "focus:last-user";
const RECONCILE_MS = 5 * 60_000;

function cursorKey(userId: string): string {
  return `focus:cursor:${userId}`;
}
function generationKey(userId: string): string {
  return `focus:generation:${userId}`;
}

export function loadCursor(userId: string): number {
  try {
    if (localStorage.getItem(LAST_USER_KEY) !== userId) return 0;
    return Number(localStorage.getItem(cursorKey(userId)) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** Test seam kept for adopted review probes (seeds both the shared
 * boundary and its mirror). Production code never publishes progress this
 * way: catch-up commits the cursor inside the applying transaction, the
 * mirror is written by mirrorSyncProgress, and deliberate rewinds go
 * through resetSyncProgress (AA01). */
export function saveCursor(userId: string, cursor: number): void {
  try {
    localStorage.setItem(LAST_USER_KEY, userId);
    localStorage.setItem(cursorKey(userId), String(cursor));
  } catch {
    // Sync falls back to full snapshots; correctness unaffected.
  }
  void db._meta.put({ key: cursorMetaKey(userId), value: cursor });
}

/**
 * Mirror-only (AA01): copies the CURRENT committed boundary into
 * localStorage for the synchronous fallback readers. It never writes
 * `_meta` - by the time a pull's completion code runs, another tab's
 * transaction may already have advanced the shared boundary, and
 * re-publishing this pull's own response cursor would move it backwards.
 */
async function mirrorSyncProgress(userId: string): Promise<void> {
  try {
    const current = await getSharedCursor(userId);
    localStorage.setItem(LAST_USER_KEY, userId);
    localStorage.setItem(cursorKey(userId), String(current));
  } catch {
    // Mirror unavailable; _meta remains authoritative.
  }
}

/**
 * Deliberate progress rewind (restore adoption): unlike ordinary catch-up
 * publication this intentionally REPLACES the shared boundary, and is
 * awaited so the follow-up catch-up cannot read the old value.
 */
export async function resetSyncProgress(userId: string, cursor: number): Promise<void> {
  await db._meta.put({ key: cursorMetaKey(userId), value: cursor });
  try {
    localStorage.setItem(LAST_USER_KEY, userId);
    localStorage.setItem(cursorKey(userId), String(cursor));
  } catch {
    // Mirror only.
  }
}

/** Async, shared source of truth: `_meta` with a localStorage fallback. */
export async function loadGenerationShared(userId: string): Promise<number> {
  return getGeneration(userId);
}

/** Test seam kept for adopted review probes; production writes go through
 * the transition inside pullSnapshot or setGeneration. */
export function saveGeneration(userId: string, generation: number): void {
  try {
    localStorage.setItem(generationKey(userId), String(generation));
  } catch {
    // Mirror only.
  }
  void setGeneration(userId, generation);
}

/**
 * Ratchets the HLC past every clock riding in a remote row (`_f` field
 * clocks, OR-Set tag clocks), so this device's next edit outranks
 * everything it has seen - the causality half of clock-skew safety.
 */
export function observeRowClocks(row: unknown): void {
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

/**
 * Applies a server change list atomically, preserving queued local intent
 * for puts. Remote DELETIONS always apply (R04): tombstones win on the
 * server regardless, and skipping one here while the cursor advances past
 * it would leave the row resurrected locally forever once the pending put
 * conflicts. Pending state is read INSIDE the transaction so no local
 * write can slip between the decision and the application.
 * Returns whether any malformed row had to be skipped - the caller then
 * falls back to a full snapshot so the cursor never checkpoints past a
 * hole in the replica (R11).
 */
export interface DeltaBoundary {
  /** The delta's end cursor; committed WITH the rows it describes (Z01). */
  toCursor: number;
  generation?: number;
}

export async function applyRemoteChanges(
  changes: RemoteChange[],
  boundary?: DeltaBoundary,
): Promise<boolean> {
  const userId = getActiveUserId();
  // The whole body is validated BEFORE anything is applied (AB01). A delta
  // is atomic - rows and boundary commit together or not at all (Z01) - so
  // one malformed row means NEITHER commits: the cursor keeps pointing
  // before the hole, which makes the snapshot fallback durably required.
  // Even if that fallback fails and the client reloads, the next catch-up
  // re-requests from before the hole instead of treating it as processed.
  // Validation still precedes both application and shadow retention (W02):
  // a malformed row never becomes replica or authoritative-shadow state.
  for (const c of changes) {
    if (!SYNCED.has(c.table)) continue;
    if (c.op === "put" && c.data !== undefined && !validateRemoteRow(c.table, c.data)) {
      return true;
    }
  }
  await db.transaction(
    "rw",
    [...SYNCED_TABLES.map((n) => db.table(n)), db._outbox, db._shadow, db._meta],
    async (trans) => {
      markServerOrigin(trans);
      if (boundary) {
        // Cross-tab ordering (Z01), decided inside the same transaction
        // that would apply the rows: a delta whose end cursor is not
        // beyond the shared committed cursor is old news - another tab
        // already applied this state or newer. Applying it would move the
        // replica backwards; publishing its cursor would move the
        // boundary backwards. Both are rejected together, so replica and
        // boundary always agree.
        const current = await getSharedCursor(userId);
        if (boundary.toCursor <= current) return;
        if (
          boundary.generation !== undefined &&
          boundary.generation !== (await getGeneration(userId))
        ) {
          // Superseded by a generation adoption while in flight.
          return;
        }
      }
      const pendingRows = await pendingRowsFor(userId);
      const pending = new Set(
        pendingRows
          .filter((r) => r.change.key !== undefined)
          .map((r) => `${r.change.table}|${r.change.key}`),
      );
      for (const c of changes) {
        if (!SYNCED.has(c.table)) continue;
        const table = db.table(c.table);
        if (c.op === "put" && c.data !== undefined) {
          if (c.key !== undefined && pending.has(`${c.table}|${c.key}`)) {
            // Local intent wins the DISPLAY, but this row is authoritative
            // server state the cursor is about to pass - retain it as a
            // shadow so acknowledgement can reconcile against it instead
            // of finalizing behind it (V01). Its clocks are observed like
            // any applied row: the next local edit must outrank it.
            observeRowClocks(c.data);
            const version = ((c.data as { _v?: number })._v ?? 0);
            const shadowKey = `${userId}|${c.table}|${c.key}`;
            const existing = await db._shadow.get(shadowKey);
            if (!existing || existing.version < version) {
              await db._shadow.put({
                key: shadowKey,
                table: c.table,
                rowKey: c.key,
                userId,
                version,
                data: c.data,
              });
            }
            continue;
          }
          observeRowClocks(c.data);
          // Version-monotonic application: a fresher overlapping delta may
          // re-deliver rows another tab already applied - re-putting an
          // equal version is wasteful and an OLDER one would regress the
          // row (Z01). Bodies are seq-ordered, so a later delete in the
          // same body still lands after this put.
          const incomingV = (c.data as { _v?: number })._v;
          if (incomingV !== undefined && c.key !== undefined) {
            const existingRow = (await table.get(c.key)) as { _v?: number } | undefined;
            if (existingRow !== undefined && (existingRow._v ?? 0) >= incomingV) continue;
          }
          await table.put(c.data);
        } else if (c.op === "delete" && c.key !== undefined) {
          await table.delete(c.key);
          // A tombstone supersedes any retained shadow for the key.
          await db._shadow.delete(`${userId}|${c.table}|${c.key}`);
        } else if (c.op === "clear") {
          await table.clear();
          // Queued local puts for this table stay visible.
          for (const r of pendingRows) {
            if (r.change.table === c.table && r.change.op === "put" && r.change.data) {
              await table.put(r.change.data);
            }
          }
        }
      }
      if (boundary) {
        await db._meta.put({ key: cursorMetaKey(userId), value: boundary.toCursor });
      }
    },
  );
  return false;
}

/**
 * Full replace from a snapshot, then overlay still-queued local work so an
 * unlucky boot (push failed, snapshot pulled) never *visually* discards
 * committed edits - they remain both visible and queued (C03).
 *
 * A generation change is ONE transition inside this single transaction
 * (U01): replay of foreign-generation work, replica replacement, pending
 * overlay, and generation publication commit together. A local write
 * therefore lands either entirely before it (stamped old, and rebased
 * here) or entirely after (stamped new from `_meta`) - there is no
 * in-between window.
 *
 * T01, revised for autonomy: pre-restore queued work is NOT parked for the
 * user to triage. It is rebased onto the restored workspace inside this
 * transaction - fresh base versions read from the snapshot itself, so
 * nothing is blindly relabelled against unknown state - and replayed as
 * ordinary edits. The restored rows it overlays are archived first in the
 * local recovery trail, so the replay is undoable. Returns how many rows
 * were rebased for replay.
 */
export interface SnapshotApplication {
  applied: boolean;
  replayed: number;
}

export async function replaceLocalFromSnapshot(
  snapshot: Snapshot,
  expectedUserId: string = getActiveUserId(),
): Promise<SnapshotApplication> {
  const userId = getActiveUserId();
  const incomingGeneration = (snapshot as { generation?: number }).generation;
  let replayedCount = 0;
  let applied = true;
  await db.transaction(
    "rw",
    [
      ...SYNCED_TABLES.map((n) => db.table(n)),
      db._outbox,
      db._inflight,
      db._meta,
      db._shadow,
      db._recovery,
    ],
    async (trans) => {
      markServerOrigin(trans);
      // A response is applied only to the replica it was requested for:
      // an account switch between request and response drops it (V02).
      if (userId !== expectedUserId) {
        applied = false;
        return;
      }
      if (incomingGeneration !== undefined && userId) {
        const current = await getGeneration(userId);
        // Generations only ever increase (protocol contract): a response
        // from BEFORE a restore arriving after another tab adopted the
        // replacement must be rejected inside this same transaction -
        // applying it would roll back `_meta`, resurrect the old replica,
        // and quarantine perfectly valid new work (V02).
        if (incomingGeneration < current) {
          applied = false;
          return;
        }
        // Within one generation, the cursor orders snapshots: an older
        // response must not replace a newer replica (V02/Z01) - checked
        // against the SHARED committed boundary, not a per-tab mirror.
        if (incomingGeneration === current && snapshot.cursor < (await getSharedCursor(userId))) {
          applied = false;
          return;
        }
        if (incomingGeneration !== current) {
          // Foreign-generation rows stay queued: they are rebased below,
          // once the snapshot's authoritative versions are in hand.
          const inflight = await db._inflight.get(userId);
          if (inflight && inflight.generation !== incomingGeneration) {
            await db._inflight.delete(userId);
          }
        }
        await db._meta.put({ key: generationMetaKey(userId), value: incomingGeneration });
      }
      if (userId) {
        await db._meta.put({ key: cursorMetaKey(userId), value: snapshot.cursor });
      }
      // The snapshot IS authoritative current state: it supersedes every
      // retained shadow - but rows it carries that pending local work is
      // about to overlay must be RETAINED as fresh shadows, or a later
      // historical acknowledgement would finalize the replica behind state
      // this very snapshot delivered (W01). Snapshot and delta application
      // share one invariant: advancing the cursor never discards
      // authoritative information acknowledgement still needs.
      await db._shadow.where("key").startsWith(`${userId}|`).delete();
      // Read inside the transaction; quarantined rows are NOT overlaid -
      // they belong to a replaced workspace (R06).
      const pendingRows = await pendingRowsFor(userId);
      // Rows carried by the frozen in-flight request have been SENT at
      // least once: their outcome is ambiguous, unlike never-sent work.
      const inflight = await db._inflight.get(userId);
      const sentSeqs = new Set(inflight?.seqs ?? []);
      const snapshotRow = new Map<string, Record<string, unknown>>();
      for (const name of SYNCED_TABLES) {
        const rows = (snapshot.tables[name] ?? []).filter((r) => validateRemoteRow(name, r));
        rows.forEach(observeRowClocks);
        const keyPath = name === "settings" ? "key" : "id";
        for (const row of rows) {
          const id = (row as Record<string, unknown>)[keyPath];
          snapshotRow.set(`${name}|${String(id)}`, row as Record<string, unknown>);
        }
        await db.table(name).clear();
        if (rows.length > 0) await db.table(name).bulkPut(rows);
      }
      if (incomingGeneration !== undefined) {
        // Rebase pre-restore work onto the restored workspace: fresh base
        // versions come from the snapshot just applied, so the subsequent
        // push merges like any ordinary pending edit (absent rows replay
        // as creations). The restored rows about to be overlaid are
        // archived first - the replay never destroys the only copy of the
        // state it replaces. Gated per ROW, not on a `_meta` transition:
        // the 409 path adopts the server generation before the snapshot
        // lands, so by now `_meta` may already agree with the snapshot
        // while the rows are still stamped with the replaced generation.
        const foreign = pendingRows.filter((r) => (r.generation ?? 0) !== incomingGeneration);
        if (foreign.length > 0) {
          const replaced: Record<string, unknown>[] = [];
          for (const r of foreign) {
            const auth =
              r.change.key !== undefined
                ? snapshotRow.get(`${r.change.table}|${r.change.key}`)
                : undefined;
            if (auth) replaced.push(auth);
            const baseVersion = (auth as { _v?: number } | undefined)?._v ?? 0;
            r.generation = incomingGeneration;
            r.change =
              r.change.op === "put" && r.change.data
                ? {
                    ...r.change,
                    baseVersion,
                    data: { ...(r.change.data as Record<string, unknown>), _v: baseVersion },
                  }
                : { ...r.change, baseVersion };
            await db._outbox.update(r.seq!, { generation: r.generation, change: r.change });
            replayedCount++;
          }
          await db._recovery.add({
            userId,
            at: new Date().toISOString(),
            kind: "restore-replay",
            changes: foreign.map((r) => r.change),
            replaced,
          });
        }
      }
      for (const r of pendingRows) {
        if (!SYNCED.has(r.change.table)) continue;
        const table = db.table(r.change.table);
        if (r.change.op === "put" && r.change.data && r.change.key !== undefined) {
          const authoritative = snapshotRow.get(`${r.change.table}|${r.change.key}`);
          if (authoritative) {
            await db._shadow.put({
              key: `${userId}|${r.change.table}|${r.change.key}`,
              table: r.change.table,
              rowKey: r.change.key,
              userId,
              version: ((authoritative as { _v?: number })._v ?? 0),
              data: authoritative,
            });
          } else if ((r.change.baseVersion ?? 0) > 0) {
            // Absence of a previously ACKNOWLEDGED row is a confirmed
            // server-side deletion: tombstone-wins means nothing can bring
            // this id back within the generation (W01). Unbeatable.
            await db._shadow.put({
              key: `${userId}|${r.change.table}|${r.change.key}`,
              table: r.change.table,
              rowKey: r.change.key,
              userId,
              version: Number.MAX_SAFE_INTEGER,
              deleted: 1,
              confirmed: 1,
            });
            continue;
          } else if (sentSeqs.has(r.seq ?? -1)) {
            // A SENT creation absent from the snapshot (X01): "absent at
            // this snapshot's boundary" is an OBSERVATION, not a tombstone
            // (Y01) - the creation may commit on retry AFTER this cursor.
            // Version 0 lets any later authoritative row supersede it
            // through ordinary shadow retention; if nothing ever does, the
            // acknowledgement resolves toward absence (the self-healing
            // direction). Never-sent base-0 work overlays below untouched.
            await db._shadow.put({
              key: `${userId}|${r.change.table}|${r.change.key}`,
              table: r.change.table,
              rowKey: r.change.key,
              userId,
              version: 0,
              deleted: 1,
              boundary: snapshot.cursor,
            });
            continue;
          }
          await table.put(r.change.data);
        } else if (r.change.op === "delete" && r.change.key !== undefined) {
          await table.delete(r.change.key);
        }
      }
    },
  );
  return { applied, replayed: replayedCount };
}

interface SnapshotResponse extends Snapshot {
  generation?: number;
}

/** Fires after a snapshot rebased pre-restore work for replay: the caller
 * should flush so the replay reaches the server without waiting for the
 * next natural push. */
let onGenerationReplay: (() => void) | undefined;
export function setOnGenerationReplay(fn: () => void): void {
  onGenerationReplay = fn;
}

/** Fires when the event stream (re)connects: the caller should flush so an
 * outage heals the moment the server is back, not a retry period later. */
let onReconnect: (() => void) | undefined;
export function setOnReconnect(fn: () => void): void {
  onReconnect = fn;
}

async function pullSnapshot(): Promise<void> {
  // Captured BEFORE the request: the response applies only to this replica.
  const requestedFor = getActiveUserId();
  const res = await fetch("/api/sync/snapshot", { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`snapshot failed: ${res.status}`);
  const snapshot = (await res.json()) as SnapshotResponse;
  const outcome = await replaceLocalFromSnapshot(snapshot, requestedFor);
  if (!outcome.applied) {
    // Superseded response: publish NOTHING - neither cursor nor mirror (V02).
    return;
  }
  if (outcome.replayed > 0) onGenerationReplay?.();
  // Mirror only (AA01): the transactional publish already happened inside
  // replaceLocalFromSnapshot, and a delta queued behind that transaction
  // may have advanced the shared boundary since - writing THIS response's
  // cursor into `_meta` here would roll the boundary back and let an
  // intermediate stale snapshot slip past the monotonicity guard.
  await mirrorSyncProgress(requestedFor);
  if (snapshot.generation !== undefined) {
    // Mirror outside the transaction; the transactional publish already
    // happened inside replaceLocalFromSnapshot.
    try {
      localStorage.setItem(generationKey(requestedFor), String(snapshot.generation));
    } catch {
      // Mirror only.
    }
  }
}


interface DeltaResponse extends Delta {
  generation?: number;
}

/**
 * Brings the replica up to date: a cheap "changes since cursor" delta when
 * possible, the full snapshot otherwise. Cost is proportional to what
 * changed, not to workspace size.
 */
async function pullLatest(): Promise<void> {
  const userId = getActiveUserId();
  const since = userId ? await getSharedCursor(userId) : 0;
  if (!userId || since === 0) {
    await pullSnapshot();
    return;
  }
  const res = await fetch(`/api/sync/changes?since=${since}`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    await pullSnapshot();
    return;
  }
  const delta = (await res.json()) as DeltaResponse;
  // A generation bump means the workspace was replaced server-side
  // (restore): deltas cannot describe that - take the full snapshot. The
  // comparison is against the SHARED transactional value, so a tab whose
  // metadata is already current (another tab adopted) skips gracefully,
  // and one that is behind adopts here (U01).
  if (delta.generation !== undefined && delta.generation !== (await getGeneration(userId))) {
    await pullSnapshot();
    return;
  }
  if (delta.full || !delta.changes) {
    await pullSnapshot();
    return;
  }
  const skippedInvalid = await applyRemoteChanges(delta.changes, {
    toCursor: delta.cursor,
    generation: delta.generation,
  });
  if (skippedInvalid) {
    // Never checkpoint past rows that could not be stored (R11).
    await pullSnapshot();
    return;
  }
  // Mirror only: the transactional boundary was committed with the rows.
  await mirrorSyncProgress(userId);
}

/* --------------------------------------------- serialized catch-up (F05) */

let catchUpChain: Promise<void> = Promise.resolve();

/** All convergence funnels through one chain: applies never overlap. */
export function scheduleCatchUp(): Promise<void> {
  catchUpChain = catchUpChain
    .then(
      () => pullLatest(),
      () => pullLatest(),
    )
    .then(
      // "Synced" must also mean "pulled" (not just an empty queue): a
      // failed pull leaves the chip honest about being behind.
      () => reportSync({ lastSyncedAt: Date.now() }),
      () => reportSync({ state: "offline" }),
    );
  return catchUpChain;
}

/**
 * A snapshot re-pull, serialized through the same chain - used after CAS
 * conflicts (the dropped local write may hide remote state older than the
 * cursor, R04) and after a stale-generation quarantine (R06).
 */
export function forceSnapshot(): Promise<void> {
  catchUpChain = catchUpChain
    .then(
      () => pullSnapshot(),
      () => pullSnapshot(),
    )
    .then(
      () => reportSync({ lastSyncedAt: Date.now() }),
      () => reportSync({ state: "offline" }),
    );
  return catchUpChain;
}

/** First catch-up of a boot: errors must propagate to the boot sequence. */
export function initialCatchUp(): Promise<void> {
  catchUpChain = catchUpChain.then(
    () => pullLatest(),
    () => pullLatest(),
  );
  return catchUpChain;
}

let eventSource: EventSource | undefined;
let reconcileTimer: number | undefined;

/**
 * Live updates: the stream only *signals*; data always arrives through the
 * serialized cursor pull, so missed or dropped events are recovered by the
 * next signal, reconnect, visibility change, or the reconciliation timer.
 */
export function startEventStream(): void {
  if (eventSource) return;
  eventSource = new EventSource(`/api/sync/events?client=${CLIENT_ID}`);
  eventSource.onmessage = () => {
    void scheduleCatchUp();
  };
  // Every (re)connection catches up: this also closes the boot gap between
  // the initial pull and the first subscription.
  eventSource.onopen = () => {
    void syncServerClock();
    void scheduleCatchUp();
    onReconnect?.();
  };
  if (reconcileTimer === undefined) {
    reconcileTimer = window.setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) void scheduleCatchUp();
    }, RECONCILE_MS);
    window.addEventListener("visibilitychange", () => {
      if (!document.hidden) void scheduleCatchUp();
    });
  }
}

export function stopEventStream(): void {
  eventSource?.close();
  eventSource = undefined;
  if (reconcileTimer !== undefined) {
    window.clearInterval(reconcileTimer);
    reconcileTimer = undefined;
  }
}
