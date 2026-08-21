import { db } from "../db/database";
import type { Attachment, AttachmentKind } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { logActivity } from "./activity";
import { makeThumbnail } from "./thumbnails";

export interface StoredFile {
  storageKey: string;
}

export interface AttachmentStorage {
  save(storageKey: string, file: Blob): Promise<StoredFile>;
  get(storageKey: string): Promise<Blob>;
  delete(storageKey: string): Promise<void>;
}

/**
 * Direct URL of a stored object. Media elements and download links point
 * here so the browser streams (with Range requests for seeking) and caches
 * the bytes itself — nothing is pulled into JS memory as a Blob.
 */
export function attachmentUrl(storageKey: string): string {
  return `/api/files/${encodeURIComponent(storageKey)}`;
}

/** Server-backed storage: file bytes live in object storage behind the API. */
class ApiStorage implements AttachmentStorage {
  async save(storageKey: string, file: Blob): Promise<StoredFile> {
    const res = await fetch(`/api/files/${encodeURIComponent(storageKey)}`, {
      method: "PUT",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) {
      const detail = await res
        .json()
        .then((j: { error?: string }) => j.error)
        .catch(() => undefined);
      throw new Error(
        detail
          ? `The storage server rejected the file: ${detail}.`
          : "The file could not be saved to the storage server.",
      );
    }
    return { storageKey };
  }
  async get(storageKey: string): Promise<Blob> {
    const res = await fetch(`/api/files/${encodeURIComponent(storageKey)}`);
    if (!res.ok) {
      throw new Error("The attachment file could not be found on the storage server.");
    }
    return res.blob();
  }
  async delete(storageKey: string): Promise<void> {
    const res = await fetch(`/api/files/${encodeURIComponent(storageKey)}`, {
      method: "DELETE",
    });
    if (!res.ok && res.status !== 404) {
      throw new Error("The file could not be deleted from the storage server.");
    }
  }
}

let storageInstance: AttachmentStorage | undefined;

/** The backend API is the only file store — there is no browser fallback. */
export function attachmentStorage(): AttachmentStorage {
  if (!storageInstance) {
    storageInstance = new ApiStorage();
  }
  return storageInstance;
}

/** Test / import seam. */
export function setAttachmentStorage(storage: AttachmentStorage | undefined): void {
  storageInstance = storage;
}

export interface StorageSpace {
  usageBytes?: number;
  quotaBytes?: number;
  availableBytes?: number;
}

export async function storageSpace(): Promise<StorageSpace> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) return {};
  const { usage, quota } = await navigator.storage.estimate();
  return {
    usageBytes: usage,
    quotaBytes: quota,
    availableBytes: usage !== undefined && quota !== undefined ? quota - usage : undefined,
  };
}

export function isMediaType(mimeType: string | undefined): boolean {
  return !!mimeType && (mimeType.startsWith("image/") || mimeType.startsWith("video/"));
}

/**
 * Media (gallery) vs. file (list): an explicit `kind` — chosen by which
 * section the user added it to — wins; otherwise images and videos are media.
 */
export function isMediaAttachment(a: { mimeType: string; kind?: AttachmentKind }): boolean {
  return a.kind ? a.kind === "media" : isMediaType(a.mimeType);
}

export async function addAttachment(
  taskId: string,
  file: File,
  kind?: AttachmentKind,
): Promise<Attachment> {
  const task = await db.tasks.get(taskId);
  if (!task) throw new Error("This task no longer exists.");
  const storageKey = crypto.randomUUID();
  const storage = attachmentStorage();
  // The thumbnail renders locally while the original uploads, so it costs
  // no extra wall-clock time; it is optional and never blocks the upload.
  const [, thumb] = await Promise.all([storage.save(storageKey, file), makeThumbnail(file)]);
  let thumbKey: string | undefined;
  if (thumb) {
    thumbKey = `${storageKey}.thumb`;
    try {
      await storage.save(thumbKey, thumb);
    } catch {
      thumbKey = undefined;
    }
  }
  const attachment: Attachment = {
    id: crypto.randomUUID(),
    taskId,
    projectId: task.projectId,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    storageKey,
    createdAt: nowIso(),
    ...(kind ? { kind } : {}),
    ...(thumbKey ? { thumbKey } : {}),
  };
  try {
    await db.attachments.add(attachment);
  } catch (err) {
    await storage.delete(storageKey);
    if (thumbKey) await storage.delete(thumbKey).catch(() => undefined);
    throw err;
  }
  await logActivity(taskId, "attachment_added", { name: file.name });
  return attachment;
}

export async function getAttachmentBlob(attachment: Attachment): Promise<Blob> {
  return attachmentStorage().get(attachment.storageKey);
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  const attachment = await db.attachments.get(attachmentId);
  if (!attachment) return;
  await attachmentStorage().delete(attachment.storageKey);
  if (attachment.thumbKey) {
    await attachmentStorage()
      .delete(attachment.thumbKey)
      .catch(() => undefined);
  }
  await db.attachments.delete(attachmentId);
  await logActivity(attachment.taskId, "attachment_removed", { name: attachment.name });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
