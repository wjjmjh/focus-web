import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { db } from "../../db/database";
import { deleteSession, editSession, sumSessions } from "../../services/focusService";
import { Dialog } from "../../shared/components/Dialog";
import { DateTimePicker } from "../../shared/components/DueDatePicker";
import type { FocusSession } from "../../shared/types";
import { useNow } from "../../shared/hooks/useNow";
import { formatDay, formatDuration, formatTimeOfDay } from "../../shared/utils/time";
import { reportError } from "../../store/uiStore";

export function FocusHistory({ taskId }: { taskId: string }) {
  const sessions = useLiveQuery(
    () =>
      db.focusSessions
        .where("taskId")
        .equals(taskId)
        .toArray()
        .then((list) => list.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))),
    [taskId],
  );
  const hasOpen = (sessions ?? []).some((s) => s.endedAt === undefined);
  const now = useNow(hasOpen ? 1000 : 60_000);
  const [editing, setEditing] = useState<FocusSession>();

  if (!sessions || sessions.length === 0) {
    return <p className="text-sm text-zinc-400">No focus time recorded yet.</p>;
  }

  return (
    <div className="space-y-1">
      {sessions.map((s) => (
        <div key={s.id} className="group flex items-center gap-2 text-sm">
          <span className="w-24 shrink-0 text-zinc-500">{formatDay(s.startedAt)}</span>
          <span className="text-zinc-300">
            {formatTimeOfDay(s.startedAt)}
            {" → "}
            {s.endedAt !== undefined ? formatTimeOfDay(s.endedAt) : "now"}
          </span>
          <span className="ml-auto font-medium tabular-nums text-zinc-200">
            {s.endedAt !== undefined
              ? formatDuration(s.durationMs ?? 0)
              : formatDuration(now.getTime() - Date.parse(s.startedAt))}
          </span>
          {s.endedAt !== undefined && (
            <button
              type="button"
              onClick={() => setEditing(s)}
              className="invisible text-xs text-zinc-400 hover:text-zinc-300 group-hover:visible group-focus-within:visible pointer-coarse:visible"
              aria-label="Edit session"
            >
              Edit
            </button>
          )}
        </div>
      ))}
      <div className="flex justify-between border-t border-edge-soft pt-2 text-sm font-semibold text-zinc-200">
        <span>Total</span>
        <span className="tabular-nums">{formatDuration(sumSessions(sessions, now))}</span>
      </div>
      {editing && <EditSessionDialog session={editing} onClose={() => setEditing(undefined)} />}
    </div>
  );
}

/** ISO UTC → local "yyyy-MM-ddTHH:mm:ss" for the picker. */
function toLocalValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function EditSessionDialog({ session, onClose }: { session: FocusSession; onClose: () => void }) {
  const [start, setStart] = useState(toLocalValue(session.startedAt));
  const [end, setEnd] = useState(session.endedAt ? toLocalValue(session.endedAt) : "");

  const save = async () => {
    try {
      await editSession(session.id, {
        startedAt: new Date(start).toISOString(),
        endedAt: new Date(end).toISOString(),
      });
      onClose();
    } catch (err) {
      reportError(err, "The session could not be updated.");
    }
  };

  return (
    <Dialog title="Edit session" onClose={onClose}>
      <div className="space-y-3">
        <div className="text-sm">
          <span className="mb-1 block font-medium text-zinc-400">Start</span>
          <DateTimePicker
            value={start}
            onChange={(v) => v && setStart(v)}
            ariaLabel="Session start"
          />
        </div>
        <div className="text-sm">
          <span className="mb-1 block font-medium text-zinc-400">End</span>
          <DateTimePicker
            value={end || undefined}
            onChange={(v) => v && setEnd(v)}
            ariaLabel="Session end"
          />
        </div>
        <div className="flex justify-between pt-1">
          <button
            type="button"
            onClick={() => {
              void deleteSession(session.id).catch((err) =>
                reportError(err, "The session could not be deleted."),
              );
              onClose();
            }}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-red-400 hover:bg-red-500/10"
          >
            Delete session
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void save()}
              className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
