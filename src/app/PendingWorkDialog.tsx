import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { db } from "../db/database";
import { flush, getCurrentUser, scheduleCatchUp, useSyncStatus } from "../services/sync";
import { Dialog } from "../shared/components/Dialog";
import { downloadBlob } from "../shared/utils/download";
import type { OutboxRow } from "../services/sync/types";
import { reportError } from "../store/uiStore";

/**
 * Inspect / download / remove queued sync work (U01 follow-through), in
 * user language: rows read as "Edited task X", never as engine ops. The
 * technical form of each row stays available as a hover tooltip. Rows the
 * server refused are kept for explicit recovery instead of being silently
 * dropped - and are never retried, so their only actions are download and
 * remove.
 */

const TABLE_NOUN: Record<string, string> = {
  tasks: "task",
  projects: "project",
  tags: "tag",
  focusSessions: "focus session",
  taskActivities: "task activity",
  attachments: "attachment",
  settings: "settings",
};

function describe(r: OutboxRow): string {
  const c = r.change;
  const noun = TABLE_NOUN[c.table] ?? c.table;
  if (c.op === "clear") return `Cleared all local ${c.table}`;
  const named =
    c.data && typeof c.data === "object"
      ? ((c.data as { title?: string; name?: string }).title ??
        (c.data as { name?: string }).name)
      : undefined;
  const what = named ? `${noun} "${named}"` : noun === "settings" ? "settings" : `a ${noun}`;
  if (c.op === "delete") return `Deleted ${what}`;
  return (c.baseVersion ?? 0) > 0 ? `Edited ${what}` : `Created ${what}`;
}

/** The engine's view of the same row, for the hover tooltip. */
function technical(r: OutboxRow): string {
  const c = r.change;
  return `${c.op} ${c.table} · ${c.key} · workspace v${r.generation ?? "?"}`;
}

function lastSyncedLabel(at: number | undefined): string {
  if (at === undefined) return "Not synced yet in this session.";
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return "Last synced just now.";
  if (s < 60) return `Last synced ${s} seconds ago.`;
  const m = Math.round(s / 60);
  if (m < 60) return `Last synced ${m} minute${m === 1 ? "" : "s"} ago.`;
  const h = Math.round(m / 60);
  return `Last synced ${h} hour${h === 1 ? "" : "s"} ago.`;
}

export function PendingWorkDialog({ onClose }: { onClose: () => void }) {
  const userId = getCurrentUser()?.id ?? "";
  const lastSyncedAt = useSyncStatus((s) => s.lastSyncedAt);
  const rows = useLiveQuery(
    () => db._outbox.where("userId").equals(userId).sortBy("seq"),
    [userId],
    [] as OutboxRow[],
  );
  const pending = rows.filter((r) => !r.quarantined);
  const quarantined = rows.filter((r) => r.quarantined === 1);

  // "Sync now" must always answer the click: busy while the round-trip
  // runs, then a verdict that lingers long enough to be read.
  const [syncNowState, setSyncNowState] = useState<"idle" | "busy" | "ok" | "stuck">("idle");
  const syncNow = async () => {
    setSyncNowState("busy");
    let outcome: "ok" | "stuck" = "stuck";
    try {
      const flushed = await flush();
      await scheduleCatchUp();
      outcome = flushed === "clean" ? "ok" : "stuck";
    } catch {
      outcome = "stuck";
    }
    setSyncNowState(outcome);
    window.setTimeout(() => setSyncNowState("idle"), 2500);
  };
  const syncNowLabel =
    syncNowState === "busy"
      ? "Syncing…"
      : syncNowState === "ok"
        ? "✓ Up to date"
        : syncNowState === "stuck"
          ? "Still waiting - will keep retrying"
          : "Sync now";

  const exportRows = (list: OutboxRow[], name: string) => {
    downloadBlob(
      new Blob([JSON.stringify(list.map((r) => r.change), null, 2)], {
        type: "application/json",
      }),
      name,
    );
  };

  const discardQuarantined = () => {
    void db._outbox
      .where("userId")
      .equals(userId)
      .filter((r) => r.quarantined === 1)
      .delete()
      .catch((err) => reportError(err, "The refused changes could not be removed."));
  };

  return (
    <Dialog title="Sync status" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Waiting to sync{" "}
            <span className="font-normal text-zinc-600">{pending.length}</span>
          </h3>
          {pending.length === 0 ? (
            <p className="mt-1 text-zinc-500">
              Everything is saved to the server. {lastSyncedLabel(lastSyncedAt)}
            </p>
          ) : (
            <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
              {pending.map((r) => (
                <li key={r.seq} title={technical(r)} className="truncate text-zinc-300">
                  {describe(r)}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              onClick={() => void syncNow()}
              disabled={syncNowState === "busy"}
              className="text-emerald-400 hover:underline disabled:opacity-60 disabled:hover:no-underline"
            >
              {syncNowLabel}
            </button>
            {pending.length > 0 && (
              <button
                type="button"
                onClick={() => exportRows(pending, "focus-pending-changes.json")}
                className="text-zinc-400 hover:underline"
              >
                Download copy
              </button>
            )}
          </div>
        </section>

        {quarantined.length > 0 && (
          <section className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-200">
              Couldn't be synced <span className="font-normal">{quarantined.length}</span>
            </h3>
            <p className="mt-1 text-amber-200/80">
              The server refused these changes, so they won't be retried - this usually
              means the workspace was restored from a backup after they were made. They
              are kept safely on this device: download a copy if you need their contents,
              then remove them.
            </p>
            <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto">
              {quarantined.map((r) => (
                <li key={r.seq} title={technical(r)} className="truncate text-amber-100/90">
                  {describe(r)}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex gap-3">
              <button
                type="button"
                onClick={() => exportRows(quarantined, "focus-refused-changes.json")}
                className="font-medium text-amber-200 hover:underline"
              >
                Download copy
              </button>
              <button
                type="button"
                onClick={discardQuarantined}
                className="text-red-300 hover:underline"
              >
                Remove
              </button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
