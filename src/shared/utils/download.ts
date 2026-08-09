import { getAttachmentBlob } from "../../services/attachmentService";
import type { Attachment } from "../types";

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Fetches a stored attachment's bytes and saves them under its file name. */
export async function downloadAttachment(attachment: Attachment): Promise<void> {
  const blob = await getAttachmentBlob(attachment);
  downloadBlob(
    new Blob([blob], { type: attachment.mimeType || "application/octet-stream" }),
    attachment.name,
  );
}
