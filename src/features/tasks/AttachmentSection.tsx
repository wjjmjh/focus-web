import { useLiveQuery } from "dexie-react-hooks";
import { Download, Paperclip, Undo2, X } from "lucide-react";
import { useRef } from "react";
import { db } from "../../db/database";
import { formatBytes } from "../../services/attachmentService";
import type { Attachment } from "../../shared/types";
import { downloadAttachment } from "../../shared/utils/download";
import { reportError } from "../../store/uiStore";
import { isMediaType } from "./MediaSection";

export interface AttachmentDraft {
  /** Files staged to be uploaded on save. */
  addedFiles: File[];
  /** Existing attachment ids staged to be deleted on save. */
  removedIds: string[];
}

/**
 * Staged attachment editor: stored attachments come from the DB, but adding
 * and removing only mark the draft — the panel's Save applies them.
 */
export function AttachmentSection({
  taskId,
  draft,
  onStage,
}: {
  taskId: string;
  draft: AttachmentDraft;
  onStage: (next: AttachmentDraft) => void;
}) {
  // Images and videos live in the Media section; this lists everything else.
  const attachments = useLiveQuery(
    () =>
      db.attachments
        .where("taskId")
        .equals(taskId)
        .filter((a) => !isMediaType(a.mimeType))
        .toArray(),
    [taskId],
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const addedFiles = draft.addedFiles.filter((f) => !isMediaType(f.type));

  const download = (attachment: Attachment) =>
    void downloadAttachment(attachment).catch((err) =>
      reportError(err, "The attachment could not be downloaded."),
    );

  return (
    <div>
      <ul className="space-y-1">
        {(attachments ?? []).map((a) => {
          const removed = draft.removedIds.includes(a.id);
          return (
            <li key={a.id} className="group flex items-center gap-2 text-sm">
              <Paperclip
                className={`h-3.5 w-3.5 shrink-0 ${removed ? "text-zinc-600" : "text-zinc-400"}`}
                aria-hidden
              />
              {removed ? (
                <span className="truncate text-zinc-600 line-through">{a.name}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => download(a)}
                  title={`Download ${a.name}`}
                  className="truncate text-left text-zinc-300 hover:text-emerald-300 hover:underline"
                >
                  {a.name}
                </button>
              )}
              <span className="ml-auto shrink-0 text-xs text-zinc-400">{formatBytes(a.size)}</span>
              {!removed && (
                <button
                  type="button"
                  aria-label={`Download ${a.name}`}
                  onClick={() => download(a)}
                  className="invisible shrink-0 text-zinc-400 hover:text-emerald-300 group-hover:visible"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
              )}
              {removed ? (
                <button
                  type="button"
                  aria-label={`Keep attachment ${a.name}`}
                  onClick={() =>
                    onStage({ ...draft, removedIds: draft.removedIds.filter((id) => id !== a.id) })
                  }
                  className="shrink-0 text-zinc-400 hover:text-zinc-100"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`Remove attachment ${a.name}`}
                  onClick={() => onStage({ ...draft, removedIds: [...draft.removedIds, a.id] })}
                  className="invisible shrink-0 text-zinc-400 hover:text-red-400 group-hover:visible"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          );
        })}
        {addedFiles.map((file, i) => (
          <li key={`${file.name}-${i}`} className="flex items-center gap-2 text-sm">
            <Paperclip className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden />
            <span className="truncate text-zinc-300">{file.name}</span>
            <span className="shrink-0 rounded bg-emerald-500/10 px-1 text-[10px] font-medium text-emerald-300">
              new
            </span>
            <span className="ml-auto shrink-0 text-xs text-zinc-400">{formatBytes(file.size)}</span>
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              onClick={() =>
                onStage({ ...draft, addedFiles: draft.addedFiles.filter((f) => f !== file) })
              }
              className="shrink-0 text-zinc-400 hover:text-red-400"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
      <input
        ref={fileInput}
        type="file"
        multiple
        onChange={(e) => {
          // Copy out of the live FileList before clearing the input.
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) onStage({ ...draft, addedFiles: [...draft.addedFiles, ...picked] });
          e.target.value = "";
        }}
        className="hidden"
        aria-label="Attach files"
      />
      <button
        type="button"
        onClick={() => fileInput.current?.click()}
        className="mt-2 text-sm text-emerald-400 hover:underline"
      >
        + Attach file
      </button>
    </div>
  );
}
