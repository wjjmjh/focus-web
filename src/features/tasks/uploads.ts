import { useCallback, useState } from "react";
import { addAttachment } from "../../services/attachmentService";
import type { AttachmentKind } from "../../shared/types";
import { reportError } from "../../store/uiStore";

/** A file in flight to storage, tagged with the section it was added from. */
export interface PendingUpload {
  file: File;
  kind: AttachmentKind;
  /** 0..1 upload progress (D08). */
  progress: number;
  cancel: () => void;
}

/**
 * Shared upload state (A7/D08): progress, cancellation, and error surfacing
 * for every surface that adds attachments to an existing task.
 */
export function useUploads() {
  const [uploading, setUploading] = useState<PendingUpload[]>([]);

  const addFiles = useCallback((taskId: string, files: File[], kind: AttachmentKind) => {
    for (const file of files) {
      const controller = new AbortController();
      const entry: PendingUpload = {
        file,
        kind,
        progress: 0,
        cancel: () => controller.abort(),
      };
      setUploading((u) => [...u, entry]);
      void addAttachment(taskId, file, kind, {
        signal: controller.signal,
        onProgress: (fraction) =>
          setUploading((u) => u.map((e) => (e === entry ? { ...e, progress: fraction } : e))),
      })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          reportError(err, `"${file.name}" could not be saved.`);
        })
        .finally(() => setUploading((u) => u.filter((e) => e !== entry)));
    }
  }, []);

  return { uploading, addFiles };
}
