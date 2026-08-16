import { useLiveQuery } from "dexie-react-hooks";
import { Download, Loader2, Paperclip, X } from "lucide-react";
import { useRef } from "react";
import { db } from "../../db/database";
import { formatBytes } from "../../services/attachmentService";
import type { Attachment } from "../../shared/types";
import { downloadAttachment } from "../../shared/utils/download";
import { reportError } from "../../store/uiStore";
import { isMediaType } from "./MediaSection";

/**
 * Live attachment editor: picked files upload immediately (the panel owns
 * the in-flight list) and removing deletes right away — no staging.
 */
export function AttachmentSection({
  taskId,
  uploading,
  onAdd,
  onRemove,
}: {
  taskId: string;
  uploading: File[];
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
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
  const uploadingFiles = uploading.filter((f) => !isMediaType(f.type));

  const download = (attachment: Attachment) =>
    void downloadAttachment(attachment).catch((err) =>
      reportError(err, "The attachment could not be downloaded."),
    );

  return (
    <div>
      <ul className="space-y-1">
        {(attachments ?? []).map((a) => (
          <li key={a.id} className="group flex items-center gap-2 text-sm">
            <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
            <button
              type="button"
              onClick={() => download(a)}
              title={`Download ${a.name}`}
              className="truncate text-left text-zinc-300 hover:text-emerald-300 hover:underline"
            >
              {a.name}
            </button>
            <span className="ml-auto shrink-0 text-xs text-zinc-400">{formatBytes(a.size)}</span>
            <button
              type="button"
              aria-label={`Download ${a.name}`}
              onClick={() => download(a)}
              className="invisible shrink-0 text-zinc-400 hover:text-emerald-300 group-hover:visible"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Remove attachment ${a.name}`}
              onClick={() => onRemove(a.id)}
              className="invisible shrink-0 text-zinc-400 hover:text-red-400 group-hover:visible"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
        {uploadingFiles.map((file, i) => (
          <li key={`${file.name}-${i}`} className="flex items-center gap-2 text-sm">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" aria-hidden />
            <span className="truncate text-zinc-400">{file.name}</span>
            <span className="shrink-0 rounded bg-emerald-500/10 px-1 text-[10px] font-medium text-emerald-300">
              uploading
            </span>
            <span className="ml-auto shrink-0 text-xs text-zinc-500">{formatBytes(file.size)}</span>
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
          if (picked.length > 0) onAdd(picked);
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
