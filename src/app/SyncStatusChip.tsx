import { useLiveQuery } from "dexie-react-hooks";
import { AlertTriangle, CloudOff, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { db } from "../db/database";
import { flush, scheduleCatchUp, useSyncStatus } from "../services/sync";
import { PendingWorkDialog } from "./PendingWorkDialog";

/**
 * Sync state, quiet by default (U01): a healthy sync engine is not news,
 * so when everything is confirmed by the server the sidebar shows nothing.
 * The chip appears only for conditions that deserve attention — work set
 * aside by a restore (immediately), or a queue/offline condition that
 * PERSISTS past a short grace period. An ordinary edit is acknowledged
 * faster than the grace, so normal typing never flashes status UI; the
 * chip appearing at all means something is actually stuck.
 *
 * The wrapper always carries data-sync-state/data-sync-pending so tests
 * and diagnostics read the true state without any visible chrome.
 */
const GRACE_MS = 2500;

export function SyncStatusChip() {
  const state = useSyncStatus((s) => s.state);
  const [inspecting, setInspecting] = useState(false);
  const rows = useLiveQuery(() => db._outbox.toArray(), [], []);
  const pending = rows.filter((r) => !r.quarantined).length;
  const quarantined = rows.filter((r) => r.quarantined === 1).length;

  const raw =
    quarantined > 0
      ? "quarantined"
      : state === "offline"
        ? "offline"
        : pending > 0
          ? "pending"
          : "synced";

  // A continuous not-yet-synced condition becomes visible once; reaching
  // "synced" hides the chip instantly.
  const busy = raw === "offline" || raw === "pending";
  const [showBusy, setShowBusy] = useState(false);
  useEffect(() => {
    if (!busy) {
      setShowBusy(false);
      return;
    }
    const t = window.setTimeout(() => setShowBusy(true), GRACE_MS);
    return () => window.clearTimeout(t);
  }, [busy]);

  if (state === "disabled") return null;

  const open = () => {
    setInspecting(true);
    void flush();
    void scheduleCatchUp();
  };

  let content: ReactNode = null;
  if (raw === "quarantined") {
    content = (
      <button
        type="button"
        onClick={() => setInspecting(true)}
        title="Some changes were set aside (e.g. the workspace was restored underneath them). Click to review, export, or discard them."
        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-amber-300 hover:bg-white/5"
      >
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
        {quarantined} set aside
      </button>
    );
  } else if (showBusy && raw === "offline") {
    content = (
      <button
        type="button"
        onClick={open}
        title="The server is unreachable. Changes are saved on this device and will sync when it returns. Click to inspect and retry."
        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-amber-300/90 hover:bg-white/5"
      >
        <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
        Offline · {pending} queued
      </button>
    );
  } else if (showBusy && raw === "pending") {
    content = (
      <button
        type="button"
        onClick={open}
        title="Committed on this device, not yet confirmed by the server. Click to inspect and push now."
        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-zinc-400 hover:bg-white/5"
      >
        <RefreshCw className="h-4 w-4 shrink-0" aria-hidden />
        Syncing · {pending} pending
      </button>
    );
  }

  return (
    <div data-sync-state={raw} data-sync-pending={pending}>
      {content}
      {inspecting && <PendingWorkDialog onClose={() => setInspecting(false)} />}
    </div>
  );
}
