import { useLiveQuery } from "dexie-react-hooks";
import { Archive, Repeat, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { db } from "../../db/database";
import { deleteAttachment, isMediaType } from "../../services/attachmentService";
import { archiveTask, deleteTask, restoreTask, type TaskPatch } from "../../services/taskService";
import {
  deleteSeries,
  reanchorSeries,
  resumeSeries,
  setSeriesRule,
  setTaskTagsInScope,
  stopSeries,
  updateTaskInScope,
  type SeriesScope,
} from "../../services/seriesService";
import { nextOccurrenceDue } from "../../services/seriesModel";
import { recurrenceLabel } from "../../services/recurrence";
import { ConfirmDialog } from "../../shared/components/Dialog";
import { DifficultyPicker } from "../../shared/components/DifficultyPicker";
import { DateTimePicker, DueDatePicker } from "../../shared/components/DueDatePicker";
import { RecurrencePicker } from "../../shared/components/RecurrencePicker";
import { PrioritySlider } from "../../shared/components/PrioritySlider";
import type { AttachmentKind, Task, TaskStatus, TextCrdtElement } from "../../shared/types";
import { TASK_STATUSES } from "../../shared/types";
import { formatTimestamp } from "../../shared/utils/time";
import { reportError, useUiStore } from "../../store/uiStore";
import { COLUMN_TITLES } from "../board/columns";
import { requestMove } from "../board/requestMove";
import { AttachmentSection } from "./AttachmentSection";
import { MediaSection } from "./MediaSection";
import { FocusHistory } from "./FocusHistory";
import { TagListEditor } from "./TagPicker";
import { useUploads } from "./uploads";

/** Debounce before a text edit is committed (also flushed on blur/close). */
const TEXT_COMMIT_MS = 600;
/** A field change within this window of our own commit is our own echo. */
const OWN_EDIT_MS = 1500;
/** How long the collaborator-changed highlight plays. */
const FLASH_MS = 1600;

type FlashField =
  | "title"
  | "description"
  | "priority"
  | "difficulty"
  | "dueDate"
  | "recurrence"
  | "status"
  | "tags";

const SCOPE_OPTIONS: { key: SeriesScope; label: string }[] = [
  { key: "one", label: "Only this" },
  { key: "following", label: "This & future" },
  { key: "all", label: "Whole series" },
];

const SCOPE_CAPTIONS: Record<SeriesScope, string> = {
  one: "Edits apply only to this occurrence.",
  following:
    "Edits apply here and to every occurrence made from now on. A new due date moves the whole schedule.",
  all: "Edits apply to every occurrence in the series, even completed ones. Dates: this one and upcoming.",
};

/**
 * Live collaborative task editor: every field commits as it is changed -
 * discrete fields instantly, text fields debounced - and renders straight
 * from the replica, so collaborator edits appear the moment they sync.
 * There is no draft and no Save: the per-field merge in the sync engine is
 * the conflict handling. Fields a collaborator just changed flash briefly.
 */
export function TaskDetailPanel({ taskId }: { taskId: string }) {
  const task = useLiveQuery(() => db.tasks.get(taskId), [taskId]);
  // The hidden template behind an occurrence: its rule is what the Repeat
  // field shows, and the scope control fans edits out to it.
  const template = useLiveQuery(
    () => (task?.recurringSourceId ? db.tasks.get(task.recurringSourceId) : undefined),
    [task?.recurringSourceId],
  );
  const closeTask = useUiStore((s) => s.closeTask);
  const openTask = useUiStore((s) => s.openTask);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // This panel is either an occurrence editor (an ordinary task, possibly
  // in a live series) or the series editor (the hidden template, reached
  // through the ghost card or "Open series").
  const isTemplate = task !== undefined && task.recurrence !== undefined;
  const seriesLive =
    !isTemplate &&
    task?.recurringSourceId !== undefined &&
    template !== undefined &&
    template.recurrence !== undefined &&
    template.archivedAt === undefined;
  const seriesSize = useLiveQuery(
    () =>
      isTemplate
        ? db.tasks.filter((t) => t.recurringSourceId === taskId).count()
        : Promise.resolve(0),
    [taskId, isTemplate],
  );

  // Edit scope, chosen up front: every live-committed edit routes through
  // it. Resets to the safe default whenever another task opens.
  const [scope, setScope] = useState<SeriesScope>("one");
  const scopeRef = useRef<SeriesScope>("one");
  scopeRef.current = seriesLive ? scope : "one";
  useEffect(() => setScope("one"), [taskId]);

  // -------------------------------------------------- text fields
  // Local state exists only so typing isn't disturbed: it follows the task
  // unless the field is focused with uncommitted keystrokes.
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const textState = useRef({
    titleDirty: false,
    descriptionDirty: false,
    titleTimer: undefined as number | undefined,
    descriptionTimer: undefined as number | undefined,
    /** Document state the current description draft was typed against (C04). */
    descriptionBase: undefined as { text: string; crdt: TextCrdtElement[] } | undefined,
  });
  const taskRef = useRef<Task>(undefined);
  taskRef.current = task;
  const latestText = useRef({ title, description });
  latestText.current = { title, description };

  /** Times of our own recent commits, to tell our echoes from collaborators'. */
  const ownEdits = useRef<Partial<Record<FlashField, number>>>({});

  const commitPatch = (field: FlashField, patch: TaskPatch) => {
    const current = taskRef.current;
    if (!current) return;
    ownEdits.current[field] = Date.now();
    void updateTaskInScope(current, scopeRef.current, patch).catch((err) =>
      reportError(err, "The change could not be saved."),
    );
  };

  /**
   * Schedule changes are series-level by nature. Setting a rule on a plain
   * task converts it into a series; "None" stops the series, with undo.
   */
  const changeRule = (rule: Parameters<typeof setSeriesRule>[1] | undefined) => {
    const current = taskRef.current;
    if (!current) return;
    ownEdits.current.recurrence = Date.now();
    if (rule) {
      void setSeriesRule(current, rule).catch((err) =>
        reportError(err, "The schedule could not be changed."),
      );
      return;
    }
    const templateId =
      current.recurrence !== undefined ? current.id : current.recurringSourceId;
    if (!templateId) return;
    void stopSeries(templateId)
      .then((removed) => {
        if (!removed) return;
        useUiStore.getState().showNotice({
          message: "Series stopped",
          actionLabel: "Undo",
          onAction: () =>
            void resumeSeries(templateId, removed).catch((err) =>
              reportError(err, "The series could not be restarted."),
            ),
        });
      })
      .catch((err) => reportError(err, "The series could not be stopped."));
  };

  const commitTitle = () => {
    const s = textState.current;
    window.clearTimeout(s.titleTimer);
    if (!s.titleDirty) return;
    s.titleDirty = false;
    const value = latestText.current.title;
    const current = taskRef.current;
    if (!current) return;
    if (!value.trim()) {
      // A task needs a title - an emptied field snaps back to the stored one.
      setTitle(current.title);
      return;
    }
    if (value !== current.title) commitPatch("title", { title: value });
  };

  const commitDescription = () => {
    const s = textState.current;
    window.clearTimeout(s.descriptionTimer);
    if (!s.descriptionDirty) return;
    s.descriptionDirty = false;
    const value = latestText.current.description;
    const current = taskRef.current;
    const base = s.descriptionBase;
    s.descriptionBase = undefined;
    if (!current) return;
    if (value !== (current.description ?? "")) {
      commitPatch("description", { description: value, descriptionBase: base });
    }
  };

  const commitTitleRef = useRef(commitTitle);
  commitTitleRef.current = commitTitle;
  const commitDescriptionRef = useRef(commitDescription);
  commitDescriptionRef.current = commitDescription;

  // -------------------------------------------------- priority
  // A slider drag crosses several stops; the value is optimistic while a
  // short debounce settles so one drag commits (and logs) once.
  const [pendingPriority, setPendingPriority] = useState<Task["priority"]>();
  const priorityState = useRef({
    pending: undefined as Task["priority"] | undefined,
    timer: undefined as number | undefined,
  });

  const commitPriority = () => {
    const s = priorityState.current;
    window.clearTimeout(s.timer);
    const value = s.pending;
    s.pending = undefined;
    const current = taskRef.current;
    if (value === undefined || !current) return;
    if (value !== current.priority) {
      ownEdits.current.priority = Date.now();
      void updateTaskInScope(current, scopeRef.current, { priority: value })
        .catch((err) => reportError(err, "The change could not be saved."))
        .finally(() => setPendingPriority(undefined));
    } else {
      setPendingPriority(undefined);
    }
  };
  const commitPriorityRef = useRef(commitPriority);
  commitPriorityRef.current = commitPriority;

  const onPriorityChange = (priority: Task["priority"]) => {
    const s = priorityState.current;
    s.pending = priority;
    setPendingPriority(priority);
    window.clearTimeout(s.timer);
    s.timer = window.setTimeout(() => commitPriorityRef.current(), 400);
  };

  // Pending edits must not be lost when the panel closes or switches task.
  useEffect(
    () => () => {
      commitTitleRef.current();
      commitDescriptionRef.current();
      commitPriorityRef.current();
    },
    [taskId],
  );

  const onTitleChange = (value: string) => {
    setTitle(value);
    const s = textState.current;
    s.titleDirty = true;
    window.clearTimeout(s.titleTimer);
    s.titleTimer = window.setTimeout(() => commitTitleRef.current(), TEXT_COMMIT_MS);
  };

  const onDescriptionChange = (value: string) => {
    setDescription(value);
    const s = textState.current;
    if (!s.descriptionDirty) {
      // First keystroke of a draft: remember what it was typed against, so
      // the commit can rebase over remote edits that land while typing.
      const current = taskRef.current;
      s.descriptionBase = current
        ? { text: current.description ?? "", crdt: current.descriptionCrdt ?? [] }
        : undefined;
    }
    s.descriptionDirty = true;
    window.clearTimeout(s.descriptionTimer);
    s.descriptionTimer = window.setTimeout(() => commitDescriptionRef.current(), TEXT_COMMIT_MS);
  };

  // Follow the live task: seed on open/switch; adopt collaborator changes
  // whenever the field has no uncommitted local typing.
  const seededTaskId = useRef<string>(undefined);
  useEffect(() => {
    if (!task) return;
    const s = textState.current;
    if (task.id !== seededTaskId.current) {
      seededTaskId.current = task.id;
      s.titleDirty = false;
      s.descriptionDirty = false;
      setTitle(task.title);
      setDescription(task.description ?? "");
      return;
    }
    if (!s.titleDirty) setTitle(task.title);
    if (!s.descriptionDirty) setDescription(task.description ?? "");
  }, [task]);

  // -------------------------------------------------- collaborator flashes
  const [flashes, setFlashes] = useState<Partial<Record<FlashField, number>>>({});
  const prevTask = useRef<Task>(undefined);
  useEffect(() => {
    const prev = prevTask.current;
    prevTask.current = task;
    if (!task || !prev || prev.id !== task.id) return;
    const changed: FlashField[] = [];
    if (prev.title !== task.title) changed.push("title");
    if ((prev.description ?? "") !== (task.description ?? "")) changed.push("description");
    if (prev.priority !== task.priority) changed.push("priority");
    if (prev.difficulty !== task.difficulty) changed.push("difficulty");
    if ((prev.dueDate ?? "") !== (task.dueDate ?? "")) changed.push("dueDate");
    if (
      prev.recurrence?.freq !== task.recurrence?.freq ||
      prev.recurrence?.interval !== task.recurrence?.interval
    )
      changed.push("recurrence");
    if (prev.status !== task.status) changed.push("status");
    if (prev.tagIds.join(",") !== task.tagIds.join(",")) changed.push("tags");
    const now = Date.now();
    const remote = changed.filter((f) => now - (ownEdits.current[f] ?? 0) > OWN_EDIT_MS);
    if (remote.length === 0) return;
    setFlashes((f) => {
      const next = { ...f };
      for (const field of remote) next[field] = now;
      return next;
    });
    const timer = window.setTimeout(
      () =>
        setFlashes((f) => {
          const next = { ...f };
          for (const field of remote) if (next[field] === now) delete next[field];
          return next;
        }),
      FLASH_MS,
    );
    return () => window.clearTimeout(timer);
  }, [task]);

  // -------------------------------------------------- attachments
  // The section a file is added to (picker or drop) decides where it lives:
  // the Media zone makes it media, the Attachments zone makes it a file.
  const { uploading, addFiles: addUploads } = useUploads();
  const addFiles = (files: File[], kind: AttachmentKind) => {
    const current = taskRef.current;
    if (!current) return;
    addUploads(current.id, files, kind);
  };
  // Only images and videos can be shown in the gallery; anything else
  // dropped on Media is filed as an attachment instead of a broken tile.
  const addMedia = (files: File[]) => {
    addFiles(
      files.filter((f) => isMediaType(f.type)),
      "media",
    );
    addFiles(
      files.filter((f) => !isMediaType(f.type)),
      "file",
    );
  };
  const removeAttachment = (id: string) =>
    void deleteAttachment(id).catch((err) =>
      reportError(err, "The attachment could not be removed."),
    );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeTask();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeTask]);

  if (!task) return null;

  return (
    <aside
      className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-edge bg-card sm:max-w-md lg:relative lg:z-auto lg:w-96 lg:max-w-none lg:shrink-0"
      aria-label="Task details"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex items-start gap-2 border-b border-edge-soft p-4">
          <textarea
            value={title}
            rows={2}
            maxLength={2000}
            onChange={(e) => onTitleChange(e.target.value)}
            onBlur={commitTitle}
            aria-label="Task title"
            className={`flex-1 resize-none border-none text-base font-semibold text-zinc-100 outline-none ${
              flashes.title ? "field-flash" : ""
            }`}
          />
          <button
            type="button"
            onClick={closeTask}
            aria-label="Close task details"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-zinc-300"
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
                Restore to {COLUMN_TITLES[task.status]}
              </button>
            </div>
          )}

          {/*
            Edit scope, chosen up front (the calendar apps' "this event /
            all events" question, adapted to a live editor that commits
            every field as it changes: a save-time dialog has no save to
            hang off, so the scope is a mode the user sets first).
          */}
          {seriesLive && template.recurrence && (
            <div className="rounded-lg border border-edge bg-white/5 px-3 py-2">
              <div className="flex items-center gap-2 text-sm text-zinc-300">
                <Repeat className="h-4 w-4 shrink-0 text-emerald-400/80" aria-hidden />
                <span className="min-w-0 flex-1">
                  {recurrenceLabel(template.recurrence)}
                </span>
                <button
                  type="button"
                  onClick={() => openTask(template.id)}
                  title="Open the series itself: its schedule, next date, and the defaults new occurrences start from."
                  className="-my-1 shrink-0 rounded-md px-2 py-1 text-xs font-medium text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
                >
                  Open series
                </button>
              </div>
              <div
                className="mt-2.5 grid grid-cols-3 rounded-lg bg-black/30 p-0.5"
                role="group"
                aria-label="Edit scope"
              >
                {SCOPE_OPTIONS.map(({ key, label }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setScope(key)}
                    aria-pressed={scope === key}
                    className={`rounded-md px-1 py-1 text-xs font-medium transition-colors ${
                      scope === key
                        ? "bg-zinc-200 text-zinc-900 shadow-sm"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p
                className={`mt-2 text-xs leading-relaxed ${
                  scope === "one" ? "text-zinc-500" : "text-amber-200/90"
                }`}
              >
                {SCOPE_CAPTIONS[scope]}
              </p>
            </div>
          )}
          {isTemplate && (
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200/90">
              <div className="flex items-center gap-2">
                <Repeat className="h-4 w-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 font-medium">This is the series</span>
              </div>
              <p className="mt-1 text-xs text-emerald-200/70">
                Changes here set what upcoming occurrences start from. Each existing
                occurrence keeps its own values.
              </p>
            </div>
          )}

          {task.archivedAt === undefined && !isTemplate && (
            <Field label="Status" flash={flashes.status !== undefined}>
              <div className="flex flex-wrap gap-1">
                {TASK_STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => {
                      if (status === task.status) return;
                      ownEdits.current.status = Date.now();
                      void requestMove(task.id, status);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                      task.status === status
                        ? "bg-white text-zinc-900"
                        : "bg-white/5 text-zinc-400 hover:bg-white/10"
                    }`}
                    aria-pressed={task.status === status}
                  >
                    {COLUMN_TITLES[status as TaskStatus]}
                  </button>
                ))}
              </div>
            </Field>
          )}

          <Field label="Priority" flash={flashes.priority !== undefined}>
            <PrioritySlider value={pendingPriority ?? task.priority} onChange={onPriorityChange} />
          </Field>

          <Field label="Difficulty" flash={flashes.difficulty !== undefined}>
            <DifficultyPicker
              value={task.difficulty}
              onChange={(difficulty) =>
                commitPatch("difficulty", { difficulty: difficulty ?? null })
              }
            />
          </Field>

          {isTemplate ? (
            <Field label="Next occurrence" flash={flashes.dueDate !== undefined}>
              <DateTimePicker
                value={nextOccurrenceDue(task)}
                onChange={(next) => {
                  if (!next) return;
                  ownEdits.current.dueDate = Date.now();
                  void reanchorSeries(task.id, next, false).catch((err) =>
                    reportError(err, "The schedule could not be moved."),
                  );
                }}
                allowAllDay
                placeholder="Set next date"
                ariaLabel="Next occurrence date"
              />
              <p className="mt-1 text-xs text-zinc-500">
                Picking a date moves the whole schedule to start there.
              </p>
            </Field>
          ) : (
            <Field label="Due date" flash={flashes.dueDate !== undefined}>
              <DueDatePicker
                value={task.dueDate}
                onChange={(dueDate) => commitPatch("dueDate", { dueDate })}
              />
            </Field>
          )}

          <Field label="Repeat" flash={flashes.recurrence !== undefined}>
            <RecurrencePicker
              value={isTemplate ? task.recurrence : seriesLive ? template.recurrence : undefined}
              onChange={changeRule}
            />
            {(seriesLive || isTemplate) && (
              <p className="mt-1 text-xs text-zinc-500">
                One schedule for the whole series. "None" stops it; existing occurrences
                stay as normal tasks.
              </p>
            )}
          </Field>

          <Field label="Tags" flash={flashes.tags !== undefined}>
            <TagListEditor
              tagIds={task.tagIds}
              projectId={task.projectId}
              onChange={(tagIds) => {
                ownEdits.current.tags = Date.now();
                void setTaskTagsInScope(task, scopeRef.current, tagIds).catch((err) =>
                  reportError(err, "The tags could not be saved."),
                );
              }}
            />
          </Field>

          <Field label="Description" flash={flashes.description !== undefined}>
            <textarea
              value={description}
              rows={4}
              maxLength={100000}
              onChange={(e) => onDescriptionChange(e.target.value)}
              onBlur={commitDescription}
              placeholder="Add a description..."
              aria-label="Description"
              className="w-full resize-y rounded-lg border border-edge px-2 py-1.5 text-sm outline-none focus:border-emerald-500/60"
            />
          </Field>

          {!isTemplate && (
            <>
              <Field label="Media">
                <MediaSection
                  taskId={task.id}
                  uploading={uploading}
                  onAdd={addMedia}
                  onRemove={removeAttachment}
                />
              </Field>

              <Field label="Attachments">
                <AttachmentSection
                  taskId={task.id}
                  uploading={uploading}
                  onAdd={(files) => addFiles(files, "file")}
                  onRemove={removeAttachment}
                />
              </Field>

              <Field label="Focus time">
                <FocusHistory taskId={task.id} />
              </Field>
            </>
          )}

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
            {!isTemplate && task.archivedAt === undefined && (
              <button
                type="button"
                onClick={() => {
                  const id = task.id;
                  void archiveTask(id)
                    .then(() =>
                      useUiStore.getState().showNotice({
                        message: "Task archived",
                        actionLabel: "Undo",
                        onAction: () =>
                          void restoreTask(id).catch((err) =>
                            reportError(err, "The task could not be restored."),
                          ),
                      }),
                    )
                    .catch((err) => reportError(err, "The task could not be archived."));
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
              {isTemplate ? "Delete series" : "Delete"}
            </button>
          </div>
        </div>
      </div>

      {confirmingDelete && (
        <ConfirmDialog
          title={isTemplate ? "Delete entire series?" : "Delete task?"}
          body={
            isTemplate
              ? `"${task.title}" and ${
                  seriesSize === 1 ? "its 1 occurrence" : `all ${seriesSize ?? 0} of its occurrences`
                } (completed ones included) will be permanently deleted, with their focus history and attachments.`
              : `"${task.title}" and its focus history and attachments will be permanently deleted.${
                  seriesLive ? " Other occurrences in its series are not affected." : ""
                }`
          }
          confirmLabel={isTemplate ? "Delete series" : "Delete task"}
          destructive
          onConfirm={() => {
            setConfirmingDelete(false);
            closeTask();
            if (isTemplate) {
              void deleteSeries(task.id).catch((err) =>
                reportError(err, "The series could not be deleted."),
              );
            } else {
              void deleteTask(task.id).catch((err) =>
                reportError(err, "The task could not be deleted."),
              );
            }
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

function Field({
  label,
  flash,
  children,
}: {
  label: string;
  flash?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className={flash ? "field-flash" : undefined}>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">{label}</p>
      {children}
    </div>
  );
}
