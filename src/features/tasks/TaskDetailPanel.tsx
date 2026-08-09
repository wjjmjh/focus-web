import { useLiveQuery } from "dexie-react-hooks";
import { Archive, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { db } from "../../db/database";
import { addAttachment, deleteAttachment } from "../../services/attachmentService";
import {
  archiveTask,
  deleteTask,
  restoreTask,
  setTaskTags,
  updateTask,
} from "../../services/taskService";
import { ConfirmDialog } from "../../shared/components/Dialog";
import { DueDatePicker } from "../../shared/components/DueDatePicker";
import { PrioritySlider } from "../../shared/components/PrioritySlider";
import type { Priority, Task, TaskStatus } from "../../shared/types";
import { TASK_STATUSES } from "../../shared/types";
import { formatTimestamp } from "../../shared/utils/time";
import { reportError, useUiStore } from "../../store/uiStore";
import { COLUMN_TITLES } from "../board/Column";
import { requestMove } from "../board/requestMove";
import { AttachmentSection, type AttachmentDraft } from "./AttachmentSection";
import { MediaSection } from "./MediaSection";
import { FocusHistory } from "./FocusHistory";
import { TagListEditor } from "./TagPicker";

interface Draft {
  title: string;
  description: string;
  priority: Priority;
  dueDate: string | null;
  status: TaskStatus;
  tagIds: string[];
  attachments: AttachmentDraft;
}

function draftFrom(task: Task): Draft {
  return {
    title: task.title,
    description: task.description ?? "",
    priority: task.priority,
    dueDate: task.dueDate ?? null,
    status: task.status,
    tagIds: task.tagIds,
    attachments: { addedFiles: [], removedIds: [] },
  };
}

function isDirty(draft: Draft, task: Task): boolean {
  return (
    draft.title !== task.title ||
    draft.description !== (task.description ?? "") ||
    draft.priority !== task.priority ||
    draft.dueDate !== (task.dueDate ?? null) ||
    draft.status !== task.status ||
    draft.tagIds.join(",") !== task.tagIds.join(",") ||
    draft.attachments.addedFiles.length > 0 ||
    draft.attachments.removedIds.length > 0
  );
}

export function TaskDetailPanel({ taskId }: { taskId: string }) {
  const task = useLiveQuery(() => db.tasks.get(taskId), [taskId]);
  const closeTask = useUiStore((s) => s.closeTask);
  const [draft, setDraft] = useState<Draft>();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const dirty = task !== undefined && draft !== undefined && isDirty(draft, task);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Seed the draft when a task opens (always on task switch); follow external
  // updates (moves, timer edits, another view) only while there are no
  // unsaved edits.
  const seededTaskId = useRef<string>(undefined);
  useEffect(() => {
    if (!task) return;
    if (task.id !== seededTaskId.current || !dirtyRef.current) {
      seededTaskId.current = task.id;
      setDraft(draftFrom(task));
    }
  }, [task?.id, task?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeTask();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeTask]);

  if (!task || !draft) return null;

  const patch = (part: Partial<Draft>) => setDraft({ ...draft, ...part });

  const save = async () => {
    if (!draft.title.trim()) {
      reportError(new Error("empty title"), "A task needs a title.");
      return;
    }
    try {
      await updateTask(task.id, {
        title: draft.title,
        description: draft.description,
        priority: draft.priority,
        dueDate: draft.dueDate,
      });
      if (draft.tagIds.join(",") !== task.tagIds.join(",")) {
        await setTaskTags(task.id, draft.tagIds);
      }
      for (const id of draft.attachments.removedIds) {
        await deleteAttachment(id);
      }
    } catch (err) {
      reportError(err, "The changes could not be saved.");
      return;
    }
    for (const file of draft.attachments.addedFiles) {
      try {
        await addAttachment(task.id, file);
      } catch (err) {
        reportError(err, `"${file.name}" could not be saved.`);
      }
    }
    // Attachment writes do not touch the task record, so the updatedAt-driven
    // reseed never sees them — clear the staged set explicitly.
    setDraft((d) => (d ? { ...d, attachments: { addedFiles: [], removedIds: [] } } : d));
    // Status last: requestMove owns focus-session bookkeeping and reports
    // its own errors through the shared move queue.
    if (draft.status !== task.status) {
      await requestMove(task.id, draft.status);
    }
  };

  return (
    <aside
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col overflow-y-auto border-l border-edge bg-card sm:max-w-md lg:static lg:z-auto lg:w-96 lg:max-w-none lg:shrink-0"
      aria-label="Task details"
    >
      <div className="flex items-start gap-2 border-b border-edge-soft p-4">
        <textarea
          value={draft.title}
          rows={2}
          onChange={(e) => patch({ title: e.target.value })}
          aria-label="Task title"
          className="flex-1 resize-none border-none text-base font-semibold text-zinc-100 outline-none"
        />
        <button
          type="button"
          onClick={closeTask}
          aria-label="Close task details"
          className="rounded-lg p-1 text-zinc-400 hover:bg-white/5 hover:text-zinc-300"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="space-y-5 p-4">
        {task.archivedAt !== undefined && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
            <Archive className="h-4 w-4 shrink-0" aria-hidden />
            <span className="flex-1">This task is archived.</span>
            <button
              type="button"
              onClick={() =>
                void restoreTask(task.id).catch((err) =>
                  reportError(err, "The task could not be restored."),
                )
              }
              className="rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-zinc-900 hover:bg-zinc-300"
            >
              Restore
            </button>
          </div>
        )}

        {task.archivedAt === undefined && (
          <Field label="Status">
            <div className="flex flex-wrap gap-1">
              {TASK_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => patch({ status })}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                    draft.status === status
                      ? "bg-white text-zinc-900"
                      : "bg-white/5 text-zinc-400 hover:bg-white/10"
                  }`}
                  aria-pressed={draft.status === status}
                >
                  {COLUMN_TITLES[status as TaskStatus]}
                </button>
              ))}
            </div>
          </Field>
        )}

        <Field label="Priority">
          <PrioritySlider
            value={draft.priority}
            onChange={(priority) => patch({ priority })}
          />
        </Field>

        <Field label="Due date">
          <DueDatePicker
            value={draft.dueDate ?? undefined}
            onChange={(dueDate) => patch({ dueDate })}
          />
        </Field>

        <Field label="Tags">
          <TagListEditor tagIds={draft.tagIds} onChange={(tagIds) => patch({ tagIds })} />
        </Field>

        <Field label="Description">
          <textarea
            value={draft.description}
            rows={4}
            onChange={(e) => patch({ description: e.target.value })}
            placeholder="Add a description..."
            aria-label="Description"
            className="w-full resize-y rounded-lg border border-edge px-2 py-1.5 text-sm outline-none focus:border-emerald-500/60"
          />
        </Field>

        <Field label="Media">
          <MediaSection
            taskId={task.id}
            draft={draft.attachments}
            onStage={(attachments) => patch({ attachments })}
          />
        </Field>

        <Field label="Attachments">
          <AttachmentSection
            taskId={task.id}
            draft={draft.attachments}
            onStage={(attachments) => patch({ attachments })}
          />
        </Field>

        <Field label="Focus time">
          <FocusHistory taskId={task.id} />
        </Field>

        <Field label="Details">
          <dl className="space-y-1 text-sm">
            <MetaRow label="Created" value={formatTimestamp(task.createdAt)} />
            <MetaRow label="Updated" value={formatTimestamp(task.updatedAt)} />
            {task.completedAt && (
              <MetaRow label="Completed" value={formatTimestamp(task.completedAt)} />
            )}
            {task.archivedAt && (
              <MetaRow label="Archived" value={formatTimestamp(task.archivedAt)} />
            )}
          </dl>
        </Field>

        <div className="flex gap-2 border-t border-edge-soft pt-4">
          {task.status === "done" && task.archivedAt === undefined && (
            <button
              type="button"
              onClick={() => {
                void archiveTask(task.id).catch((err) =>
                  reportError(err, "The task could not be archived."),
                );
                closeTask();
              }}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-zinc-400 hover:bg-white/5"
            >
              <Archive className="h-4 w-4" aria-hidden />
              Archive
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="ml-auto flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-red-400 hover:bg-red-500/10"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete
          </button>
        </div>
      </div>

      {dirty && (
        <div className="sticky bottom-0 mt-auto flex items-center gap-2 border-t border-edge bg-card p-3">
          <span className="text-xs text-amber-300">Unsaved changes</span>
          <button
            type="button"
            onClick={() => setDraft(draftFrom(task))}
            className="ml-auto rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
          >
            Save
          </button>
        </div>
      )}

      {confirmingDelete && (
        <ConfirmDialog
          title="Delete task?"
          body={`"${task.title}" and its focus history and attachments will be permanently deleted.`}
          confirmLabel="Delete task"
          destructive
          onConfirm={() => {
            setConfirmingDelete(false);
            closeTask();
            void deleteTask(task.id).catch((err) =>
              reportError(err, "The task could not be deleted."),
            );
          }}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
    </aside>
  );
}

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-zinc-300">{value}</dd>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">{label}</p>
      {children}
    </div>
  );
}
