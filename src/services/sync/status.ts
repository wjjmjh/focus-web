import { create } from "zustand";

/**
 * User-visible sync state (U01): distinguishes "committed locally" from
 * "acknowledged by the server", and makes pending/conflicting work
 * inspectable instead of silently retried.
 */
export type SyncState =
  | "synced"
  | "pending" // committed locally, not yet acknowledged by the server
  | "offline"
  | "unauthenticated"
  | "disabled";

interface SyncStatus {
  state: SyncState;
  /** Queued changes not yet acknowledged by the server. */
  pendingCount: number;
  /** Stale writes the server rejected (the replica re-pulled and converged). */
  conflictCount: number;
  lastSyncedAt?: number;
  set: (patch: Partial<Omit<SyncStatus, "set">>) => void;
}

export const useSyncStatus = create<SyncStatus>((set) => ({
  state: "offline",
  pendingCount: 0,
  conflictCount: 0,
  lastSyncedAt: undefined,
  set: (patch) => set(patch),
}));

export function reportSync(patch: Partial<Omit<SyncStatus, "set">>): void {
  useSyncStatus.getState().set(patch);
}
