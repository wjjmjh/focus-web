import { useCallback, useState } from "react";
import { addAttachment } from "../../services/attachmentService";
import type { AttachmentKind } from "../../shared/types";
import { reportError } from "../../store/uiStore";

/** A file in flight to storage, tagged with the section it was added from. */
export interface PendingUpload {
  /** Stable identity: progress updates clone the entry, so object
   * reference must never be what finds it again. */
  id: string;
  file: File;
  kind: AttachmentKind;
  /** 0..1 upload progress (D08). */
  progress: number;
  cancel: () => void;
}

/**
 * Shared upload state (A7/D08): progress, cancellation, and error surfacing
 * for every surface that adds attachments to an existing task.
 *
 * Every lookup goes by `id`, never by object reference: each progress
 * update replaces the entry with a clone (immutable state), so a
 * reference captured at enqueue time matches nothing once the first
 * progress event has fired - removal by reference left the row spinning
 * on screen forever after a successful upload.
 */
export function useUploads() {
  const [uploading, setUploading] = useState<PendingUpload[]>([]);

  const addFiles = useCallback((taskId: string, files: File[], kind: AttachmentKind) => {
    for (const file of files) {
      const controller = new AbortController();
      const id = crypto.randomUUID();
      const entry: PendingUpload = {
        id,
        file,
        kind,
        progress: 0,
        cancel: () => controller.abort(),
      };
      setUploading((u) => [...u, entry]);
      void addAttachment(taskId, file, kind, {
        signal: controller.signal,
        onProgress: (fraction) =>
          setUploading((u) => u.map((e) => (e.id === id ? { ...e, progress: fraction } : e))),
      })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          reportError(err, `"${file.name}" could not be saved.`);
        })
        .finally(() => setUploading((u) => u.filter((e) => e.id !== id)));
    }
  }, []);

  return { uploading, addFiles };
}
