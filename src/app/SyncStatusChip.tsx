import { useLiveQuery } from "dexie-react-hooks";
import { AlertTriangle, Check, CloudOff, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { db } from "../db/database";
import { flush, scheduleCatchUp, useSyncStatus } from "../services/sync";
import { PendingWorkDialog } from "./PendingWorkDialog";

/**
 * Always-on sync indicator (U01, revised after field confusion): one quiet
 * line in a fixed spot, so its states are familiar BEFORE anything goes
 * wrong - "Saved" is the resting face, and trouble is a change in a known
 * place rather than a brand-new object appearing mid-incident. All states
 * speak user language; engine vocabulary (outbox, quarantine, generation)
 * stays in code and tooltips never lead with it.
 *
 * The wrapper always carries data-sync-state/data-sync-pending so tests
 * and diagnostics read the true state regardless of what is rendered.
 */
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

  if (state === "disabled") return null;

  const open = () => {
    setInspecting(true);
    void flush();
    void scheduleCatchUp();
  };

  const line = (icon: ReactNode, label: string, tone: string, tip: string) => (
    <button
      type="button"
      onClick={open}
      title={tip}
      className={`flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm ${tone} hover:bg-white/5`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );

  let content: ReactNode = null;
  if (state !== "unauthenticated") {
    if (raw === "quarantined") {
      content = line(
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />,
        `${quarantined} need${quarantined === 1 ? "s" : ""} attention`,
        "text-amber-300",
        "The server refused these changes; they are kept safely on this device. Click to review, download, or remove them.",
      );
    } else if (raw === "offline") {
      content = line(
        <CloudOff className="h-4 w-4 shrink-0 text-amber-300/90" aria-hidden />,
        "Offline - saved on this device",
        "text-zinc-400",
        "The server is unreachable. Your edits are saved here and sync automatically when it returns. Click for details.",
      );
    } else if (raw === "pending") {
      content = line(
        <RefreshCw className="h-4 w-4 shrink-0 animate-spin [animation-duration:2s]" aria-hidden />,
        "Saving…",
        "text-zinc-400",
        "Writing your latest edits to the server. Click for details.",
      );
    } else {
      content = line(
        <Check className="h-4 w-4 shrink-0 text-emerald-500/70" aria-hidden />,
        "Saved",
        "text-zinc-500",
        "All changes are saved to the server. Click for details.",
      );
    }
  }

  return (
    <div data-sync-state={raw} data-sync-pending={pending}>
      {content}
      {inspecting && <PendingWorkDialog onClose={() => setInspecting(false)} />}
    </div>
  );
}
