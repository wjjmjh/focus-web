import { Repeat } from "lucide-react";
import type { Task } from "../../shared/types";
import { recurrenceLabel } from "../../services/recurrence";
import { isSeriesPaused } from "../../services/seriesModel";
import { useNow } from "../../shared/hooks/useNow";
import { dueState } from "../../shared/utils/time";

export interface GhostData {
  template: Task;
  dueDate: string;
}

/**
 * The next occurrence of a series, previewed before it exists. A computed
 * projection of the hidden template - never a real row, so there is nothing
 * to drag, complete, or accidentally edit ahead of time - it keeps upcoming
 * repeats visible instead of letting them pop into existence already due.
 * Clicking it opens the series settings (schedule, next date, deletion);
 * the template itself is never editable as a task.
 */
export function GhostCard({ ghost, onOpen }: { ghost: GhostData; onOpen: () => void }) {
  const now = useNow(60_000);
  const due = dueState(ghost.dueDate, now);
  const label = recurrenceLabel(ghost.template.recurrence!);
  const paused = isSeriesPaused(ghost.template, now);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Upcoming: ${ghost.template.title}, ${due.label}. Opens the series settings.`}
      title={`${label} - this is the next one, due ${due.label.toLowerCase()}. Click to manage the series.`}
      className="w-full rounded-lg border border-dashed border-edge bg-transparent p-3 text-left opacity-70 transition-opacity hover:opacity-100"
    >
      <p className="text-sm font-medium text-zinc-400">{ghost.template.title}</p>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-500">
        <Repeat className="h-3 w-3" aria-hidden />
        <span>{due.label}</span>
        {paused && (
          <span className="rounded bg-amber-400/10 px-1 text-[10px] font-medium text-amber-300">
            paused
          </span>
        )}
      </div>
    </button>
  );
}
