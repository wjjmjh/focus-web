import { Repeat } from "lucide-react";
import type { Task } from "../../shared/types";
import { recurrenceLabel } from "../../services/recurrence";
import { useNow } from "../../shared/hooks/useNow";
import { dueState } from "../../shared/utils/time";
import { useUiStore } from "../../store/uiStore";

export interface GhostData {
  template: Task;
  dueDate: string;
}

/**
 * The next occurrence of a series, previewed before it exists. A computed
 * projection of the hidden template - never a real row, so there is nothing
 * to drag, complete, or accidentally edit ahead of time - it keeps upcoming
 * repeats visible instead of letting them pop into existence already due.
 * Clicking it opens the series editor.
 */
export function GhostCard({ ghost }: { ghost: GhostData }) {
  const openTask = useUiStore((s) => s.openTask);
  const now = useNow(60_000);
  const due = dueState(ghost.dueDate, now);
  const label = recurrenceLabel(ghost.template.recurrence!);
  return (
    <button
      type="button"
      onClick={() => openTask(ghost.template.id)}
      aria-label={`Upcoming: ${ghost.template.title}, ${due.label}. Opens the series.`}
      title={`${label} - this is the next one, due ${due.label.toLowerCase()}. Click to edit the series.`}
      className="w-full rounded-lg border border-dashed border-edge bg-transparent p-3 text-left opacity-70 transition-opacity hover:opacity-100"
    >
      <p className="text-sm font-medium text-zinc-400">{ghost.template.title}</p>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-zinc-500">
        <Repeat className="h-3 w-3" aria-hidden />
        <span>{due.label}</span>
      </div>
    </button>
  );
}
