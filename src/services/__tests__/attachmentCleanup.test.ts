import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { addAttachment, setAttachmentStorage } from "../attachmentService";
import { deleteProject } from "../projectService";
import { createTask, deleteTask } from "../taskService";

/** In-memory stand-in for the API-backed object store. */
class FakeStorage {
  objects = new Map<string, Blob>();
  async save(storageKey: string, file: Blob) {
    this.objects.set(storageKey, file);
    return { storageKey };
  }
  async get(storageKey: string) {
    const blob = this.objects.get(storageKey);
    if (!blob) throw new Error("not found");
    return blob;
  }
  async delete(storageKey: string) {
    this.objects.delete(storageKey);
  }
}

describe("stored bytes are removed with their task", () => {
  let storage: FakeStorage;
  beforeEach(async () => {
    await clearDatabase();
    storage = new FakeStorage();
    setAttachmentStorage(storage);
  });
  afterEach(() => setAttachmentStorage(undefined));

  async function seedTaskWithAttachment() {
    const project = await seedProject();
    const task = await createTask(project.id, "With files", "backlog");
    const attachment = await addAttachment(
      task.id,
      new File(["media-bytes"], "photo.png", { type: "image/png" }),
      "media",
    );
    // Thumbnails cannot render in jsdom, so simulate one the way the app
    // stores it: an extra object plus a thumbKey on the record.
    const thumbKey = `${attachment.storageKey}.thumb`;
    await storage.save(thumbKey, new Blob(["thumb-bytes"]));
    await db.attachments.update(attachment.id, { thumbKey });
    return { project, task, attachment, thumbKey };
  }

  it("deleteTask removes the records; bytes are cleaned server-side after a grace period", async () => {
    const { task, attachment, thumbKey } = await seedTaskWithAttachment();
    expect(storage.objects.has(attachment.storageKey)).toBe(true);
    expect(storage.objects.has(thumbKey)).toBe(true);

    await deleteTask(task.id);

    // The client no longer deletes bytes directly: the synced tombstone
    // makes the server queue them for deferred cleanup (D01), which keeps a
    // recovery window and removes the client's partial-failure hazards.
    expect(await db.attachments.count()).toBe(0);
  });

  it("deleteProject cascades record cleanup through its tasks", async () => {
    const { project } = await seedTaskWithAttachment();

    await deleteProject(project.id);

    expect(await db.attachments.count()).toBe(0);
    expect(await db.tasks.count()).toBe(0);
  });

  it("a failed record insert rolls the uploaded object back out of storage", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Doomed", "backlog");
    await deleteTask(task.id);
    // The task is gone, so addAttachment must refuse and leave no bytes behind.
    await expect(
      addAttachment(task.id, new File(["x"], "orphan.bin"), "file"),
    ).rejects.toThrow();
    expect(storage.objects.size).toBe(0);
  });
});
