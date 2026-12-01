import { attachmentUrl } from "../../services/attachmentService";
import type { Attachment } from "../types";

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * Saves a stored attachment under its file name. The link points straight
 * at the file URL, so the browser streams it to disk - nothing is buffered
 * in page memory, whatever the size.
 */
export function downloadAttachment(attachment: Attachment): Promise<void> {
  const a = document.createElement("a");
  a.href = attachmentUrl(attachment.storageKey);
  a.download = attachment.name;
  a.click();
  return Promise.resolve();
}
