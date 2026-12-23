import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject, seedTask } from "../../test/helpers";
import {
  setAttachmentStorage,
  uploadStaged,
  type AttachmentStorage,
} from "../attachmentService";
import { addComment, deleteComment, updateCommentText } from "../commentService";
import { deleteTask } from "../taskService";

function makeFile(name: string, content: string, type = "text/plain"): File {
  return new File([content], name, { type });
}

/** fake-indexeddb cannot structured-clone jsdom Blobs; bytes live here. */
class MemoryStorage implements AttachmentStorage {
  files = new Map<string, Blob>();
  async save(storageKey: string, file: Blob) {
    this.files.set(storageKey, file);
    return { storageKey };
  }
  async get(storageKey: string) {
    const blob = this.files.get(storageKey);
    if (!blob) throw new Error("missing");
    return blob;
  }
  async delete(storageKey: string) {
    this.files.delete(storageKey);
  }
}

describe("task comments", () => {
  let storage: MemoryStorage;
  beforeEach(async () => {
    await clearDatabase();
    storage = new MemoryStorage();
    setAttachmentStorage(storage);
  });

  it("posts a comment that carries the task's project and an activity entry", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Discussed task");

    const comment = await addComment(task.id, "First note");
    const stored = await db.comments.get(comment.id);
    expect(stored?.text).toBe("First note");
    expect(stored?.taskId).toBe(task.id);
    expect(stored?.projectId).toBe(project.id);
    expect(stored?.editedAt).toBeUndefined();

    const activity = await db.taskActivities.where("taskId").equals(task.id).toArray();
    expect(activity.some((a) => a.type === "comment_added")).toBe(true);
  });

  it("staged files become attachment rows owned by the comment", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "With files");

    const staged = [
      await uploadStaged(makeFile("shot.png", "img-bytes", "image/png")),
      await uploadStaged(makeFile("spec.pdf", "pdf-bytes", "application/pdf")),
    ];
    const comment = await addComment(task.id, "see attached", staged);

    const rows = await db.attachments.where("commentId").equals(comment.id).toArray();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.taskId).toBe(task.id);
      expect(row.projectId).toBe(project.id);
      expect(storage.files.has(row.storageKey)).toBe(true);
    }
  });

  it("editing replaces the text and marks the comment edited", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Edit me");
    const comment = await addComment(task.id, "tpyo");

    await updateCommentText(comment.id, "typo, fixed");
    const stored = await db.comments.get(comment.id);
    expect(stored?.text).toBe("typo, fixed");
    expect(stored?.editedAt).toBeDefined();
  });

  it("deleting a comment removes its attachment rows but not the task's own", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Mixed files");
    const staged = [await uploadStaged(makeFile("c.txt", "comment file"))];
    const comment = await addComment(task.id, "with file", staged);
    // A task-level attachment must survive the comment's deletion.
    const { addAttachment } = await import("../attachmentService");
    const taskFile = await addAttachment(task.id, makeFile("t.txt", "task file"));

    await deleteComment(comment.id);

    expect(await db.comments.get(comment.id)).toBeUndefined();
    expect(await db.attachments.where("commentId").equals(comment.id).count()).toBe(0);
    expect(await db.attachments.get(taskFile.id)).toBeDefined();
    const activity = await db.taskActivities.where("taskId").equals(task.id).toArray();
    expect(activity.some((a) => a.type === "comment_removed")).toBe(true);
  });

  it("deleting the task cascades to its comments and their files", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Doomed");
    const staged = [await uploadStaged(makeFile("gone.txt", "bytes"))];
    await addComment(task.id, "soon gone", staged);

    await deleteTask(task.id);

    expect(await db.comments.where("taskId").equals(task.id).count()).toBe(0);
    expect(await db.attachments.where("taskId").equals(task.id).count()).toBe(0);
  });

  it("posting onto a deleted task refuses instead of writing an orphan", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Ephemeral");
    await deleteTask(task.id);
    await expect(addComment(task.id, "too late")).rejects.toThrow(
      "This task no longer exists.",
    );
    expect(await db.comments.count()).toBe(0);
  });

  it("comments round-trip through a workspace backup", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Archived talk");
    const staged = [await uploadStaged(makeFile("kept.txt", "keep me"))];
    const comment = await addComment(task.id, "survives backup", staged);

    const { exportWorkspace, validateWorkspaceArchive, importWorkspace } = await import(
      "../backupService"
    );
    const blob = await exportWorkspace();
    const preview = await validateWorkspaceArchive(blob);

    await clearDatabase();
    storage.files.clear();
    await importWorkspace(preview);

    const restored = await db.comments.get(comment.id);
    expect(restored?.text).toBe("survives backup");
    const files = await db.attachments.where("commentId").equals(comment.id).toArray();
    expect(files).toHaveLength(1);
    expect(storage.files.has(files[0].storageKey)).toBe(true);
  });
});
