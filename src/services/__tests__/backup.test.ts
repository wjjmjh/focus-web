import { zipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject, seedTask } from "../../test/helpers";
import {
  addAttachment,
  attachmentStorage,
  setAttachmentStorage,
  type AttachmentStorage,
} from "../attachmentService";
import {
  exportWorkspace,
  importWorkspace,
  validateWorkspaceArchive,
} from "../backupService";
import { moveTask, updateTask } from "../taskService";

function makeFile(name: string, content: string): File {
  return new File([content], name, { type: "text/plain" });
}

/**
 * fake-indexeddb cannot structured-clone jsdom Blobs, so backup tests use an
 * in-memory AttachmentStorage. Real browsers store Blobs in IndexedDB/OPFS.
 */
class MemoryStorage implements AttachmentStorage {
  files = new Map<string, Blob>();
  async save(storageKey: string, file: Blob) {
    this.files.set(storageKey, file);
    return { storageKey };
  }
  async get(storageKey: string) {
    const blob = this.files.get(storageKey);
    if (!blob) throw new Error("The attachment file could not be found on this device.");
    return blob;
  }
  async delete(storageKey: string) {
    this.files.delete(storageKey);
  }
}

describe("workspace backup", () => {
  beforeEach(async () => {
    await clearDatabase();
    setAttachmentStorage(new MemoryStorage());
  });

  it("round-trips the entire workspace including attachments and focus history", async () => {
    const project = await seedProject("Roundtrip");
    const task = await seedTask(project.id, "Task with everything", "ready");
    await updateTask(task.id, { priority: "high", description: "Details" });
    await moveTask(task.id, "focus");
    await moveTask(task.id, "done");
    await addAttachment(task.id, makeFile("notes.txt", "hello attachment"));

    const blob = await exportWorkspace();
    const preview = await validateWorkspaceArchive(blob);
    expect(preview.summary.projects).toBe(1);
    expect(preview.summary.tasks).toBe(1);
    expect(preview.summary.attachments).toBe(1);

    await clearDatabase();
    expect(await db.tasks.count()).toBe(0);

    await importWorkspace(preview);

    expect(await db.projects.count()).toBe(1);
    const restored = (await db.tasks.toArray())[0];
    expect(restored.title).toBe("Task with everything");
    expect(restored.priority).toBe("high");
    expect(restored.status).toBe("done");
    expect(await db.focusSessions.count()).toBe(1);
    const attachment = (await db.attachments.toArray())[0];
    expect(attachment.name).toBe("notes.txt");
    const blob2 = await attachmentStorage().get(attachment.storageKey);
    expect(await blob2.text()).toBe("hello attachment");
  });

  it("rejects a file that is not a zip archive", async () => {
    await expect(validateWorkspaceArchive(new Blob(["not a zip"]))).rejects.toThrow(
      /not a valid workspace backup/i,
    );
  });

  it("rejects an archive missing required files", async () => {
    const zipped = zipSync({ "other.json": new TextEncoder().encode("{}") });
    const bytes = new Uint8Array(zipped);
    await expect(
      validateWorkspaceArchive(new Blob([bytes.buffer as ArrayBuffer])),
    ).rejects.toThrow(/missing required backup files/i);
  });

  it("rejects a backup from a newer schema version", async () => {
    const manifest = JSON.stringify({
      schemaVersion: 999,
      exportedAt: new Date().toISOString(),
      applicationVersion: "9.9.9",
    });
    const data = JSON.stringify({
      projects: [],
      tasks: [],
      tags: [],
      focusSessions: [],
      taskActivities: [],
      attachments: [],
      settings: [],
    });
    const zipped = zipSync({
      "manifest.json": new TextEncoder().encode(manifest),
      "data.json": new TextEncoder().encode(data),
    });
    const bytes = new Uint8Array(zipped);
    await expect(
      validateWorkspaceArchive(new Blob([bytes.buffer as ArrayBuffer])),
    ).rejects.toThrow(/newer version/i);
  });

  it("rejects an archive whose attachment file is missing", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task");
    await addAttachment(task.id, makeFile("gone.txt", "data"));
    const blob = await exportWorkspace();

    // Rebuild the zip without the attachment file.
    const { unzipSync } = await import("fflate");
    const entries = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const withoutAttachment: Record<string, Uint8Array> = {};
    for (const [name, bytes] of Object.entries(entries)) {
      if (!name.startsWith("attachments/")) withoutAttachment[name] = bytes;
    }
    const zipped = zipSync(withoutAttachment);
    const bytes = new Uint8Array(zipped);
    await expect(
      validateWorkspaceArchive(new Blob([bytes.buffer as ArrayBuffer])),
    ).rejects.toThrow(/missing the file for attachment/i);
  });

  it("rejects data with broken relationships", async () => {
    const manifest = JSON.stringify({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      applicationVersion: "0.1.0",
    });
    const data = JSON.stringify({
      projects: [],
      tasks: [
        {
          id: crypto.randomUUID(),
          projectId: crypto.randomUUID(), // no such project
          title: "Orphan",
          status: "backlog",
          priority: "none",
          tagIds: [],
          sortOrder: 1000,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      tags: [],
      focusSessions: [],
      taskActivities: [],
      attachments: [],
      settings: [],
    });
    const zipped = zipSync({
      "manifest.json": new TextEncoder().encode(manifest),
      "data.json": new TextEncoder().encode(data),
    });
    const bytes = new Uint8Array(zipped);
    await expect(
      validateWorkspaceArchive(new Blob([bytes.buffer as ArrayBuffer])),
    ).rejects.toThrow(/references a missing project/i);
  });
});
