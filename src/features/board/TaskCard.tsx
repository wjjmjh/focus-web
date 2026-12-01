import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Archive, GripVertical, Pause, Paperclip, Play, Repeat, RotateCcw, Timer, Trash2 } from "lucide-react";
import { useState } from "react";
import type { FocusSession, Tag, Task } from "../../shared/types";
import { PriorityBadge } from "../../shared/components/PriorityBadge";
import { DIFFICULTY_META } from "../../shared/difficulty";
import { DinoSprite } from "../../shared/components/DinoSprite";
import { ConfirmDialog } from "../../shared/components/Dialog";
import { TagChip } from "../../shared/components/TagChip";
import { useNow } from "../../shared/hooks/useNow";
import {
  pauseFocus,
  resetFocusTime,
  resumeFocus,
  sumSessions,
} from "../../services/focusService";
import { archiveTask, deleteTask, restoreTask } from "../../services/taskService";
import { dueState, formatDuration } from "../../shared/utils/time";
import { recurrenceLabel } from "../../services/recurrence";
import { lastDragEndedAt, reportError, useUiStore } from "../../store/uiStore";

export interface TaskCardData {
  task: Task;
  tags: Tag[];
  sessions: FocusSession[];
  attachmentCount: number;
}

export function TaskCard({ data }: { data: TaskCardData }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: data.task.id,
    data: { type: "task", status: data.task.status },
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      // The card being dragged is represented by the DragOverlay alone; its
      // in-column slot stays as an empty gap (invisible keeps the layout box
      // so dnd-kit can still measure it).
      className={isDragging ? "invisible" : undefined}
      // Pointer drags start anywhere on the card (unchanged feel); the
      // keyboard drag lives on the explicit handle below so Enter on the
      // card can open it instead of grabbing it (U04).
      {...listeners}
    >
      <TaskCardContent
        data={data}
        dragHandle={
          <span
            {...attributes}
            {...listeners}
            role="button"
            aria-label={`Move ${data.task.title} (space to lift, arrows to move)`}
            title="Move (keyboard: space, then arrows)"
            className="hidden cursor-grab rounded p-0.5 text-zinc-500 hover:text-zinc-300 focus-visible:text-zinc-200 group-hover:inline-flex group-focus-within:inline-flex"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden />
          </span>
        }
      />
    </div>
  );
}

/** Stops a click/press on a card control from opening the panel or starting a drag. */
const isolate = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
  onClick: (e: React.MouseEvent) => e.stopPropagation(),
};

export function TaskCardContent({
  data,
  dragHandle,
}: {
  data: TaskCardData;
  dragHandle?: React.ReactNode;
}) {
  const { task, tags, sessions, attachmentCount } = data;
  const openTask = useUiStore((s) => s.openTask);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  // Re-evaluated every minute so "due today" flips at midnight without
  // needing another data change to re-render the card (C10).
  const dueNow = useNow(60_000);
  // A completed task is never "overdue" - its date chip disappears with
  // completion. Without this, every finished recurring occurrence (which
  // always carries its slot date) turned the Done column red the next day.
  const due =
    task.dueDate && task.status !== "done" ? dueState(task.dueDate, dueNow) : undefined;
  const hasOpenSession = sessions.some((s) => s.endedAt === undefined);
  const focusMs = sumSessions(sessions);
  const paused = task.status === "focus" && task.focusPaused === true;

  return (
    <div
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        // Keyboard users open the card directly; the drag handle owns the
        // keyboard drag interaction (U04).
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          openTask(task.id);
        }
      }}
      onClick={() => {
        // A drag's trailing click event must not open the panel.
        if (Date.now() - lastDragEndedAt < 250) return;
        openTask(task.id);
      }}
      className={`group relative w-full cursor-grab rounded-lg border bg-card p-3 text-left shadow-sm transition-shadow hover:shadow ${
        task.status === "focus" ? "border-emerald-500/40 ring-1 ring-emerald-500/15" : "border-edge"
      }`}
    >
      <div
        className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 rounded-lg bg-card/95 px-0.5 py-0.5 ring-1 ring-edge group-hover:flex group-focus-within:flex pointer-coarse:flex"
        {...isolate}
      >
        {task.status === "focus" &&
          (paused ? (
            <CardIconButton
              label={`Resume focus on ${task.title}`}
              onAct={() =>
                void resumeFocus(task.id).catch((err) =>
                  reportError(err, "The focus timer could not be resumed."),
                )
              }
            >
              <Play className="h-3.5 w-3.5" />
            </CardIconButton>
          ) : (
            <CardIconButton
              label={`Pause focus on ${task.title}`}
              onAct={() =>
                void pauseFocus(task.id).catch((err) =>
                  reportError(err, "The focus timer could not be paused."),
                )
              }
            >
              <Pause className="h-3.5 w-3.5" />
            </CardIconButton>
          ))}
        {sessions.length > 0 && (
          <CardIconButton
            label={`Reset focus time of ${task.title}`}
            onAct={() => setConfirmingReset(true)}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </CardIconButton>
        )}
        {task.status === "done" && (
          <CardIconButton
            label={`Archive ${task.title}`}
            onAct={() =>
              void archiveTask(task.id)
                .then(() =>
                  useUiStore.getState().showNotice({
                    message: "Task archived",
                    actionLabel: "Undo",
                    onAction: () =>
                      void restoreTask(task.id).catch((err) =>
                        reportError(err, "The task could not be restored."),
                      ),
                  }),
                )
                .catch((err) => reportError(err, "The task could not be archived."))
            }
          >
            <Archive className="h-3.5 w-3.5" />
          </CardIconButton>
        )}
        <CardIconButton
          label={`Delete ${task.title}`}
          destructive
          onAct={() => setConfirmingDelete(true)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </CardIconButton>
      </div>

      <p
        className={`text-sm font-medium ${
          task.status === "done" ? "text-zinc-400 line-through" : "text-zinc-100"
        }`}
      >
        {task.title}
        {dragHandle && <span className="float-right ml-1" {...isolate}>{dragHandle}</span>}
      </p>
      {(task.difficulty || task.priority !== "none" || tags.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {task.difficulty && (
            <span
              role="img"
              aria-label={
                task.status === "done"
                  ? `${DIFFICULTY_META[task.difficulty].name} defeated`
                  : `Difficulty: ${DIFFICULTY_META[task.difficulty].name}`
              }
              title={
                task.status === "done"
                  ? `${DIFFICULTY_META[task.difficulty].name} defeated!`
                  : `${DIFFICULTY_META[task.difficulty].name} - ${DIFFICULTY_META[task.difficulty].quip}`
              }
              className="inline-flex items-center"
            >
              <DinoSprite
                difficulty={task.difficulty}
                size={18}
                defeated={task.status === "done"}
              />
            </span>
          )}
          <PriorityBadge priority={task.priority} />
          {tags.map((t) => (
            <TagChip key={t.id} tag={t} />
          ))}
        </div>
      )}
      {(due || task.recurrence || task.recurringSourceId || sessions.length > 0 || attachmentCount > 0 || paused) && (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
          {due && (
            <span className={due.overdue ? "font-semibold text-red-400" : ""}>{due.label}</span>
          )}
          {(task.recurrence || task.recurringSourceId) && (
            // Visual grammar: the template (the source of the series) gets
            // an emerald repeat mark; an auto-created occurrence a neutral
            // one. Cards stay quiet - the explicit wording lives in the
            // panel, where there is room for it.
            <span
              title={
                task.recurrence
                  ? `${recurrenceLabel(task.recurrence)} - this task creates the copies`
                  : "Auto-created by a repeating task - open to manage it"
              }
              className="inline-flex items-center"
            >
              <Repeat
                className={`h-3 w-3 ${task.recurrence ? "text-emerald-500/80" : ""}`}
                aria-label={task.recurrence ? recurrenceLabel(task.recurrence) : "Auto-created from a repeating task"}
              />
            </span>
          )}
          {sessions.length > 0 &&
            (hasOpenSession ? (
              <LiveFocusTime sessions={sessions} />
            ) : (
              <span className="inline-flex items-center gap-1">
                <Timer className="h-3 w-3" aria-hidden />
                {formatDuration(focusMs)}
              </span>
            ))}
          {paused && (
            <span className="rounded bg-amber-400/10 px-1.5 py-0.5 font-medium text-amber-300">
              Paused
            </span>
          )}
          {attachmentCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <Paperclip className="h-3 w-3" aria-hidden />
              {attachmentCount}
            </span>
          )}
        </div>
      )}

      {(confirmingDelete || confirmingReset) && (
        <div {...isolate}>
          {confirmingDelete && (
            <ConfirmDialog
              title="Delete task?"
              body={`"${task.title}" and its focus history and attachments will be permanently deleted.`}
              confirmLabel="Delete task"
              destructive
              onConfirm={() => {
                setConfirmingDelete(false);
                void deleteTask(task.id).catch((err) =>
                  reportError(err, "The task could not be deleted."),
                );
              }}
              onCancel={() => setConfirmingDelete(false)}
            />
          )}
          {confirmingReset && (
            <ConfirmDialog
              title="Reset focus time?"
              body={`${formatDuration(focusMs)} tracked on "${task.title}" will be permanently deleted.`}
              confirmLabel="Reset"
              destructive
              onConfirm={() => {
                setConfirmingReset(false);
                void resetFocusTime(task.id).catch((err) =>
                  reportError(err, "The focus time could not be reset."),
                );
              }}
              onCancel={() => setConfirmingReset(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function CardIconButton({
  label,
  destructive,
  onAct,
  children,
}: {
  label: string;
  destructive?: boolean;
  onAct: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onAct}
      className={`rounded-md p-1 text-zinc-400 ${
        destructive ? "hover:bg-red-500/10 hover:text-red-400" : "hover:bg-white/10 hover:text-zinc-100"
      }`}
    >
      {children}
    </button>
  );
}

function LiveFocusTime({ sessions }: { sessions: FocusSession[] }) {
  const now = useNow(1000);
  return (
    <span
      data-testid="live-focus-time"
      className="inline-flex items-center gap-1 font-medium text-emerald-400"
    >
      <Timer className="h-3 w-3" aria-hidden />
      {formatDuration(sumSessions(sessions, now))}
    </span>
  );
}
