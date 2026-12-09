import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject, seedTask } from "../../test/helpers";
import { compareSortOrder } from "../../shared/utils/ordering";
import { createTag, deleteTag } from "../tagService";
import {
  archiveTasks,
  createTask,
  deleteTask,
  moveTask,
  restoreTask,
  setTaskTags,
  updateTask,
} from "../taskService";

describe("task lifecycle", () => {
  beforeEach(clearDatabase);

  it("creates tasks appended to the column with spaced sort orders", async () => {
    const project = await seedProject();
    const a = await createTask(project.id, "First", "backlog");
    const b = await createTask(project.id, "Second", "backlog");
    expect(compareSortOrder(a.sortOrder, b.sortOrder)).toBeLessThan(0);
    expect(a.status).toBe("backlog");
    expect(
      await db.taskActivities.where("taskId").equals(a.id).count(),
    ).toBeGreaterThanOrEqual(1);
  });

  it("rejects empty titles", async () => {
    const project = await seedProject();
    await expect(createTask(project.id, "   ")).rejects.toThrow(/title/i);
  });

  it("reorders within a column via target index", async () => {
    const project = await seedProject();
    const a = await createTask(project.id, "A", "ready");
    const b = await createTask(project.id, "B", "ready");
    const c = await createTask(project.id, "C", "ready");

    // Move C to the top.
    await moveTask(c.id, "ready", 0);
    const ordered = (
      await db.tasks.where("[projectId+status]").equals([project.id, "ready"]).toArray()
    )
      .sort((x, y) => compareSortOrder(x.sortOrder, y.sortOrder))
      .map((t) => t.title);
    expect(ordered).toEqual(["C", "A", "B"]);
    expect(a.id).toBeDefined();
    expect(b.id).toBeDefined();
  });

  it("allows non-adjacent moves like Backlog → Done and Done → Ready", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Jumping", "backlog");
    const { completed } = await moveTask(task.id, "done");
    expect(completed).toBe(true);
    expect((await db.tasks.get(task.id))!.completedAt).toBeDefined();
    await moveTask(task.id, "ready");
    expect((await db.tasks.get(task.id))!.status).toBe("ready");
  });

  it("updates fields and records priority and due date activity", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task");
    await updateTask(task.id, { priority: "critical", dueDate: "2026-08-10" });
    const updated = (await db.tasks.get(task.id))!;
    expect(updated.priority).toBe("critical");
    expect(updated.dueDate).toBe("2026-08-10");
    const types = (await db.taskActivities.where("taskId").equals(task.id).toArray()).map(
      (a) => a.type,
    );
    expect(types).toContain("priority_changed");
    expect(types).toContain("due_date_changed");
  });

  it("archives and restores tasks", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Done work", "ready");
    await moveTask(task.id, "done");
    await archiveTasks([task.id]);
    expect((await db.tasks.get(task.id))!.archivedAt).toBeDefined();

    await restoreTask(task.id);
    const restored = (await db.tasks.get(task.id))!;
    expect(restored.archivedAt).toBeUndefined();
    expect(restored.status).toBe("done");
  });

  it("archives from any column and restores back to that column", async () => {
    const project = await seedProject();
    const backlog = await seedTask(project.id, "In backlog", "backlog");
    const ready = await seedTask(project.id, "In ready", "ready");
    const focus = await seedTask(project.id, "In focus", "ready");
    await moveTask(focus.id, "focus");

    await archiveTasks([backlog.id, ready.id, focus.id]);
    for (const id of [backlog.id, ready.id, focus.id]) {
      expect((await db.tasks.get(id))!.archivedAt).toBeDefined();
    }
    // Archiving never fabricates a completion.
    expect((await db.tasks.get(focus.id))!.completedAt).toBeUndefined();

    await restoreTask(backlog.id);
    await restoreTask(ready.id);
    await restoreTask(focus.id);

    expect((await db.tasks.get(backlog.id))!.status).toBe("backlog");
    expect((await db.tasks.get(ready.id))!.status).toBe("ready");
    const restoredFocus = (await db.tasks.get(focus.id))!;
    expect(restoredFocus.status).toBe("focus");
    // Back in Focus but paused: the clock stopped at archive time and
    // only a deliberate resume restarts it.
    expect(restoredFocus.focusPaused).toBe(true);
    expect(
      await db.focusSessions
        .where("taskId")
        .equals(focus.id)
        .filter((s) => s.endedAt === undefined)
        .count(),
    ).toBe(0);
  });

  it("deleting a task removes sessions and activities", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");
    await moveTask(task.id, "done");

    await deleteTask(task.id);

    expect(await db.tasks.get(task.id)).toBeUndefined();
    expect(await db.focusSessions.where("taskId").equals(task.id).count()).toBe(0);
    expect(await db.taskActivities.where("taskId").equals(task.id).count()).toBe(0);
  });

  it("deleting a tag detaches it from tasks without deleting them", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Tagged");
    const tag = await createTag("Frontend");
    await setTaskTags(task.id, [tag.id]);
    expect((await db.tasks.get(task.id))!.tagIds).toEqual([tag.id]);

    await deleteTag(tag.id);

    const after = (await db.tasks.get(task.id))!;
    expect(after.tagIds).toEqual([]);
    expect(after.title).toBe("Tagged");
  });
});
