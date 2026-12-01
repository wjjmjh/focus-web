import { db } from "../../db/database";
import { setServerTime, startClockSync, syncServerClock } from "../clock";
import {
  flush,
  setOnConflicts,
  setOnQuarantine,
  setServerAvailable,
  setUnauthorizedHandler,
  withExclusiveFlushLock,
} from "./dispatch";
import {
  adoptLegacyGenerations,
  getGeneration,
  migrateLegacyOutbox,
  outboxMiddleware,
  pendingCountFor,
  setActiveUser,
  setGeneration,
  setOnEnqueued,
  syncDisabled,
  widenTransactionScope,
} from "./outbox";
import { setOnGenerationQuarantine } from "./remote";
import { useUiStore } from "../../store/uiStore";
import { forceSnapshot, initialCatchUp, startEventStream, stopEventStream } from "./remote";
import { reportSync } from "./status";
import { PROTOCOL_VERSION, type CurrentUser } from "./types";

export { pendingChanges, clearPendingChanges, quarantinedRowsFor, pendingRowsFor } from "./outbox";
export { withExclusiveFlushLock } from "./dispatch";
export { forceSnapshot } from "./remote";
export { useSyncStatus, type SyncState } from "./status";
export { flush } from "./dispatch";
export { scheduleCatchUp } from "./remote";
export type { CurrentUser } from "./types";

/**
 * Sync engine: IndexedDB is the fast local replica, PostgreSQL (behind the
 * API) is the durable, per-user system of record.
 *
 *  - A Dexie DBCore middleware records every committed local mutation into
 *    an outbox table *in the same transaction* - a crash can never separate
 *    a committed change from its sync operation (F03).
 *  - Rows carry a server version (`_v`); pushes are compare-and-set or
 *    field-merged, with idempotency keys and transaction-group batching, so
 *    concurrent edits are never silently overwritten and retries never
 *    re-apply (C02).
 *  - Remote data applies atomically, serialized, and never over queued
 *    local intent (F04).
 *  - The SSE stream is an invalidation signal into a serialized delta pull,
 *    with reconnect and periodic reconciliation catch-ups (F05).
 */

const LAST_USER_KEY = "focus:last-user";

let currentUser: CurrentUser | undefined;
export function getCurrentUser(): CurrentUser | undefined {
  return currentUser;
}

db.use(outboxMiddleware);
widenTransactionScope();

setOnEnqueued(() => void flush());
// A CAS conflict means our dropped write may be hiding server state older
// than the cursor - only a snapshot is guaranteed to converge (R04).
setOnConflicts(() => void forceSnapshot());
const announceQuarantine = (count: number, reason: "stale_generation" | "rejected") => {
  // Never silent: refused work is preserved and announced. The sync chip
  // opens the pending-work view for inspection/export/discard.
  useUiStore
    .getState()
    .showError(
      reason === "stale_generation"
        ? `${count} change(s) were made against a workspace that has since been restored. ` +
            "They were set aside - open the sync status to review them."
        : `${count} change(s) were rejected by the server and set aside. ` +
            "Open the sync status to review them.",
    );
};
setOnQuarantine((count, reason) => {
  announceQuarantine(count, reason);
  void forceSnapshot();
});
// The same surfacing when catch-up detects the generation change first (T01).
setOnGenerationQuarantine((count) => announceQuarantine(count, "stale_generation"));
setUnauthorizedHandler(() => {
  // The session ended. Queued work stays under this account (persistent
  // rows) and flushes after the owner signs in again.
  window.location.reload();
});

/**
 * Cross-tab account coordination: the replica marker is shared per origin,
 * so when another tab signs out or signs in as someone else, this tab's
 * user, replica, and queue no longer match the cookie. Reboot the tab -
 * boot re-authenticates and re-scopes everything.
 */
function watchAccountChanges(): void {
  window.addEventListener("storage", (e) => {
    if (e.key !== LAST_USER_KEY) return;
    if (e.newValue !== (currentUser?.id ?? null)) {
      window.location.reload();
    }
  });
}

export type SyncStatusResult = "ok" | "offline" | "unauthenticated" | "disabled";

/**
 * Runs before first render. The backend is required: "offline" blocks the
 * app, "unauthenticated" shows the sign-in screen. "disabled" is the
 * test-only escape hatch (e2e sets the no-sync flag).
 */
export async function initSync(): Promise<SyncStatusResult> {
  if (syncDisabled()) {
    reportSync({ state: "disabled" });
    return "disabled";
  }
  try {
    const sentAt = Date.now();
    const res = await fetch("/api/health", { signal: AbortSignal.timeout(4000) });
    const receivedAt = Date.now();
    if (!res.ok) return "offline";
    const health = (await res.json()) as { sync?: boolean; now?: number; protocol?: number };
    if (!health.sync) return "offline";
    // Both directions (compatibility): a newer server may have moved on,
    // and an OLDER server lacks the restore/idempotency semantics this
    // client depends on - syncing against it could corrupt the queue.
    if ((health.protocol ?? 0) !== PROTOCOL_VERSION) {
      console.error(
        `[focus-sync] protocol mismatch (server ${health.protocol ?? "none"}, client ${PROTOCOL_VERSION}); refusing to sync.`,
      );
      reportSync({ state: "offline" });
      return "offline";
    }
    if (typeof health.now === "number") setServerTime(health.now, sentAt, receivedAt);
  } catch {
    reportSync({ state: "offline" });
    return "offline";
  }

  try {
    const me = await fetch("/api/me", { signal: AbortSignal.timeout(8000) });
    if (me.status === 401) {
      reportSync({ state: "unauthenticated" });
      return "unauthenticated";
    }
    if (!me.ok) return "offline";
    currentUser = (await me.json()) as CurrentUser;
  } catch {
    reportSync({ state: "offline" });
    return "offline";
  }

  setActiveUser(currentUser.id);
  // Seed the shared transactional metadata from the legacy mirror once, so
  // pre-upgrade devices keep the generation they last synced (U01).
  const knownGeneration = await getGeneration(currentUser.id);
  await setGeneration(currentUser.id, knownGeneration);
  setServerAvailable(true);
  await migrateLegacyOutbox(currentUser.id);
  // Pre-fencing queue rows are adopted into the workspace this device last
  // synced - a restore that happened while it was offline then quarantines
  // them at the transition instead of letting them slip through (T01/T04).
  await adoptLegacyGenerations(currentUser.id, knownGeneration);
  watchAccountChanges();
  // Refine the coarse health-check offset with a proper sampling burst,
  // then keep re-measuring in the background to track drift.
  void syncServerClock();
  startClockSync();
  try {
    if (knownGeneration === 0) {
      // Never-synced device: the server refuses generation-less writes
      // (T04), so learn the generation FIRST; the queue is empty on a
      // genuinely fresh device anyway.
      await initialCatchUp();
      await flush();
    } else {
      // Changes queued while the server was down go up before pulling. If
      // the push fails, the pull still cannot lose them: snapshots overlay
      // queued work and deltas skip rows with pending local intent (C03).
      await flush();
      await initialCatchUp();
    }
    startEventStream();
    const pendingCount = await pendingCountFor(currentUser.id);
    reportSync({
      state: pendingCount > 0 ? "pending" : "synced",
      pendingCount,
      lastSyncedAt: Date.now(),
    });
    return "ok";
  } catch (err) {
    console.error("[focus-sync] initial sync failed:", err);
    reportSync({ state: "offline" });
    return "offline";
  }
}

/**
 * Sign-out cache wipe (S08), done safely: dispatch and the event stream are
 * stopped first, and the clears run in one server-origin-marked transaction
 * so no deletion operations are ever queued for the server. Clearing every
 * account's local rows (including quarantined work) is the deliberate
 * shared-machine semantic of "remove this device's cache".
 */
export async function wipeLocalCache(): Promise<void> {
  setServerAvailable(false);
  stopEventStream();
  await db.transaction(
    "rw",
    db.tables.map((t) => t),
    async (trans) => {
      const { markServerOrigin } = await import("./outbox");
      markServerOrigin(trans);
      for (const table of db.tables) {
        await table.clear();
      }
    },
  );
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("focus:")) localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable: the IndexedDB wipe above already happened.
  }
}

/** Restore coordination (R06): runs `fn` with dispatch fully excluded. */
export async function withSyncSuspended<T>(fn: () => Promise<T>): Promise<T> {
  return withExclusiveFlushLock(fn);
}
