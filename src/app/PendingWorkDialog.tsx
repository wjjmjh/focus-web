import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../db/database";
import { flush, getCurrentUser, scheduleCatchUp } from "../services/sync";
import { Dialog } from "../shared/components/Dialog";
import { downloadBlob } from "../shared/utils/download";
import type { OutboxRow } from "../services/sync/types";
import { reportError } from "../store/uiStore";

/**
 * Inspect / retry / export / discard queued sync work (U01 follow-through):
 * "pending" rows are waiting for the server; "set aside" rows were refused
 * (workspace restored underneath them, or rejected payloads) and are kept
 * for explicit recovery instead of being silently dropped.
 */
export function PendingWorkDialog({ onClose }: { onClose: () => void }) {
  const userId = getCurrentUser()?.id ?? "";
  const rows = useLiveQuery(
    () => db._outbox.where("userId").equals(userId).sortBy("seq"),
    [userId],
    [] as OutboxRow[],
  );
  const pending = rows.filter((r) => !r.quarantined);
  const quarantined = rows.filter((r) => r.quarantined === 1);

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
      .catch((err) => reportError(err, "The set-aside changes could not be discarded."));
  };

  const describe = (r: OutboxRow) => {
    const c = r.change;
    const title =
      c.data && typeof c.data === "object"
        ? ((c.data as { title?: string; name?: string }).title ??
          (c.data as { name?: string }).name)
        : undefined;
    const gen = r.generation !== undefined ? ` · workspace v${r.generation}` : "";
    return `${c.op} ${c.table}${title ? ` · ${title}` : c.key ? ` · ${c.key.slice(0, 8)}` : ""}${gen}`;
  };

  return (
    <Dialog title="Sync queue" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Waiting for the server <span className="font-normal text-zinc-600">{pending.length}</span>
          </h3>
          {pending.length === 0 ? (
            <p className="mt-1 text-zinc-500">Everything has been acknowledged.</p>
          ) : (
            <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
              {pending.map((r) => (
                <li key={r.seq} className="truncate text-zinc-300">
                  {describe(r)}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              onClick={() => {
                void flush();
                void scheduleCatchUp();
              }}
              className="text-emerald-400 hover:underline"
            >
              Sync now
            </button>
            {pending.length > 0 && (
              <button
                type="button"
                onClick={() => exportRows(pending, "focus-pending-changes.json")}
                className="text-zinc-400 hover:underline"
              >
                Export JSON
              </button>
            )}
          </div>
        </section>

        {quarantined.length > 0 && (
          <section className="rounded-lg border border-amber-400/20 bg-amber-400/10 p-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-200">
              Set aside <span className="font-normal">{quarantined.length}</span>
            </h3>
            <p className="mt-1 text-amber-200/80">
              These changes were refused by the server — usually because the workspace was
              restored from a backup after they were made. They will not be sent. Export them
              if you need their contents, then discard.
            </p>
            <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto">
              {quarantined.map((r) => (
                <li key={r.seq} className="truncate text-amber-100/90">
                  {describe(r)}
                </li>
              ))}
            </ul>
            <div className="mt-2 flex gap-3">
              <button
                type="button"
                onClick={() => exportRows(quarantined, "focus-set-aside-changes.json")}
                className="font-medium text-amber-200 hover:underline"
              >
                Export JSON
              </button>
              <button
                type="button"
                onClick={discardQuarantined}
                className="text-red-300 hover:underline"
              >
                Discard
              </button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
