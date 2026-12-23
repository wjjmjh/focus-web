import { db } from "../db/database";
import type { Attachment, AttachmentKind } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { logActivity } from "./activity";
import { getCurrentUser } from "./sync/index";
import { makeThumbnail } from "./thumbnails";

export interface StoredFile {
  storageKey: string;
}

export interface UploadOptions {
  /** Upload progress as a 0..1 fraction (D08). */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface AttachmentStorage {
  save(storageKey: string, file: Blob, opts?: UploadOptions): Promise<StoredFile>;
  get(storageKey: string): Promise<Blob>;
  delete(storageKey: string): Promise<void>;
}

/**
 * Direct URL of a stored object. Media elements and download links point
 * here so the browser streams (with Range requests for seeking) and caches
 * the bytes itself - nothing is pulled into JS memory as a Blob.
 *
 * The account fragment makes the browser's HTTP cache account-scoped
 * (R08): responses are cached for a year, and without it a signed-in
 * successor on the same profile could be served the previous account's
 * bytes for an identical key (e.g. the same backup imported into two
 * accounts). The server validates the fragment against the session.
 */
export function attachmentUrl(storageKey: string): string {
  const acct = getCurrentUser()?.id ?? "anon";
  return `/api/files/${encodeURIComponent(storageKey)}?acct=${encodeURIComponent(acct)}`;
}

/** No byte has moved for this long mid-upload: the connection is dead. */
const UPLOAD_STALL_MS = 120_000;
/** Body fully sent; the server must answer within this window. */
const RESPONSE_DEADLINE_MS = 60_000;

/** Test seam: lets the watchdog be exercised against a scripted XHR. */
export let createUploadXhr = (): XMLHttpRequest => new XMLHttpRequest();
export function setCreateUploadXhr(factory: (() => XMLHttpRequest) | undefined): void {
  createUploadXhr = factory ?? (() => new XMLHttpRequest());
}

/** Server-backed storage: file bytes live in object storage behind the API. */
class ApiStorage implements AttachmentStorage {
  // XHR instead of fetch: it is the only way to observe UPLOAD progress,
  // which large files need for an honest UI (D08).
  save(storageKey: string, file: Blob, opts?: UploadOptions): Promise<StoredFile> {
    return new Promise((resolve, reject) => {
      const xhr = createUploadXhr();
      // Watchdog, NOT a flat timeout (a flat limit would kill legitimately
      // slow huge uploads): while bytes flow every progress event re-arms
      // it, and once the body is fully handed over the server gets a fixed
      // window to answer. 100% progress only means "handed to the network
      // stack" - without this, a request lost between browser and server
      // (dead keep-alive, dropped proxy connection) spins forever.
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let watchdogError: string | undefined;
      const arm = (ms: number, message: string) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          watchdogError = message;
          xhr.abort();
        }, ms);
      };
      const disarm = () => clearTimeout(watchdog);
      xhr.open("PUT", `/api/files/${encodeURIComponent(storageKey)}`);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.upload.onprogress = (e) => {
        arm(UPLOAD_STALL_MS, "the upload stalled");
        if (e.lengthComputable) opts?.onProgress?.(e.loaded / e.total);
      };
      xhr.upload.onload = () => arm(RESPONSE_DEADLINE_MS, "the storage server did not respond");
      xhr.onload = () => {
        disarm();
        if (xhr.status >= 200 && xhr.status < 300) {
          opts?.onProgress?.(1);
          resolve({ storageKey });
          return;
        }
        let detail: string | undefined;
        try {
          detail = (JSON.parse(xhr.responseText) as { error?: string }).error;
        } catch {
          detail = undefined;
        }
        reject(
          new Error(
            detail
              ? `The storage server rejected the file: ${detail}.`
              : "The file could not be saved to the storage server.",
          ),
        );
      };
      xhr.onerror = () => {
        disarm();
        reject(new Error("The file could not be saved to the storage server."));
      };
      xhr.onabort = () => {
        disarm();
        // A watchdog abort is a FAILURE the user must see and can retry; only
        // a user-initiated cancel is the silent AbortError path.
        if (watchdogError !== undefined) {
          reject(new Error(`The file could not be saved: ${watchdogError}. Please try again.`));
          return;
        }
        reject(new DOMException("Upload cancelled.", "AbortError"));
      };
      opts?.signal?.addEventListener("abort", () => xhr.abort());
      arm(UPLOAD_STALL_MS, "the upload could not start");
      xhr.send(file);
    });
  }
  async get(storageKey: string): Promise<Blob> {
    const res = await fetch(attachmentUrl(storageKey));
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

/** The backend API is the only file store. */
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
 * Media (gallery) vs. file (list): an explicit `kind` - chosen by which
 * section the user added it to - wins; otherwise images and videos are media.
 */
export function isMediaAttachment(a: { mimeType: string; kind?: AttachmentKind }): boolean {
  return a.kind ? a.kind === "media" : isMediaType(a.mimeType);
}

/**
 * Thumbnails render one at a time (bounded decode memory) and strictly
 * after the upload completes - a slow preview never delays the visible
 * attachment (D07).
 */
let thumbnailChain: Promise<void> = Promise.resolve();
export function scheduleThumbnail(attachmentId: string, storageKey: string, file: File): void {
  thumbnailChain = thumbnailChain
    .then(async () => {
      const thumb = await makeThumbnail(file);
      if (!thumb) return;
      const thumbKey = `${storageKey}.thumb`;
      await attachmentStorage().save(thumbKey, thumb);
      // The record may be gone by now (fast delete): only attach the thumb
      // to a still-existing attachment.
      const updated = await db.attachments.update(attachmentId, { thumbKey });
      if (updated === 0) await attachmentStorage().delete(thumbKey).catch(() => undefined);
    })
    .catch(() => undefined);
}

export async function addAttachment(
  taskId: string,
  file: File,
  kind?: AttachmentKind,
  opts?: UploadOptions,
): Promise<Attachment> {
  const task = await db.tasks.get(taskId);
  if (!task) throw new Error("This task no longer exists.");
  const storageKey = crypto.randomUUID();
  const storage = attachmentStorage();
  await storage.save(storageKey, file, opts);
  // A long upload can outlive its task: re-check before creating metadata
  // so a deleted task never gains a dangling attachment (D02).
  if (!(await db.tasks.get(taskId))) {
    await storage.delete(storageKey).catch(() => undefined);
    throw new Error("This task no longer exists.");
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
  };
  try {
    await db.attachments.add(attachment);
  } catch (err) {
    await storage.delete(storageKey);
    throw err;
  }
  await logActivity(taskId, "attachment_added", { name: file.name });
  scheduleThumbnail(attachment.id, storageKey, file);
  return attachment;
}

export async function getAttachmentBlob(attachment: Attachment): Promise<Blob> {
  return attachmentStorage().get(attachment.storageKey);
}

export async function deleteAttachment(attachmentId: string): Promise<void> {
  const attachment = await db.attachments.get(attachmentId);
  if (!attachment) return;
  // Only the record is deleted here. When the tombstone syncs, the server
  // queues the object bytes for deferred cleanup with a 24h grace period -
  // an idempotent, retryable path with no client-side partial-failure
  // window (D01).
  await db.attachments.delete(attachmentId);
  await logActivity(attachment.taskId, "attachment_removed", { name: attachment.name });
}

/**
 * A file whose bytes already live in storage but whose metadata row does
 * not exist yet. The comment composer uploads on pick (honest progress,
 * cancellable) and only creates rows when the comment is posted; a staged
 * file that is never posted is discarded byte-side only.
 */
export interface StagedUpload {
  storageKey: string;
  file: File;
}

export async function uploadStaged(file: File, opts?: UploadOptions): Promise<StagedUpload> {
  const storageKey = crypto.randomUUID();
  await attachmentStorage().save(storageKey, file, opts);
  return { storageKey, file };
}

/** Deletes the bytes of a staged file that will never become a row. */
export function discardStaged(staged: StagedUpload): void {
  void attachmentStorage()
    .delete(staged.storageKey)
    .catch(() => undefined);
}

/** The metadata row for a staged file; the caller persists it. */
export function stagedAttachmentRow(
  staged: StagedUpload,
  task: { id: string; projectId: string },
  commentId: string,
): Attachment {
  return {
    id: crypto.randomUUID(),
    taskId: task.id,
    projectId: task.projectId,
    name: staged.file.name,
    mimeType: staged.file.type || "application/octet-stream",
    size: staged.file.size,
    storageKey: staged.storageKey,
    createdAt: nowIso(),
    commentId,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
