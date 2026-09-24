import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, moveTask, updateTask } from "../taskService";
import { computeRangeInsights } from "../insights";
import { localDateOnly } from "../recurrence";

/**
 * Recurring tasks are ONE row for their whole life: completion records an
 * activity and rolls the same row back to Backlog with the next due date.
 * No spawning — offline devices cannot duplicate occurrences, and the
 * completion history lives in the activity log where insights count it.
 */
describe("recurring tasks", () => {
  beforeEach(clearDatabase);

  it("completing a recurring task rolls it forward instead of finishing it", async () => {
    const project = await seedProject();
    const today = localDateOnly(new Date());
    const task = await createTask(project.id, "Water plants", "ready", {
      dueDate: today,
      recurrence: { freq: "daily", interval: 1 },
    });

    const { task: after, completed } = await moveTask(task.id, "done");

    expect(completed).toBe(true); // the celebration still fires
    expect(after.status).toBe("backlog");
    expect(after.completedAt).toBeUndefined();
    expect(after.dueDate! > today).toBe(true);
    expect(after.recurrence).toEqual({ freq: "daily", interval: 1 });

    const completions = await db.taskActivities
      .filter((a) => a.taskId === task.id && a.type === "completed")
      .toArray();
    expect(completions).toHaveLength(1);
    expect(completions[0].metadata).toMatchObject({ recurring: true, occurrence: today });
  });

  it("a non-recurring task still parks in Done with completedAt", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "One-off", "ready");
    const { task: after, completed } = await moveTask(task.id, "done");
    expect(completed).toBe(true);
    expect(after.status).toBe("done");
    expect(after.completedAt).toBeDefined();
  });

  it("completing from Focus closes the running session", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Deep work", "focus", {
      recurrence: { freq: "weekly", interval: 1 },
    });
    expect(
      await db.focusSessions.filter((s) => s.taskId === task.id && s.endedAt === undefined).count(),
    ).toBe(1);
    const { task: after } = await moveTask(task.id, "done");
    expect(after.status).toBe("backlog");
    expect(
      await db.focusSessions.filter((s) => s.taskId === task.id && s.endedAt === undefined).count(),
    ).toBe(0);
  });

  it("creating or setting a recurrence anchors a missing due date to today", async () => {
    const project = await seedProject();
    const today = localDateOnly(new Date());
    const created = await createTask(project.id, "No date given", "backlog", {
      recurrence: { freq: "monthly", interval: 1 },
    });
    expect(created.dueDate).toBe(today);

    const plain = await createTask(project.id, "Later made recurring", "backlog");
    expect(plain.dueDate).toBeUndefined();
    await updateTask(plain.id, { recurrence: { freq: "weekly", interval: 2 } });
    const updated = (await db.tasks.get(plain.id))!;
    expect(updated.recurrence).toEqual({ freq: "weekly", interval: 2 });
    expect(updated.dueDate).toBe(today);

    await updateTask(plain.id, { recurrence: null });
    expect((await db.tasks.get(plain.id))!.recurrence).toBeUndefined();
  });

  it("insights count recurring completions from the activity log", async () => {
    const project = await seedProject();
    const task = await createTask(project.id, "Daily habit", "ready", {
      recurrence: { freq: "daily", interval: 1 },
    });
    await moveTask(task.id, "done"); // rolls forward, no completedAt
    const oneOff = await createTask(project.id, "One-off", "ready");
    await moveTask(oneOff.id, "done"); // parks in Done with completedAt

    const now = new Date();
    const start = new Date(now.getTime() - 86_400_000);
    const end = new Date(now.getTime() + 86_400_000);
    const insights = computeRangeInsights(
      {
        sessions: await db.focusSessions.toArray(),
        tasks: await db.tasks.toArray(),
        projects: await db.projects.toArray(),
        activities: await db.taskActivities.toArray(),
      },
      start,
      end,
      now,
    );
    // One from completedAt (the one-off) + one from the recurring activity.
    expect(insights.completedCount).toBe(2);
  });
});
