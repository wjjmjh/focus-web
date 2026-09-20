import { unzipSync, zipSync } from "fflate";
import { z } from "zod";
import { db } from "../db/database";
import type {
  Attachment,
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

export const SCHEMA_VERSION = 1;
export const APP_VERSION = "0.1.0";

const isoString = z.string().min(1);

const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().optional(),
  color: z.string().optional(),
  icon: z.string().optional(),
  tagIds: z.array(z.uuid()).optional(),
  tagClocks: z.record(z.string(), z.object({ a: z.number(), r: z.number().optional() })).optional(),
  descriptionCrdt: z
    .array(z.object({ p: z.string(), c: z.string(), d: z.literal(1).optional() }))
    .optional(),
  createdAt: isoString,
  updatedAt: isoString,
  archivedAt: isoString.optional(),
});

const taskSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  description: z.string().optional(),
  descriptionCrdt: z
    .array(z.object({ p: z.string(), c: z.string(), d: z.literal(1).optional() }))
    .optional(),
  status: z.enum(["backlog", "ready", "focus", "done"]),
  priority: z.enum(["none", "low", "medium", "high", "critical"]),
  dueDate: z.string().optional(),
  focusPaused: z.boolean().optional(),
  tagIds: z.array(z.uuid()),
  tagClocks: z.record(z.string(), z.object({ a: z.number(), r: z.number().optional() })).optional(),
  // Legacy exports carry numeric sort orders; startup migration converts.
  sortOrder: z.union([z.string(), z.number()]),
  createdAt: isoString,
  updatedAt: isoString,
  completedAt: isoString.optional(),
  archivedAt: isoString.optional(),
});

const tagSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  color: z.string().optional(),
  createdAt: isoString,
});

const focusSessionSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  projectId: z.uuid(),
  startedAt: isoString,
  endedAt: isoString.optional(),
  durationMs: z.number().nonnegative().optional(),
});

const activitySchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  type: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: isoString,
});

const attachmentSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  projectId: z.uuid(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number().nonnegative(),
  storageKey: z.string(),
  createdAt: isoString,
  kind: z.enum(["media", "file"]).optional(),
  thumbKey: z.string().optional(),
});

const settingRowSchema = z.object({ key: z.string(), value: z.unknown() });

const manifestSchema = z.object({
  schemaVersion: z.number(),
  exportedAt: isoString,
  applicationVersion: z.string(),
});

const dataSchema = z.object({
  projects: z.array(projectSchema),
  tasks: z.array(taskSchema),
  tags: z.array(tagSchema),
  focusSessions: z.array(focusSessionSchema),
  taskActivities: z.array(activitySchema),
  attachments: z.array(attachmentSchema),
  settings: z.array(settingRowSchema),
});

export type WorkspaceData = z.infer<typeof dataSchema>;

export async function exportWorkspace(): Promise<Blob> {
  const [projects, tasks, tags, focusSessions, taskActivities, attachments, settings] =
    await Promise.all([
      db.projects.toArray(),
      db.tasks.toArray(),
      db.tags.toArray(),
      db.focusSessions.toArray(),
      db.taskActivities.toArray(),
      db.attachments.toArray(),
      db.settings.toArray(),
    ]);

  const data: WorkspaceData = {
    projects,
    tasks,
    tags,
    focusSessions,
    taskActivities,
    attachments,
    settings,
  };
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: nowIso(),
    applicationVersion: APP_VERSION,
  };

  const files: Record<string, Uint8Array> = {
    "manifest.json": new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    "data.json": new TextEncoder().encode(JSON.stringify(data, null, 2)),
  };

  const storage = attachmentStorage();
  for (const attachment of attachments) {
    try {
      const blob = await storage.get(attachment.storageKey);
      files[`attachments/${attachment.storageKey}`] = new Uint8Array(await blob.arrayBuffer());
      if (attachment.thumbKey) {
        // Thumbnails are regenerable, so a missing one is not an error.
        await storage
          .get(attachment.thumbKey)
          .then(async (t) => {
            files[`attachments/${attachment.thumbKey}`] = new Uint8Array(await t.arrayBuffer());
          })
          .catch(() => undefined);
      }
    } catch {
      // Metadata without contents: still export the rest of the workspace.
      console.warn(`Attachment file missing during export: ${attachment.name}`);
    }
  }

  const zipped = zipSync(files);
  const bytes = new Uint8Array(zipped);
  return new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" });
}

export function exportFileName(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `focus-workspace-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`;
}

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

/** Validates the archive fully before anything is written. Throws readable errors. */
export async function validateWorkspaceArchive(file: Blob): Promise<ImportPreview> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  } catch {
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

  // Relationship integrity.
  const projectIds = new Set(data.projects.map((p) => p.id));
  const taskIds = new Set(data.tasks.map((t) => t.id));
  const tagIds = new Set(data.tags.map((t) => t.id));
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
  for (const session of data.focusSessions) {
    if (!taskIds.has(session.taskId)) {
      throw new Error("The backup is inconsistent: a focus session references a missing task.");
    }
  }

  const attachmentFiles: Record<string, Uint8Array> = {};
  for (const attachment of data.attachments) {
    if (!taskIds.has(attachment.taskId)) {
      throw new Error(
        `The backup is inconsistent: attachment "${attachment.name}" references a missing task.`,
      );
    }
    const bytes = entries[`attachments/${attachment.storageKey}`];
    if (!bytes) {
      throw new Error(`The backup is missing the file for attachment "${attachment.name}".`);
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

/**
 * Replaces the current workspace with the archive contents.
 * Call validateWorkspaceArchive first; this performs the destructive write.
 */
export async function importWorkspace(preview: ImportPreview): Promise<void> {
  const storage = attachmentStorage();

  // Remove current attachment files first (their metadata rows go with the table clear).
  const currentAttachments = await db.attachments.toArray();
  for (const a of currentAttachments) {
    await storage.delete(a.storageKey).catch(() => undefined);
    if (a.thumbKey) await storage.delete(a.thumbKey).catch(() => undefined);
  }

  await db.transaction(
    "rw",
    [
      db.projects,
      db.tasks,
      db.tags,
      db.focusSessions,
      db.taskActivities,
      db.attachments,
      db.settings,
    ],
    async () => {
      const d = preview.data;
      await Promise.all([
        db.projects.clear(),
        db.tasks.clear(),
        db.tags.clear(),
        db.focusSessions.clear(),
        db.taskActivities.clear(),
        db.attachments.clear(),
        db.settings.clear(),
      ]);
      await db.projects.bulkAdd(d.projects as Project[]);
      await db.tasks.bulkAdd(d.tasks as Task[]);
      await db.tags.bulkAdd(d.tags as Tag[]);
      await db.focusSessions.bulkAdd(d.focusSessions as FocusSession[]);
      await db.taskActivities.bulkAdd(d.taskActivities as TaskActivity[]);
      await db.attachments.bulkAdd(d.attachments as Attachment[]);
      await db.settings.bulkAdd(d.settings as SettingRow[]);
    },
  );

  for (const [storageKey, bytes] of Object.entries(preview.attachmentFiles)) {
    const copy = new Uint8Array(bytes);
    await storage.save(storageKey, new Blob([copy.buffer as ArrayBuffer]));
  }

  await runConsistencyCheck();
}
