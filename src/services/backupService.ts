import { z } from "zod";
import { db } from "../db/database";
import type {
  Attachment,
  Comment,
  FocusSession,
  Project,
  SettingRow,
  Tag,
  Task,
  TaskActivity,
} from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { attachmentStorage } from "./attachmentService";
import { runConsistencyCheck } from "./consistencyCheck";
import { getActiveUserId, markServerOrigin } from "./sync/outbox";
import { withSyncSuspended } from "./sync/index";
import { resetSyncProgress, saveGeneration, scheduleCatchUp } from "./sync/remote";
import { syncDisabled } from "./sync/outbox";

export const SCHEMA_VERSION = 2;
export const APP_VERSION = "1.0.0";

/** Bounds against archive bombs (D04): checked before allocation. */
const MAX_ARCHIVE_ENTRIES = 100_000;
const MAX_TOTAL_BYTES = 8 * 1024 ** 3;

/* ------------------------------------------------------------ zip seam */

type FileMap = Record<string, Uint8Array>;

/**
 * Compression runs off the UI thread (fflate spawns workers) whenever the
 * environment has workers; tests and odd embedders fall back to sync (D04).
 */
async function zipFiles(files: FileMap): Promise<Uint8Array> {
  const fflate = await import("fflate");
  if (typeof Worker === "undefined") return fflate.zipSync(files);
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      fflate.zip(files, (err, data) => (err ? reject(err) : resolve(data)));
    });
  } catch {
    // A blocked worker (restrictive CSP, exotic embedder) must degrade to
    // the synchronous path, never leave the export hanging (R09).
    return fflate.zipSync(files);
  }
}

async function unzipArchive(bytes: Uint8Array): Promise<FileMap> {
  // Bound the compressed input before any inflation starts; the per-entry
  // budget below then bounds what inflation may produce.
  if (bytes.byteLength > 1024 ** 3) {
    throw new Error("This archive is larger than the supported backup size.");
  }
  const fflate = await import("fflate");
  const guard: FileMap = {};
  let total = 0;
  const check = (entries: FileMap) => {
    const names = Object.keys(entries);
    if (names.length > MAX_ARCHIVE_ENTRIES) {
      throw new Error("This archive contains too many files to be a workspace backup.");
    }
    for (const name of names) {
      total += entries[name].byteLength;
      if (total > MAX_TOTAL_BYTES) {
        throw new Error("This archive expands beyond the supported backup size.");
      }
      guard[name] = entries[name];
    }
    return guard;
  };
  if (typeof Worker === "undefined") return check(fflate.unzipSync(bytes));
  try {
    return await new Promise<FileMap>((resolve, reject) => {
      fflate.unzip(bytes, (err, data) => {
        if (err) return reject(err);
        try {
          resolve(check(data));
        } catch (e) {
          reject(e);
        }
      });
    });
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("This archive")) throw err;
    // Worker unavailable (CSP): synchronous fallback (R09).
    return check(fflate.unzipSync(bytes));
  }
}

/** undefined where WebCrypto is unavailable (some test environments). */
async function sha256Hex(bytes: Uint8Array): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
  try {
    // Copy through this realm's ArrayBuffer: some environments (jsdom over
    // Node WebCrypto) reject buffers created in another realm.
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    const digest = await crypto.subtle.digest("SHA-256", copy);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------- schemas */

const isoString = z
  .string()
  .min(1)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: "not a valid timestamp" });

const storageKeyString = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,200}$/, "unsafe storage key");

const tagClockSchema = z.record(
  z.string(),
  z.object({ a: z.number().finite(), r: z.number().finite().optional() }),
);
const crdtSchema = z.array(z.object({ p: z.string(), c: z.string(), d: z.literal(1).optional() }));

const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().optional(),
  color: z.string().optional(),
  icon: z.string().optional(),
  tagIds: z.array(z.uuid()).optional(),
  tagClocks: tagClockSchema.optional(),
  descriptionCrdt: crdtSchema.optional(),
  sortOrder: z.string().optional(),
  createdAt: isoString,
  updatedAt: isoString,
  archivedAt: isoString.optional(),
});

const taskSchema = z.object({
  // Not z.uuid(): series occurrences carry deterministic
  // "<templateId>:<date>" ids.
  id: z.string().min(1),
  projectId: z.uuid(),
  title: z.string(),
  description: z.string().optional(),
  descriptionCrdt: crdtSchema.optional(),
  status: z.enum(["backlog", "ready", "focus", "done"]),
  priority: z.enum(["none", "low", "medium", "high", "critical"]),
  difficulty: z.enum(["easy", "medium", "hard", "brutal", "boss"]).optional(),
  dueDate: z.string().optional(),
  focusPaused: z.boolean().optional(),
  recurrence: z
    .object({
      freq: z.enum(["daily", "weekly", "monthly"]),
      interval: z.number().int().min(1).max(365),
    })
    .optional(),
  recurringSourceId: z.string().min(1).optional(),
  recurrenceSpawnedThrough: z.string().optional(),
  recurrencePausedUntil: z.string().optional(),
  tagIds: z.array(z.uuid()),
  tagClocks: tagClockSchema.optional(),
  // Legacy exports carry numeric sort orders; startup migration converts.
  sortOrder: z.union([z.string(), z.number()]),
  createdAt: isoString,
  updatedAt: isoString,
  completedAt: isoString.optional(),
  archivedAt: isoString.optional(),
});

const tagSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  color: z.string().optional(),
  createdAt: isoString,
});

const focusSessionSchema = z.object({
  id: z.uuid(),
  taskId: z.string().min(1),
  projectId: z.uuid(),
  startedAt: isoString,
  endedAt: isoString.optional(),
  durationMs: z.number().nonnegative().optional(),
});

const activitySchema = z.object({
  id: z.uuid(),
  taskId: z.string().min(1),
  type: z.string().max(100),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: isoString,
});

const attachmentSchema = z.object({
  id: z.uuid(),
  taskId: z.string().min(1),
  projectId: z.uuid(),
  name: z.string(),
  mimeType: z.string().max(200),
  size: z.number().nonnegative(),
  storageKey: storageKeyString,
  createdAt: isoString,
  kind: z.enum(["media", "file"]).optional(),
  thumbKey: storageKeyString.optional(),
  commentId: z.uuid().optional(),
});

const commentSchema = z.object({
  id: z.uuid(),
  taskId: z.string().min(1),
  projectId: z.uuid(),
  authorId: z.string().optional(),
  authorName: z.string().optional(),
  text: z.string(),
  createdAt: isoString,
  editedAt: isoString.optional(),
});

const settingRowSchema = z.object({ key: z.string(), value: z.unknown() });

const manifestSchema = z.object({
  schemaVersion: z.number(),
  exportedAt: isoString,
  applicationVersion: z.string(),
  /** sha-256 per archived file (v1.0.0+); absent in older archives. */
  checksums: z.record(z.string(), z.string()).optional(),
});

const dataSchema = z.object({
  projects: z.array(projectSchema),
  tasks: z.array(taskSchema),
  tags: z.array(tagSchema),
  focusSessions: z.array(focusSessionSchema),
  taskActivities: z.array(activitySchema),
  attachments: z.array(attachmentSchema),
  // Absent in schema-version-1 archives.
  comments: z.array(commentSchema).default([]),
  settings: z.array(settingRowSchema),
});

export type WorkspaceData = z.infer<typeof dataSchema>;

/* -------------------------------------------------------------- export */

export interface BackupProgress {
  stage: "reading" | "files" | "compressing" | "verifying" | "uploading" | "restoring";
  done: number;
  total: number;
}

/**
 * Builds a complete, verified backup (F07): metadata is read in one
 * transaction so concurrent edits cannot produce an inconsistent archive; a
 * missing attachment file fails the export (a "backup" that cannot restore
 * must never look successful); the finished archive is re-validated before
 * it is handed back.
 */
export async function exportWorkspace(
  onProgress?: (p: BackupProgress) => void,
): Promise<Blob> {
  onProgress?.({ stage: "reading", done: 0, total: 1 });
  const data: WorkspaceData = await db.transaction(
    "r",
    [
      db.projects,
      db.tasks,
      db.tags,
      db.focusSessions,
      db.taskActivities,
      db.attachments,
      db.comments,
      db.settings,
    ],
    async () => ({
      projects: await db.projects.toArray(),
      tasks: await db.tasks.toArray(),
      tags: await db.tags.toArray(),
      focusSessions: await db.focusSessions.toArray(),
      taskActivities: await db.taskActivities.toArray(),
      attachments: await db.attachments.toArray(),
      comments: await db.comments.toArray(),
      settings: (await db.settings.toArray()) as SettingRow[],
    }),
  );

  const storage = attachmentStorage();
  const files: FileMap = {};
  const checksums: Record<string, string> = {};
  const missing: string[] = [];
  let done = 0;
  for (const attachment of data.attachments) {
    onProgress?.({ stage: "files", done: done++, total: data.attachments.length });
    try {
      const blob = await storage.get(attachment.storageKey);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      files[`attachments/${attachment.storageKey}`] = bytes;
      const digest = await sha256Hex(bytes);
      if (digest) checksums[attachment.storageKey] = digest;
    } catch {
      missing.push(attachment.name);
      continue;
    }
    if (attachment.thumbKey) {
      // Thumbnails are regenerable; missing ones are simply not archived.
      await storage
        .get(attachment.thumbKey)
        .then(async (t) => {
          const bytes = new Uint8Array(await t.arrayBuffer());
          files[`attachments/${attachment.thumbKey}`] = bytes;
          const digest = await sha256Hex(bytes);
          if (digest) checksums[attachment.thumbKey!] = digest;
        })
        .catch(() => undefined);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `The backup was not created: ${missing.length} attachment file(s) could not be read ` +
        `(${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}). `
        + "Remove or repair these attachments, then export again.",
    );
  }

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: nowIso(),
    applicationVersion: APP_VERSION,
    checksums,
  };
  files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  files["data.json"] = new TextEncoder().encode(JSON.stringify(data, null, 2));

  onProgress?.({ stage: "compressing", done: 0, total: 1 });
  const zipped = await zipFiles(files);
  const bytes = new Uint8Array(zipped);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" });

  // Self-check: only an archive that this same code accepts for import may
  // be reported as a successful backup.
  onProgress?.({ stage: "verifying", done: 0, total: 1 });
  await validateWorkspaceArchive(blob);
  return blob;
}

export function exportFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `focus-workspace-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
}

/* ------------------------------------------------------------ validate */

export interface ImportPreview {
  data: WorkspaceData;
  attachmentFiles: Record<string, Uint8Array>;
  summary: {
    projects: number;
    tasks: number;
    attachments: number;
    focusSessions: number;
  };
}

function assertUniqueIds(kind: string, ids: string[]): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`The backup is inconsistent: duplicate ${kind} id ${id}.`);
    }
    seen.add(id);
  }
}

/** Validates the archive fully before anything is written. Throws readable errors. */
export async function validateWorkspaceArchive(file: Blob): Promise<ImportPreview> {
  let entries: FileMap;
  try {
    entries = await unzipArchive(new Uint8Array(await file.arrayBuffer()));
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("This archive")) throw err;
    throw new Error("This file is not a valid workspace backup archive.");
  }

  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  if (!entries["manifest.json"] || !entries["data.json"]) {
    throw new Error("This archive is missing required backup files (manifest.json, data.json).");
  }

  let manifest: unknown;
  let rawData: unknown;
  try {
    manifest = JSON.parse(decode(entries["manifest.json"]));
    rawData = JSON.parse(decode(entries["data.json"]));
  } catch {
    throw new Error("The backup archive contains invalid JSON and cannot be imported.");
  }

  const parsedManifest = manifestSchema.safeParse(manifest);
  if (!parsedManifest.success) {
    throw new Error("The backup manifest is invalid.");
  }
  if (parsedManifest.data.schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      "This backup was created by a newer version of the application. Update the application, then import again.",
    );
  }

  const parsedData = dataSchema.safeParse(rawData);
  if (!parsedData.success) {
    throw new Error("The backup data does not match the expected format and cannot be imported.");
  }
  const data = parsedData.data;

  // Identity and relationship integrity (D03).
  assertUniqueIds("project", data.projects.map((p) => p.id));
  assertUniqueIds("task", data.tasks.map((t) => t.id));
  assertUniqueIds("tag", data.tags.map((t) => t.id));
  assertUniqueIds("session", data.focusSessions.map((s) => s.id));
  assertUniqueIds("activity", data.taskActivities.map((a) => a.id));
  assertUniqueIds("attachment", data.attachments.map((a) => a.id));
  assertUniqueIds("comment", data.comments.map((c) => c.id));

  const projectIds = new Set(data.projects.map((p) => p.id));
  const tagIds = new Set(data.tags.map((t) => t.id));
  const taskById = new Map(data.tasks.map((t) => [t.id, t]));
  for (const task of data.tasks) {
    if (!projectIds.has(task.projectId)) {
      throw new Error(
        `The backup is inconsistent: task "${task.title}" references a missing project.`,
      );
    }
    for (const tagId of task.tagIds) {
      if (!tagIds.has(tagId)) {
        throw new Error(
          `The backup is inconsistent: task "${task.title}" references a missing tag.`,
        );
      }
    }
  }
  for (const project of data.projects) {
    for (const tagId of project.tagIds ?? []) {
      if (!tagIds.has(tagId)) {
        throw new Error(
          `The backup is inconsistent: project "${project.name}" references a missing tag.`,
        );
      }
    }
  }
  for (const session of data.focusSessions) {
    const task = taskById.get(session.taskId);
    if (!task) {
      throw new Error("The backup is inconsistent: a focus session references a missing task.");
    }
    if (task.projectId !== session.projectId) {
      throw new Error("The backup is inconsistent: a focus session disagrees with its task's project.");
    }
  }
  for (const activity of data.taskActivities) {
    if (!taskById.has(activity.taskId)) {
      throw new Error("The backup is inconsistent: an activity references a missing task.");
    }
  }
  const commentIds = new Set(data.comments.map((c) => c.id));
  for (const comment of data.comments) {
    const task = taskById.get(comment.taskId);
    if (!task) {
      throw new Error("The backup is inconsistent: a comment references a missing task.");
    }
    if (task.projectId !== comment.projectId) {
      throw new Error("The backup is inconsistent: a comment disagrees with its task's project.");
    }
  }

  const checksums = parsedManifest.data.checksums;
  const attachmentFiles: Record<string, Uint8Array> = {};
  for (const attachment of data.attachments) {
    const task = taskById.get(attachment.taskId);
    if (!task) {
      throw new Error(
        `The backup is inconsistent: attachment "${attachment.name}" references a missing task.`,
      );
    }
    if (attachment.commentId !== undefined && !commentIds.has(attachment.commentId)) {
      throw new Error(
        `The backup is inconsistent: attachment "${attachment.name}" references a missing comment.`,
      );
    }
    if (task.projectId !== attachment.projectId) {
      throw new Error(
        `The backup is inconsistent: attachment "${attachment.name}" disagrees with its task's project.`,
      );
    }
    const bytes = entries[`attachments/${attachment.storageKey}`];
    if (!bytes) {
      throw new Error(`The backup is missing the file for attachment "${attachment.name}".`);
    }
    if (checksums?.[attachment.storageKey]) {
      const digest = await sha256Hex(bytes);
      if (digest !== undefined && digest !== checksums[attachment.storageKey]) {
        throw new Error(
          `The backup file for attachment "${attachment.name}" is corrupted (checksum mismatch).`,
        );
      }
    }
    attachmentFiles[attachment.storageKey] = bytes;
    if (attachment.thumbKey) {
      const thumb = entries[`attachments/${attachment.thumbKey}`];
      if (thumb) attachmentFiles[attachment.thumbKey] = thumb;
      else delete attachment.thumbKey; // tiles fall back to the original
    }
  }

  return {
    data,
    attachmentFiles,
    summary: {
      projects: data.projects.length,
      tasks: data.tasks.length,
      attachments: data.attachments.length,
      focusSessions: data.focusSessions.length,
    },
  };
}

/* -------------------------------------------------------------- restore */

function mimeFor(preview: ImportPreview, storageKey: string): string {
  for (const a of preview.data.attachments) {
    if (a.storageKey === storageKey) return a.mimeType || "application/octet-stream";
    if (a.thumbKey === storageKey) return "image/webp";
  }
  return "application/octet-stream";
}

/**
 * Server-staged restore (F06): file objects upload first (idempotent -
 * existing keys are no-ops), then one atomic server call replaces the
 * workspace and bumps the sync generation so every device re-snapshots.
 * Nothing existing is touched until the server has verified the complete
 * dataset; a failure at any step leaves the previous workspace intact.
 */
export async function restoreWorkspace(
  preview: ImportPreview,
  onProgress?: (p: BackupProgress) => void,
): Promise<void> {
  if (syncDisabled()) {
    // Test/e2e escape hatch: no server, replace locally.
    await importWorkspaceLocally(preview);
    return;
  }
  // The whole restore runs with dispatch excluded (exclusive flush lock,
  // shared across tabs): no push can interleave with the wipe or the local
  // replacement, and no queue row can slip between them (R06).
  await withSyncSuspended(async () => {
    const storage = attachmentStorage();
    const keys = Object.keys(preview.attachmentFiles);
    const checksums: Record<string, string> = {};
    let done = 0;
    for (const [storageKey, bytes] of Object.entries(preview.attachmentFiles)) {
      onProgress?.({ stage: "uploading", done: done++, total: keys.length });
      const copy = new Uint8Array(bytes);
      const digest = await sha256Hex(copy);
      if (digest) checksums[storageKey] = digest;
      // The original MIME type rides along so previews and downloads behave
      // identically after restore (D05).
      await storage.save(
        storageKey,
        new Blob([copy.buffer as ArrayBuffer], { type: mimeFor(preview, storageKey) }),
      );
    }

    onProgress?.({ stage: "restoring", done: 0, total: 1 });
    const d = preview.data;
    // Durable activation identity (T03): persisted BEFORE the request and
    // bound to this archive's fingerprint. A retry after a lost response -
    // even after a reload - reuses the same id, so the server confirms the
    // one activation instead of wiping the workspace again. A DIFFERENT
    // archive gets a fresh id.
    const fingerprint = await restoreFingerprint(preview);
    const opId = claimRestoreOpId(getActiveUserId(), fingerprint);
    const res = await fetch("/api/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tables: {
          projects: d.projects,
          tasks: d.tasks,
          tags: d.tags,
          focusSessions: d.focusSessions,
          taskActivities: d.taskActivities,
          attachments: d.attachments,
          comments: d.comments,
          settings: d.settings,
        },
        files: keys,
        checksums,
        opId,
      }),
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) {
      if (res.status >= 400 && res.status < 500) {
        // Definite rejection: this activation will never happen - a later
        // attempt is a NEW restore, not a retry of this one.
        clearRestoreOpId(getActiveUserId());
      }
      const detail = await res
        .json()
        .then((j: { error?: string }) => j.error)
        .catch(() => undefined);
      throw new Error(detail ?? "The server rejected the restore.");
    }
    const { generation } = (await res.json()) as { generation: number };
    clearRestoreOpId(getActiveUserId());

    // The server holds the new workspace; adopt it locally. Pre-restore
    // queued work refers to the replaced workspace and is dropped with it -
    // deliberately, the user just chose the archive as the truth.
    const userId = getActiveUserId();
    await db.transaction("rw", [db._outbox, db._inflight], async () => {
      await db._outbox.where("userId").equals(userId).delete();
      await db._inflight.delete(userId);
    });
    await importWorkspaceLocally(preview);
    if (userId) {
      saveGeneration(userId, generation);
      // Deliberate rewind, awaited: the catch-up below must see cursor 0
      // so it snapshots and adopts the restored server versions (AA01).
      await resetSyncProgress(userId, 0);
    }
  });
  await scheduleCatchUp();
}

/** Local-table replace shared by the staged restore and the no-sync path. */
export async function importWorkspaceLocally(preview: ImportPreview): Promise<void> {
  await db.transaction(
    "rw",
    [
      db.projects,
      db.tasks,
      db.tags,
      db.focusSessions,
      db.taskActivities,
      db.attachments,
      db.comments,
      db.settings,
    ],
    async (trans) => {
      markServerOrigin(trans);
      const d = preview.data;
      await Promise.all([
        db.projects.clear(),
        db.tasks.clear(),
        db.tags.clear(),
        db.focusSessions.clear(),
        db.taskActivities.clear(),
        db.attachments.clear(),
        db.comments.clear(),
        db.settings.clear(),
      ]);
      await db.projects.bulkAdd(d.projects as Project[]);
      await db.tasks.bulkAdd(d.tasks as Task[]);
      await db.tags.bulkAdd(d.tags as Tag[]);
      await db.focusSessions.bulkAdd(d.focusSessions as FocusSession[]);
      await db.taskActivities.bulkAdd(d.taskActivities as TaskActivity[]);
      await db.attachments.bulkAdd(d.attachments as Attachment[]);
      await db.comments.bulkAdd(d.comments as Comment[]);
      await db.settings.bulkAdd(d.settings as SettingRow[]);
    },
  );
  await runConsistencyCheck();
}

/**
 * Local-only import used by tests and the no-sync mode. The interactive
 * flow goes through restoreWorkspace, which stages everything server-side.
 */
export async function importWorkspace(preview: ImportPreview): Promise<void> {
  const storage = attachmentStorage();
  await importWorkspaceLocally(preview);
  for (const [storageKey, bytes] of Object.entries(preview.attachmentFiles)) {
    const copy = new Uint8Array(bytes);
    await storage.save(
      storageKey,
      new Blob([copy.buffer as ArrayBuffer], { type: mimeFor(preview, storageKey) }),
    );
  }
}

/* ---------------------------------------------- restore identity (T03) */

function restoreOpKey(userId: string): string {
  return `focus:restore-op:${userId}`;
}

async function restoreFingerprint(preview: ImportPreview): Promise<string> {
  const d = preview.data;
  const summary = JSON.stringify({
    p: d.projects.map((r) => r.id),
    t: d.tasks.map((r) => [r.id, r.updatedAt]),
    a: d.attachments.map((r) => r.id),
    c: d.comments.map((r) => r.id),
    s: d.focusSessions.length,
    files: Object.keys(preview.attachmentFiles).sort(),
  });
  const digest = await sha256Hex(new TextEncoder().encode(summary));
  return digest ?? summary.slice(0, 512);
}

/** Reuses the stored id when retrying the SAME archive; otherwise fresh. */
function claimRestoreOpId(userId: string, fingerprint: string): string {
  try {
    const raw = localStorage.getItem(restoreOpKey(userId));
    if (raw) {
      const stored = JSON.parse(raw) as { opId: string; fingerprint: string };
      if (stored.fingerprint === fingerprint) return stored.opId;
    }
  } catch {
    // Fall through to a fresh id.
  }
  const opId = crypto.randomUUID();
  try {
    localStorage.setItem(restoreOpKey(userId), JSON.stringify({ opId, fingerprint }));
  } catch {
    // Without storage the retry loses idempotency across reloads only.
  }
  return opId;
}

function clearRestoreOpId(userId: string): void {
  try {
    localStorage.removeItem(restoreOpKey(userId));
  } catch {
    // Nothing to clear.
  }
}
