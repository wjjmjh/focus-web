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

const OPFS_DIR = "attachments";

async function opfsDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR, { create: true });
}

class OpfsStorage implements AttachmentStorage {
  async save(storageKey: string, file: Blob): Promise<StoredFile> {
    const dir = await opfsDir();
    const handle = await dir.getFileHandle(storageKey, { create: true });
    const writable = await handle.createWritable();
    await writable.write(file);
    await writable.close();
    return { storageKey };
  }
  async get(storageKey: string): Promise<Blob> {
    const dir = await opfsDir();
    const handle = await dir.getFileHandle(storageKey);
    return handle.getFile();
  }
  async delete(storageKey: string): Promise<void> {
    const dir = await opfsDir();
    await dir.removeEntry(storageKey).catch(() => undefined);
  }
}

class IndexedDbStorage implements AttachmentStorage {
  async save(storageKey: string, file: Blob): Promise<StoredFile> {
    await db.fileBlobs.put({ storageKey, blob: file });
    return { storageKey };
  }
  async get(storageKey: string): Promise<Blob> {
    const row = await db.fileBlobs.get(storageKey);
    if (!row) throw new Error("The attachment file could not be found on this device.");
    return row.blob;
  }
  async delete(storageKey: string): Promise<void> {
    await db.fileBlobs.delete(storageKey);
  }
}

/** Server-backed storage: file bytes live in PostgreSQL behind the API. */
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

function opfsSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !!navigator.storage &&
    typeof navigator.storage.getDirectory === "function"
  );
}

function browserStorage(): AttachmentStorage {
  return opfsSupported() ? new OpfsStorage() : new IndexedDbStorage();
}

/**
 * Picks the backend once per session: the PostgreSQL-backed API when the
 * storage server is reachable, otherwise browser storage (OPFS/IndexedDB) so
 * the app still works fully offline / without the server.
 */
class AutoStorage implements AttachmentStorage {
  private backend?: Promise<AttachmentStorage>;

  private resolve(): Promise<AttachmentStorage> {
    if (!this.backend) {
      this.backend = (async () => {
        try {
          const res = await fetch("/api/health", { signal: AbortSignal.timeout(2000) });
          if (res.ok) return new ApiStorage();
        } catch {
          // Server absent or unreachable — stay fully local.
        }
        return browserStorage();
      })();
    }
    return this.backend;
  }

  async save(storageKey: string, file: Blob): Promise<StoredFile> {
    return (await this.resolve()).save(storageKey, file);
  }
  async get(storageKey: string): Promise<Blob> {
    const backend = await this.resolve();
    try {
      return await backend.get(storageKey);
    } catch (err) {
      // Files saved before the server existed still live in browser storage.
      if (backend instanceof ApiStorage) return browserStorage().get(storageKey);
      throw err;
    }
  }
  async delete(storageKey: string): Promise<void> {
    const backend = await this.resolve();
    await backend.delete(storageKey);
    if (backend instanceof ApiStorage) {
      await browserStorage().delete(storageKey).catch(() => undefined);
    }
  }
}

let storageInstance: AttachmentStorage | undefined;

export function attachmentStorage(): AttachmentStorage {
  if (!storageInstance) {
    storageInstance = new AutoStorage();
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
