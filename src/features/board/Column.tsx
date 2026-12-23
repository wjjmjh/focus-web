import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import type { TaskStatus } from "../../shared/types";
import { archiveTasks, restoreTask } from "../../services/taskService";
import { COLUMN_TITLES } from "./columns";
import { reportError as reportErr, useUiStore } from "../../store/uiStore";

async function archiveTasksWithUndo(ids: string[]): Promise<void> {
  await archiveTasks(ids);
  useUiStore.getState().showNotice({
    message: ids.length === 1 ? "Task archived" : `${ids.length} tasks archived`,
    actionLabel: "Undo",
    onAction: () => {
      for (const id of ids) {
        void restoreTask(id).catch((err) =>
          reportErr(err, "A task could not be restored."),
        );
      }
    },
  });
}
import { ConfirmDialog } from "../../shared/components/Dialog";
import { reportError } from "../../store/uiStore";
import { NewTaskDialog } from "./NewTaskDialog";
import { GhostCard, type GhostData } from "./GhostCard";
import { PixelGhost } from "./PixelGhost";
import { TaskCard, type TaskCardData } from "./TaskCard";


interface ColumnProps {
  status: TaskStatus;
  projectId: string;
  cards: TaskCardData[];
  /** Upcoming-occurrence previews, rendered after the real cards. */
  ghosts?: GhostData[];
  /** Opens the series settings for a ghost's template. */
  onOpenSeries?: (templateId: string) => void;
  /** When set, the header shows the ghost-visibility toggle (Backlog only). */
  ghostToggle?: { shown: boolean; onToggle: () => void };
  /** Set by the board when the keyboard shortcut requests a new task here. */
  autoAdd?: boolean;
  onAutoAddHandled?: () => void;
}

export function Column({
  status,
  projectId,
  cards,
  ghosts,
  onOpenSeries,
  ghostToggle,
  autoAdd,
  onAutoAddHandled,
}: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id: status, data: { type: "column", status } });
  return (
    <section
      ref={setNodeRef}
      id={`board-col-${status}`}
      aria-label={`${COLUMN_TITLES[status]} column`}
      className={`flex min-h-0 w-64 min-w-56 flex-1 snap-start flex-col rounded-xl border p-2 ${
        status === "focus"
          ? "border-emerald-500/25 bg-emerald-500/[0.04]"
          : "border-edge bg-well"
      } ${isOver ? "ring-2 ring-emerald-400/50" : ""}`}
    >
      <div className="flex items-center justify-between px-2 py-1">
        <h2
          className={`text-xs font-semibold uppercase tracking-wide ${
            status === "focus" ? "text-emerald-400" : "text-zinc-500"
          }`}
        >
          {COLUMN_TITLES[status]}
        </h2>
        <span className="flex items-center gap-2 text-xs text-zinc-400">
          {ghostToggle && (
            <button
              type="button"
              onClick={ghostToggle.onToggle}
              aria-pressed={ghostToggle.shown}
              aria-label={
                ghostToggle.shown ? "Hide upcoming repeat previews" : "Show upcoming repeat previews"
              }
              title={
                ghostToggle.shown
                  ? "Upcoming repeats are shown - click to hide the ghosts"
                  : "Upcoming repeats are hidden - click to show the ghosts"
              }
              className={`rounded-md p-0.5 transition-colors ${
                ghostToggle.shown
                  ? "text-zinc-300 hover:text-zinc-100"
                  : "text-zinc-600 opacity-60 hover:text-zinc-400 hover:opacity-100"
              }`}
            >
              <PixelGhost className="h-4 w-4" />
            </button>
          )}
          {cards.length > 0 && <ArchiveAllButton status={status} cards={cards} />}
          {cards.length}
        </span>
      </div>
      <SortableContext items={cards.map((c) => c.task.id)} strategy={verticalListSortingStrategy}>
        <div className="flex min-h-8 flex-1 flex-col gap-2 overflow-y-auto p-1">
          {cards.map((card) => (
            <TaskCard key={card.task.id} data={card} />
          ))}
          {(ghosts ?? []).map((g) => (
            <GhostCard
              key={g.template.id}
              ghost={g}
              onOpen={() => onOpenSeries?.(g.template.id)}
            />
          ))}
        </div>
      </SortableContext>
      <AddTaskInline
        projectId={projectId}
        status={status}
        autoOpen={autoAdd}
        onAutoOpenHandled={onAutoAddHandled}
      />
    </section>
  );
}

function ArchiveAllButton({ status, cards }: { status: TaskStatus; cards: TaskCardData[] }) {
  const [confirming, setConfirming] = useState(false);
  const count = cards.length;
  return (
    <>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="font-medium text-zinc-500 hover:text-zinc-200"
      >
        Archive all
      </button>
      {confirming && (
        <ConfirmDialog
          title={`Archive all ${COLUMN_TITLES[status]} tasks?`}
          body={`${count} ${count === 1 ? "task" : "tasks"} will be archived. They stay searchable in the Archive with their focus history and attachments, and restoring puts them back in ${COLUMN_TITLES[status]}.`}
          confirmLabel="Archive"
          onConfirm={() => {
            setConfirming(false);
            void archiveTasksWithUndo(cards.map((c) => c.task.id)).catch((err) =>
              reportError(err, "The tasks could not be archived."),
            );
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}

function AddTaskInline({
  projectId,
  status,
  autoOpen,
  onAutoOpenHandled,
}: {
  projectId: string;
  status: TaskStatus;
  autoOpen?: boolean;
  onAutoOpenHandled?: () => void;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (autoOpen) {
      setOpen(true);
      onAutoOpenHandled?.();
    }
  }, [autoOpen, onAutoOpenHandled]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-1 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
      >
        <Plus className="h-4 w-4" aria-hidden />
        Add task
      </button>
      {open && (
        <NewTaskDialog projectId={projectId} status={status} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
