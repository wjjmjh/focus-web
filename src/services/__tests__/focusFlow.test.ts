import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import {
  clearDatabase,
  focusedTasks,
  openSessions,
  seedProject,
  seedTask,
} from "../../test/helpers";
import { getCurrentFocuses, totalFocusTimeMs } from "../focusService";
import { archiveTasks, createTask, moveTask } from "../taskService";

describe("focus behaviour", () => {
  beforeEach(clearDatabase);

  it("starts a session when a task moves Ready → Focus", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Build authentication", "ready");

    await moveTask(task.id, "focus");

    const open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0].taskId).toBe(task.id);
    expect(open[0].projectId).toBe(project.id);
    expect(open[0].endedAt).toBeUndefined();
    expect((await db.tasks.get(task.id))!.status).toBe("focus");
  });

  it("stops the session when a task moves Focus → Ready", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");

    await moveTask(task.id, "ready");

    expect(await openSessions()).toHaveLength(0);
    const sessions = await db.focusSessions.where("taskId").equals(task.id).toArray();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].endedAt).toBeDefined();
    expect(sessions[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it("stops the session and sets completedAt when Focus → Done", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");

    const { completed } = await moveTask(task.id, "done");

    expect(completed).toBe(true);
    expect(await openSessions()).toHaveLength(0);
    const done = (await db.tasks.get(task.id))!;
    expect(done.status).toBe("done");
    expect(done.completedAt).toBeDefined();
  });

  it("clears completedAt when a task moves back out of Done", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "done");
    await moveTask(task.id, "ready");
    const reopened = (await db.tasks.get(task.id))!;
    expect(reopened.completedAt).toBeUndefined();
  });

  it("supports many focused tasks at once, each with its own running session - across projects", async () => {
    const projectA = await seedProject("Project A");
    const projectB = await seedProject("Project B");
    const first = await seedTask(projectA.id, "Build authentication", "ready");
    const second = await seedTask(projectB.id, "Write proposal", "ready");

    await moveTask(first.id, "focus");
    await moveTask(second.id, "focus");

    const focused = await focusedTasks();
    expect(focused.map((t) => t.id).sort()).toEqual([first.id, second.id].sort());

    const open = await openSessions();
    expect(open).toHaveLength(2);
    expect(open.map((s) => s.taskId).sort()).toEqual([first.id, second.id].sort());
  });

  it("keeps exactly one open session per focused task across repeated moves", async () => {
    const project = await seedProject();
    const tasks = await Promise.all(
      ["a", "b", "c"].map((t) => seedTask(project.id, t, "ready")),
    );
    for (const t of [...tasks, ...tasks]) {
      await moveTask(t.id, "focus");
    }
    expect(await focusedTasks()).toHaveLength(3);
    const open = await openSessions();
    expect(open).toHaveLength(3);
    expect(new Set(open.map((s) => s.taskId)).size).toBe(3);
  });

  it("stopping one focused task leaves the others running", async () => {
    const project = await seedProject();
    const a = await seedTask(project.id, "A", "ready");
    const b = await seedTask(project.id, "B", "ready");
    await moveTask(a.id, "focus");
    await moveTask(b.id, "focus");

    await moveTask(a.id, "ready");

    const open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0].taskId).toBe(b.id);
    expect((await db.tasks.get(b.id))!.status).toBe("focus");
  });

  it("creating a task directly in Focus opens a session without touching other focused tasks", async () => {
    const project = await seedProject();
    const existing = await seedTask(project.id, "Existing", "ready");
    await moveTask(existing.id, "focus");

    const created = await createTask(project.id, "Direct to focus", "focus");

    const focused = await focusedTasks();
    expect(focused.map((t) => t.id).sort()).toEqual([created.id, existing.id].sort());
    expect(await openSessions()).toHaveLength(2);
  });

  it("archiving a focused task closes its session and parks it paused in Focus", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    await moveTask(task.id, "focus");

    await archiveTasks([task.id]);

    expect(await openSessions()).toHaveLength(0);
    const archived = (await db.tasks.get(task.id))!;
    expect(archived.archivedAt).toBeDefined();
    expect(archived.status).toBe("focus");
    expect(archived.focusPaused).toBe(true);
    expect(archived.completedAt).toBeUndefined();
  });

  it("getCurrentFocuses returns every focused task with its running session", async () => {
    const project = await seedProject();
    const a = await seedTask(project.id, "A", "ready");
    const b = await seedTask(project.id, "B", "ready");
    await moveTask(a.id, "focus");
    await moveTask(b.id, "focus");

    const current = await getCurrentFocuses();
    expect(current).toHaveLength(2);
    expect(current.map((c) => c.task.id).sort()).toEqual([a.id, b.id].sort());
    for (const c of current) {
      expect(c.session.endedAt).toBeUndefined();
      expect(c.session.taskId).toBe(c.task.id);
    }
  });

  it("totals completed and running session time", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Task", "ready");
    const past = new Date(Date.now() - 3600_000).toISOString();
    const pastEnd = new Date(Date.now() - 1800_000).toISOString();
    await db.focusSessions.add({
      id: crypto.randomUUID(),
      taskId: task.id,
      projectId: project.id,
      startedAt: past,
      endedAt: pastEnd,
      durationMs: 1800_000,
    });
    await moveTask(task.id, "focus");
    const total = await totalFocusTimeMs(task.id);
    expect(total).toBeGreaterThanOrEqual(1800_000);
    expect(total).toBeLessThan(1900_000);
  });
});
