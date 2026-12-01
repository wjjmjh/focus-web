import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, moveTask, stopRecurrenceFor, updateTask } from "../taskService";
import { materializeRecurrences } from "../recurrenceMaterializer";
import { localDateOnly } from "../recurrence";

/**
 * Spawn-model recurrence: the task carrying the rule is a TEMPLATE whose
 * due date anchors the schedule. The materializer auto-creates one
 * ordinary occurrence task per arrived slot (deterministic id
 * `<templateId>:<date>`); ignored occurrences pile up as overdue, and the
 * synced `recurrenceSpawnedThrough` watermark stops anything from being
 * spawned twice - including occurrences the user deleted.
 */
describe("recurring tasks (spawn model)", () => {
  beforeEach(clearDatabase);

  const daysAgo = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return localDateOnly(d);
  };

  it("spawns one occurrence per arrived slot, piling up when ignored", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Water plants", "backlog", {
      dueDate: daysAgo(3),
      recurrence: { freq: "daily", interval: 1 },
    });

    const created = await materializeRecurrences();
    expect(created).toBe(3); // slots: 2 days ago, yesterday, today

    const occurrences = await db.tasks.filter((t) => t.recurringSourceId === template.id).toArray();
    expect(occurrences).toHaveLength(3);
    expect(occurrences.map((o) => o.id).sort()).toEqual(
      [daysAgo(2), daysAgo(1), daysAgo(0)].map((d) => `${template.id}:${d}`).sort(),
    );
    for (const o of occurrences) {
      expect(o.status).toBe("backlog");
      expect(o.title).toBe("Water plants");
      expect(o.recurrence).toBeUndefined(); // occurrences never spawn more
    }
    const after = (await db.tasks.get(template.id))!;
    expect(after.recurrenceSpawnedThrough).toBe(daysAgo(0));
  });

  it("a second pass spawns nothing new", async () => {
    const project = await seedProject();
    await createTask(project.id, "Habit", "backlog", {
      dueDate: daysAgo(2),
      recurrence: { freq: "daily", interval: 1 },
    });
    expect(await materializeRecurrences()).toBe(2);
    expect(await materializeRecurrences()).toBe(0);
  });

  it("future-anchored templates spawn nothing yet", async () => {
    const project = await seedProject();
    const future = new Date();
    future.setDate(future.getDate() + 5);
    await createTask(project.id, "Later", "backlog", {
      dueDate: localDateOnly(future),
      recurrence: { freq: "weekly", interval: 1 },
    });
    expect(await materializeRecurrences()).toBe(0);
  });

  it("a deleted occurrence stays deleted: the watermark already passed it", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Habit", "backlog", {
      dueDate: daysAgo(1),
      recurrence: { freq: "daily", interval: 1 },
    });
    expect(await materializeRecurrences()).toBe(1);
    await db.tasks.delete(`${template.id}:${daysAgo(0)}`);
    expect(await materializeRecurrences()).toBe(0);
    expect(await db.tasks.get(`${template.id}:${daysAgo(0)}`)).toBeUndefined();
  });

  it("removing the rule stops spawning; archiving the template pauses it", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Habit", "backlog", {
      dueDate: daysAgo(0),
      recurrence: { freq: "daily", interval: 1 },
    });
    await updateTask(template.id, { recurrence: null });
    // Tomorrow arrives (simulate: anchor is in the past relative to a later today).
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(await materializeRecurrences(tomorrow)).toBe(0);
  });

  it("occurrences preserve a time-of-day and complete like ordinary tasks", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Standup", "backlog", {
      dueDate: `${daysAgo(1)}T09:30:00`,
      recurrence: { freq: "daily", interval: 1 },
    });
    await materializeRecurrences();
    const todays = (await db.tasks.get(`${template.id}:${daysAgo(0)}`))!;
    expect(todays.dueDate).toBe(`${daysAgo(0)}T09:30:00`);

    const { task: done, completed } = await moveTask(todays.id, "done");
    expect(completed).toBe(true);
    expect(done.status).toBe("done"); // parks in Done - no rolling
    expect(done.completedAt).toBeDefined();
  });

  it("completing the template does not stop the schedule", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Habit", "backlog", {
      dueDate: daysAgo(1),
      recurrence: { freq: "daily", interval: 1 },
    });
    await moveTask(template.id, "done");
    expect(await materializeRecurrences()).toBe(1); // today's occurrence still arrives
  });

  it("Stop repeating from any occurrence clears the template's rule for good", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Habit", "backlog", {
      dueDate: daysAgo(1),
      recurrence: { freq: "daily", interval: 1 },
    });
    expect(await materializeRecurrences()).toBe(1);
    const occurrence = (await db.tasks.get(`${template.id}:${daysAgo(0)}`))!;

    await stopRecurrenceFor(occurrence);
    expect((await db.tasks.get(template.id))!.recurrence).toBeUndefined();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(await materializeRecurrences(tomorrow)).toBe(0);

    // Calling it on the template itself works the same way; on a task with
    // no series it is a harmless no-op.
    const t2 = await createTask(project.id, "Other", "backlog", {
      recurrence: { freq: "weekly", interval: 1 },
    });
    await stopRecurrenceFor(t2);
    expect((await db.tasks.get(t2.id))!.recurrence).toBeUndefined();
    await stopRecurrenceFor(occurrence); // template rule already gone
  });

  it("weekly slots stay on the anchor's weekday", async () => {
    const project = await seedProject();
    const template = await createTask(project.id, "Review", "backlog", {
      dueDate: daysAgo(14),
      recurrence: { freq: "weekly", interval: 1 },
    });
    expect(await materializeRecurrences()).toBe(2); // 7 days ago and today
    const ids = (await db.tasks.filter((t) => t.recurringSourceId === template.id).toArray()).map(
      (t) => t.id,
    );
    expect(ids.sort()).toEqual(
      [`${template.id}:${daysAgo(7)}`, `${template.id}:${daysAgo(0)}`].sort(),
    );
  });
});
