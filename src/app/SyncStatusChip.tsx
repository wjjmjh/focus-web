import { useLiveQuery } from "dexie-react-hooks";
import { AlertTriangle, Check, CloudOff, RefreshCw } from "lucide-react";
import { useState } from "react";
import { db } from "../db/database";
import { flush, scheduleCatchUp, useSyncStatus } from "../services/sync";
import { PendingWorkDialog } from "./PendingWorkDialog";

/**
 * Persistent sync state (U01): distinguishes "saved on this device" from
 * "acknowledged by the server", shows how much is still queued, and offers
 * a manual push instead of only silent retries.
 */
export function SyncStatusChip() {
  const state = useSyncStatus((s) => s.state);
  const conflictCount = useSyncStatus((s) => s.conflictCount);
  const [inspecting, setInspecting] = useState(false);
  const rows = useLiveQuery(() => db._outbox.toArray(), [], []);
  const pending = rows.filter((r) => !r.quarantined).length;
  const quarantined = rows.filter((r) => r.quarantined === 1).length;

  if (state === "disabled") return null;

  const open = () => {
    setInspecting(true);
    void flush();
    void scheduleCatchUp();
  };
  const dialog = inspecting && <PendingWorkDialog onClose={() => setInspecting(false)} />;

  if (quarantined > 0) {
    return (
      <>
        <button
          type="button"
          onClick={() => setInspecting(true)}
          title="Some changes were set aside (e.g. the workspace was restored underneath them). Click to review, export, or discard them."
          className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-amber-300 hover:bg-white/5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          {quarantined} set aside
        </button>
        {dialog}
      </>
    );
  }
  if (state === "offline") {
    return (
      <>
        <button
          type="button"
          onClick={open}
          title="The server is unreachable. Changes are saved on this device and will sync when it returns. Click to inspect and retry."
          className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-amber-300/90 hover:bg-white/5"
        >
          <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
          Offline · {pending} queued
        </button>
        {dialog}
      </>
    );
  }
  if (pending > 0) {
    return (
      <>
        <button
          type="button"
          onClick={open}
          title="Committed on this device, not yet confirmed by the server. Click to inspect and push now."
          className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-zinc-400 hover:bg-white/5"
        >
          <RefreshCw className="h-4 w-4 shrink-0" aria-hidden />
          Syncing · {pending} pending
        </button>
        {dialog}
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setInspecting(true)}
        title={
          conflictCount > 0
            ? `Everything is synced. ${conflictCount} stale edit(s) were superseded by another device and re-pulled.`
            : "Everything is synced to your server. Click to inspect the queue."
        }
        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm text-zinc-600 hover:bg-white/5"
      >
        {conflictCount > 0 ? (
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400/70" aria-hidden />
        ) : (
          <Check className="h-4 w-4 shrink-0 text-emerald-500/70" aria-hidden />
        )}
        Synced
      </button>
      {dialog}
    </>
  );
}
