import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, openSessions, seedProject, seedTask } from "../../test/helpers";
import { pauseFocus, resetFocusTime, resumeFocus, totalFocusTimeMs } from "../focusService";
import { runConsistencyCheck } from "../consistencyCheck";
import { moveTask } from "../taskService";

describe("pause / resume focus", () => {
  beforeEach(clearDatabase);

  it("pause closes the session but keeps the task focused", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");

    await pauseFocus(task.id);

    expect(await openSessions()).toHaveLength(0);
    const paused = (await db.tasks.get(task.id))!;
    expect(paused.status).toBe("focus");
    expect(paused.focusPaused).toBe(true);
  });

  it("resume opens a fresh session and clears the paused flag", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await pauseFocus(task.id);

    await resumeFocus(task.id);

    const open = await openSessions();
    expect(open).toHaveLength(1);
    expect(open[0].taskId).toBe(task.id);
    expect((await db.tasks.get(task.id))!.focusPaused).toBe(false);
  });

  it("pausing is idempotent and resume never double-opens", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await pauseFocus(task.id);
    await pauseFocus(task.id);
    await resumeFocus(task.id);
    await resumeFocus(task.id);
    expect(await openSessions()).toHaveLength(1);
  });

  it("pause has no effect outside the Focus column", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await pauseFocus(task.id);
    expect((await db.tasks.get(task.id))!.focusPaused).toBeUndefined();
  });

  it("moving a paused task out of Focus clears the paused flag", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await pauseFocus(task.id);

    await moveTask(task.id, "done");
    expect((await db.tasks.get(task.id))!.focusPaused).toBe(false);

    await moveTask(task.id, "focus");
    expect(await openSessions()).toHaveLength(1);
    expect((await db.tasks.get(task.id))!.focusPaused).toBe(false);
  });

  it("consistency check leaves a paused focus alone and closes stray sessions on it", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await pauseFocus(task.id);

    // Paused with no session: no repair should reopen one.
    await runConsistencyCheck();
    expect(await openSessions()).toHaveLength(0);
    expect((await db.tasks.get(task.id))!.focusPaused).toBe(true);

    // A stray open session on a paused task gets closed.
    await db.focusSessions.add({
      id: crypto.randomUUID(),
      taskId: task.id,
      projectId: project.id,
      startedAt: new Date().toISOString(),
    });
    const repairs = await runConsistencyCheck();
    expect(repairs.some((r) => r.includes("paused"))).toBe(true);
    expect(await openSessions()).toHaveLength(0);
  });
});

describe("resetFocusTime", () => {
  beforeEach(clearDatabase);

  it("deletes all history and restarts the timer for a running focus", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await moveTask(task.id, "ready");
    await moveTask(task.id, "focus");
    expect(await db.focusSessions.where("taskId").equals(task.id).count()).toBe(2);

    await resetFocusTime(task.id);

    const open = await openSessions();
    expect(open).toHaveLength(1);
    expect(await db.focusSessions.where("taskId").equals(task.id).count()).toBe(1);
  });

  it("leaves no sessions for a non-focused task", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await moveTask(task.id, "done");

    await resetFocusTime(task.id);

    expect(await db.focusSessions.where("taskId").equals(task.id).count()).toBe(0);
    expect(await totalFocusTimeMs(task.id)).toBe(0);
  });

  it("keeps a paused focus paused with zero time", async () => {
    const project = await seedProject();
    const task = await seedTask(project.id, "Deep work", "ready");
    await moveTask(task.id, "focus");
    await pauseFocus(task.id);

    await resetFocusTime(task.id);

    expect(await openSessions()).toHaveLength(0);
    expect((await db.tasks.get(task.id))!.focusPaused).toBe(true);
    expect(await totalFocusTimeMs(task.id)).toBe(0);
  });
});
