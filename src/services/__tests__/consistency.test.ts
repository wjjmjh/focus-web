import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, focusedTasks, openSessions, seedProject, seedTask } from "../../test/helpers";
import { runConsistencyCheck } from "../consistencyCheck";
import { moveTask } from "../taskService";

describe("startup consistency check", () => {
  beforeEach(clearDatabase);

  it("keeps healthy running focus sessions untouched (refresh survival)", async () => {
    const project = await seedProject();
    const a = await seedTask(project.id, "A", "ready");
    const b = await seedTask(project.id, "B", "ready");
    await moveTask(a.id, "focus");
    await moveTask(b.id, "focus");
    const before = await openSessions();

    const repairs = await runConsistencyCheck();

    expect(repairs).toHaveLength(0);
    const after = await openSessions();
    expect(after).toHaveLength(2);
    expect(after.map((s) => s.id).sort()).toEqual(before.map((s) => s.id).sort());
  });

  it("closes duplicate open sessions for one task, keeping the newest", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");
    await db.focusSessions.add({
      id: crypto.randomUUID(),
      taskId: task.id,
      projectId: project.id,
      startedAt: new Date(Date.now() - 9999_000).toISOString(),
    });

    const repairs = await runConsistencyCheck();

    expect(repairs.length).toBeGreaterThan(0);
    expect(await openSessions()).toHaveLength(1);
  });

  it("leaves several focused tasks alone - multi-focus is valid", async () => {
    const project = await seedProject();
    const a = await seedTask(project.id, "A", "ready");
    const b = await seedTask(project.id, "B", "ready");
    await moveTask(a.id, "focus");
    await moveTask(b.id, "focus");

    const repairs = await runConsistencyCheck();

    expect(repairs).toHaveLength(0);
    expect(await focusedTasks()).toHaveLength(2);
    expect(await openSessions()).toHaveLength(2);
  });

  it("closes an open session whose task is not focused", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await db.focusSessions.add({
      id: crypto.randomUUID(),
      taskId: task.id,
      projectId: project.id,
      startedAt: new Date().toISOString(),
    });

    await runConsistencyCheck();

    expect(await openSessions()).toHaveLength(0);
  });

  it("reopens a session for a focused task that lost its session", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await db.tasks.update(task.id, { status: "focus" });

    await runConsistencyCheck();

    const open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0].taskId).toBe(task.id);
  });

  it("pauses archived tasks still marked as running in focus", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");
    await db.tasks.update(task.id, { archivedAt: new Date().toISOString() });

    await runConsistencyCheck();

    const repaired = (await db.tasks.get(task.id))!;
    expect(repaired.status).toBe("focus");
    expect(repaired.focusPaused).toBe(true);
    expect(repaired.completedAt).toBeUndefined();
    expect(await openSessions()).toHaveLength(0);
  });

  it("backfills completedAt on done tasks", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "done");
    await db.tasks.update(task.id, { completedAt: undefined });

    await runConsistencyCheck();

    expect((await db.tasks.get(task.id))!.completedAt).toBeDefined();
  });
});
