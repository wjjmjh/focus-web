import { Paperclip, X } from "lucide-react";
import { useRef, useState } from "react";
import { addAttachment, formatBytes } from "../../services/attachmentService";
import { createTask } from "../../services/taskService";
import { Dialog } from "../../shared/components/Dialog";
import { DropOverlay } from "../../shared/components/DropOverlay";
import { useFileDrop } from "../../shared/hooks/useFileDrop";
import { DueDatePicker } from "../../shared/components/DueDatePicker";
import { PrioritySlider } from "../../shared/components/PrioritySlider";
import type { Priority, TaskStatus } from "../../shared/types";
import { reportError } from "../../store/uiStore";
import { TagListEditor } from "../tasks/TagPicker";
import { COLUMN_TITLES } from "./Column";

interface NewTaskDialogProps {
  projectId: string;
  status: TaskStatus;
  onClose: () => void;
}

export function NewTaskDialog({ projectId, status, onClose }: NewTaskDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<Priority>("none");
  const [dueDate, setDueDate] = useState("");
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const { dragging, dropProps } = useFileDrop((dropped) => setFiles((fs) => [...fs, ...dropped]));

  const submit = async () => {
    if (!title.trim()) return;
    onClose();
    try {
      const task = await createTask(projectId, title, status, {
        priority,
        description,
        dueDate: dueDate || undefined,
        tagIds,
      });
      for (const file of files) {
        try {
          await addAttachment(task.id, file);
        } catch (err) {
          reportError(err, `"${file.name}" could not be saved.`);
        }
      }
    } catch (err) {
      reportError(err, "The task could not be created.");
    }
  };

  return (
    <Dialog title={`New task in ${COLUMN_TITLES[status]}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="relative space-y-4"
        {...dropProps}
      >
        {dragging && <DropOverlay label="Drop to attach" />}
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Write task title..."
          aria-label="Task title"
          className="w-full rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
        />

        <textarea
          value={description}
          rows={3}
          onChange={(e) => setDescription(e.target.value)}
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
            Tags
          </span>
          <TagListEditor tagIds={tagIds} onChange={setTagIds} projectId={projectId} />
        </div>

        <div>
          <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Attachments
          </span>
          {files.length > 0 && (
            <ul className="mb-1 space-y-1">
              {files.map((file, i) => (
                <li key={`${file.name}-${i}`} className="flex items-center gap-2 text-sm">
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
                  <span className="truncate text-zinc-300">{file.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-zinc-400">
                    {formatBytes(file.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => setFiles((fs) => fs.filter((_, j) => j !== i))}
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
              if (picked.length > 0) setFiles((fs) => [...fs, ...picked]);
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
            disabled={!title.trim()}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
          >
            Add task
          </button>
        </div>
      </form>
    </Dialog>
  );
}
