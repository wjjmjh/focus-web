import { Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { addAttachment, formatBytes, isMediaType } from "../../services/attachmentService";
import { createTask } from "../../services/taskService";
import { Dialog } from "../../shared/components/Dialog";
import { DropOverlay } from "../../shared/components/DropOverlay";
import { useFileDrop } from "../../shared/hooks/useFileDrop";
import { DifficultyPicker } from "../../shared/components/DifficultyPicker";
import { DueDatePicker } from "../../shared/components/DueDatePicker";
import { PrioritySlider } from "../../shared/components/PrioritySlider";
import { RecurrencePicker } from "../../shared/components/RecurrencePicker";
import type {
  AttachmentKind,
  Difficulty,
  Priority,
  TaskRecurrence,
  TaskStatus,
} from "../../shared/types";
import { reportError } from "../../store/uiStore";
import { TagListEditor } from "../tasks/TagPicker";

/** A staged file: chosen in the dialog, uploaded after the task exists. */
interface StagedFile {
  file: File;
  kind: AttachmentKind;
}
import { COLUMN_TITLES } from "./columns";

interface NewTaskDialogProps {
  projectId: string;
  status: TaskStatus;
  onClose: () => void;
}

export function NewTaskDialog({ projectId, status, onClose }: NewTaskDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<Priority>("none");
  const [difficulty, setDifficulty] = useState<Difficulty | undefined>(undefined);
  const [dueDate, setDueDate] = useState("");
  const [recurrence, setRecurrence] = useState<TaskRecurrence | undefined>(undefined);
  const [tagIds, setTagIds] = useState<string[]>([]);
  // Staged uploads, tagged with the section they were added from - the same
  // media/file split the task panel uses; uploaded after the task exists.
  const [pending, setPending] = useState<StagedFile[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);

  const stageAsFiles = (files: File[]) =>
    setPending((p) => [...p, ...files.map((file) => ({ file, kind: "file" as const }))]);
  // Only images and videos can be shown in the gallery; anything else
  // dropped on Media is staged as a plain attachment instead.
  const stageAsMedia = (files: File[]) =>
    setPending((p) => [
      ...p,
      ...files.map((file) => ({
        file,
        kind: isMediaType(file.type) ? ("media" as const) : ("file" as const),
      })),
    ]);
  const removePending = (item: StagedFile) => setPending((p) => p.filter((q) => q !== item));

  const mediaDrop = useFileDrop(stageAsMedia);
  const fileDrop = useFileDrop(stageAsFiles);

  const media = pending.filter((p) => p.kind === "media");
  const files = pending.filter((p) => p.kind === "file");

  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!title.trim() || saving) return;
    setSaving(true);
    let task;
    try {
      // The dialog stays open until the task is committed locally, so a
      // failure never discards the visible draft or its staged files (C10).
      task = await createTask(projectId, title, status, {
        priority,
        difficulty,
        description,
        dueDate: dueDate || undefined,
        recurrence,
        tagIds,
      });
    } catch (err) {
      setSaving(false);
      reportError(err, "The task could not be created. Your draft is still here.");
      return;
    }
    onClose();
    for (const { file, kind } of pending) {
      try {
        await addAttachment(task.id, file, kind);
      } catch (err) {
        reportError(err, `"${file.name}" could not be saved.`);
      }
    }
  };

  return (
    <Dialog title={`New task in ${COLUMN_TITLES[status]}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={2000}
          placeholder="Write task title..."
          aria-label="Task title"
          className="w-full rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
        />

        <textarea
          value={description}
          rows={3}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={100000}
          placeholder="Add a description (optional)..."
          aria-label="Description"
          className="w-full resize-y rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
        />

        <div className="flex flex-col gap-4 sm:flex-row sm:gap-3">
          <div className="flex-1">
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Priority
            </span>
            <PrioritySlider value={priority} onChange={setPriority} />
          </div>
          <div className="flex-1">
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Due date
            </span>
            <DueDatePicker
              value={dueDate || undefined}
              onChange={(next) => setDueDate(next ?? "")}
            />
          </div>
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Difficulty
          </span>
          <DifficultyPicker value={difficulty} onChange={setDifficulty} />
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Repeat
          </span>
          <RecurrencePicker value={recurrence} onChange={setRecurrence} />
          {recurrence && !dueDate && (
            <p className="mt-1 text-xs text-zinc-500">Repeats from today; set a due date to anchor it.</p>
          )}
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Tags
          </span>
          <TagListEditor tagIds={tagIds} onChange={setTagIds} projectId={projectId} />
        </div>

        <div className="relative -m-2 rounded-lg p-2" {...mediaDrop.dropProps}>
          {mediaDrop.dragging && <DropOverlay label="Drop to add as media" />}
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Media
          </span>
          {media.length > 0 && (
            <div className="mb-1 grid grid-cols-3 gap-2">
              {media.map((item, i) => (
                <StagedMediaTile
                  key={`${item.file.name}-${i}`}
                  item={item}
                  onRemove={() => removePending(item)}
                />
              ))}
            </div>
          )}
          <input
            ref={mediaInput}
            type="file"
            multiple
            accept="image/*,video/*"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              if (picked.length > 0) stageAsMedia(picked);
              e.target.value = "";
            }}
            className="hidden"
            aria-label="Add media"
          />
          <button
            type="button"
            onClick={() => mediaInput.current?.click()}
            className="text-sm text-emerald-400 hover:underline"
          >
            + Add media
          </button>
          <span className="ml-2 text-xs text-zinc-500">or drop images / videos here</span>
        </div>

        <div className="relative -m-2 rounded-lg p-2" {...fileDrop.dropProps}>
          {fileDrop.dragging && <DropOverlay label="Drop to attach as a file" />}
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Attachments
          </span>
          {files.length > 0 && (
            <ul className="mb-1 space-y-1">
              {files.map((item, i) => (
                <li key={`${item.file.name}-${i}`} className="flex items-center gap-2 text-sm">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
                  <span className="truncate text-zinc-300">{item.file.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-zinc-400">
                    {formatBytes(item.file.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.file.name}`}
                    onClick={() => removePending(item)}
                    className="shrink-0 text-zinc-400 hover:text-red-400"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            onChange={(e) => {
              // Copy out of the live FileList before clearing the input,
              // otherwise the deferred state updater sees an empty list.
              const picked = Array.from(e.target.files ?? []);
              if (picked.length > 0) stageAsFiles(picked);
              e.target.value = "";
            }}
            className="hidden"
            aria-label="Attach files"
          />
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="text-sm text-emerald-400 hover:underline"
          >
            + Attach file
          </button>
          <span className="ml-2 text-xs text-zinc-500">or drop files here</span>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!title.trim() || saving}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
          >
            Add task
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Preview of a staged (not yet uploaded) image or video, with remove. */
function StagedMediaTile({ item, onRemove }: { item: StagedFile; onRemove: () => void }) {
  // Created in an effect (not useMemo): StrictMode's mount-cleanup-remount
  // would otherwise revoke the memoized URL and leave a dead reference.
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(item.file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [item.file]);
  const video = item.file.type.startsWith("video/");
  return (
    <div className="group relative aspect-square overflow-hidden rounded-lg border border-edge bg-well">
      {url &&
        (video ? (
          <video
            src={url}
            muted
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        ) : (
          <img src={url} alt={item.file.name} className="h-full w-full object-cover" />
        ))}
      <button
        type="button"
        aria-label={`Remove ${item.file.name}`}
        title={`Remove ${item.file.name}`}
        onClick={onRemove}
        className="invisible absolute right-1 top-1 rounded-md bg-black/60 p-1 text-zinc-200 hover:text-red-400 group-hover:visible group-focus-within:visible pointer-coarse:visible"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
