import { db } from "../db/database";
import type { Attachment } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { logActivity } from "./activity";

export interface StoredFile {
  storageKey: string;
}

export interface AttachmentStorage {
  save(storageKey: string, file: Blob): Promise<StoredFile>;
  get(storageKey: string): Promise<Blob>;
  delete(storageKey: string): Promise<void>;
}

/** Server-backed storage: file bytes live in object storage behind the API. */
class ApiStorage implements AttachmentStorage {
  async save(storageKey: string, file: Blob): Promise<StoredFile> {
    const res = await fetch(`/api/files/${encodeURIComponent(storageKey)}`, {
      method: "PUT",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!res.ok) throw new Error("The file could not be saved to the storage server.");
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

export async function ensureRoomFor(bytes: number): Promise<void> {
  const { availableBytes } = await storageSpace();
  // Leave headroom so a big attachment cannot take the browser to the brink.
  if (availableBytes !== undefined && bytes > availableBytes - 10_000_000) {
    throw new Error(
      "This attachment cannot be stored because your browser does not have enough available storage.",
    );
  }
}

export async function addAttachment(taskId: string, file: File): Promise<Attachment> {
  await ensureRoomFor(file.size);
  const task = await db.tasks.get(taskId);
  if (!task) throw new Error("This task no longer exists.");
  const storageKey = crypto.randomUUID();
  await attachmentStorage().save(storageKey, file);
  const attachment: Attachment = {
    id: crypto.randomUUID(),
    taskId,
    projectId: task.projectId,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    storageKey,
    createdAt: nowIso(),
  };
  try {
    await db.attachments.add(attachment);
  } catch (err) {
    await attachmentStorage().delete(storageKey);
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
  await db.attachments.delete(attachmentId);
  await logActivity(attachment.taskId, "attachment_removed", { name: attachment.name });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
