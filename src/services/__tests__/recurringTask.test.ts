import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask, moveTask } from "../taskService";
import {
  deleteSeries,
  reanchorSeries,
  resumeSeries,
  setSeriesRule,
  setTaskTagsInScope,
  stopSeries,
  updateTaskInScope,
} from "../seriesService";
import { nextOccurrenceDue } from "../seriesModel";
import { materializeRecurrences, migrateLegacySeries } from "../recurrenceMaterializer";
import { localDateOnly } from "../recurrence";
import type { Task } from "../../shared/types";

/**
 * The series model: a repeating task is a hidden TEMPLATE (carries the
 * rule, anchor and watermark; never user-visible) plus ordinary visible
 * OCCURRENCES. Creating a repeating task makes the visible first occurrence
 * and the template behind it; the materializer spawns one occurrence per
 * arrived slot (deterministic id `<templateId>:<date>`); the next future
 * slot is projected as a ghost, never stored early.
 */
describe("recurring tasks (series model)", () => {
  beforeEach(clearDatabase);

  const daysFromNow = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return d;
  };
  const dateInDays = (n: number) => localDateOnly(daysFromNow(n));

  async function templateOf(task: Task): Promise<Task> {
    const t = await db.tasks.get(task.recurringSourceId!);
    expect(t).toBeDefined();
    return t!;
  }

  it("a repeating task is born as a visible occurrence plus a hidden template", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Standup", "backlog", {
      dueDate: dateInDays(3),
      difficulty: "medium",
      recurrence: { freq: "weekly", interval: 1 },
    });

    // The task the user sees is an ordinary occurrence: no rule of its own.
    expect(first.recurrence).toBeUndefined();
    expect(first.recurringSourceId).toBeDefined();

    const template = await templateOf(first);
    expect(template.recurrence).toEqual({ freq: "weekly", interval: 1 });
    expect(template.dueDate).toBe(dateInDays(3));
    expect(template.difficulty).toBe("medium");
    // The anchor slot is covered by the visible occurrence.
    expect(template.recurrenceSpawnedThrough).toBe(dateInDays(3));

    // Nothing to spawn yet; the next slot is only a projection.
    expect(await materializeRecurrences()).toBe(0);
    expect(nextOccurrenceDue(template)).toBe(dateInDays(10));
  });

  it("spawns one occurrence per arrived slot, piling up when ignored", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Water plants", "backlog", {
      dueDate: dateInDays(0),
      recurrence: { freq: "daily", interval: 1 },
    });
    const template = await templateOf(first);

    expect(await materializeRecurrences(daysFromNow(3))).toBe(3);
    const occurrences = await db.tasks
      .filter((t) => t.recurringSourceId === template.id && t.id !== first.id)
      .toArray();
    expect(occurrences.map((o) => o.id).sort()).toEqual(
      [1, 2, 3].map((n) => `${template.id}:${dateInDays(n)}`).sort(),
    );
    for (const o of occurrences) {
      expect(o.status).toBe("backlog");
      expect(o.title).toBe("Water plants");
      expect(o.recurrence).toBeUndefined(); // occurrences never spawn more
    }
    expect((await db.tasks.get(template.id))!.recurrenceSpawnedThrough).toBe(dateInDays(3));
    // A second pass spawns nothing new.
    expect(await materializeRecurrences(daysFromNow(3))).toBe(0);
  });

  it("a rule on an old date starts from now instead of backfilling", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Review", "backlog", {
      dueDate: dateInDays(-14),
      recurrence: { freq: "weekly", interval: 1 },
    });
    const template = await templateOf(first);
    // No instant pile of -7 and 0: the series starts at the first slot
    // after today, on the anchor's weekday grid.
    expect(await materializeRecurrences()).toBe(0);
    expect(nextOccurrenceDue(template)).toBe(dateInDays(7));
  });

  it("a deleted occurrence stays deleted: the watermark already passed it", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Habit", "backlog", {
      dueDate: dateInDays(0),
      recurrence: { freq: "daily", interval: 1 },
    });
    const template = await templateOf(first);
    expect(await materializeRecurrences(daysFromNow(1))).toBe(1);
    await db.tasks.delete(`${template.id}:${dateInDays(1)}`);
    expect(await materializeRecurrences(daysFromNow(1))).toBe(0);
    expect(await db.tasks.get(`${template.id}:${dateInDays(1)}`)).toBeUndefined();
  });

  it("occurrences preserve a time-of-day and complete like ordinary tasks", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Standup", "backlog", {
      dueDate: `${dateInDays(0)}T09:30:00`,
      recurrence: { freq: "daily", interval: 1 },
    });
    const template = await templateOf(first);
    await materializeRecurrences(daysFromNow(1));
    const spawned = (await db.tasks.get(`${template.id}:${dateInDays(1)}`))!;
    expect(spawned.dueDate).toBe(`${dateInDays(1)}T09:30:00`);

    const { task: done, completed } = await moveTask(spawned.id, "done");
    expect(completed).toBe(true);
    expect(done.status).toBe("done"); // parks in Done - no rolling
    expect(done.completedAt).toBeDefined();
  });

  it("completing an occurrence never touches the schedule", async () => {
    const project = await seedProject();
    const first = await createTask(project.id, "Habit", "backlog", {
      dueDate: dateInDays(0),
      recurrence: { freq: "daily", interval: 1 },
    });
    await moveTask(first.id, "done");
    expect(await materializeRecurrences(daysFromNow(1))).toBe(1);
  });

  describe("edit scopes", () => {
    async function seedSeries() {
      const project = await seedProject();
      const first = await createTask(project.id, "Old title", "backlog", {
        dueDate: dateInDays(0),
        recurrence: { freq: "daily", interval: 1 },
      });
      const template = await templateOf(first);
      await materializeRecurrences(daysFromNow(2)); // spawns day 1 and day 2
      const second = (await db.tasks.get(`${template.id}:${dateInDays(1)}`))!;
      const third = (await db.tasks.get(`${template.id}:${dateInDays(2)}`))!;
      return { project, first, second, third, template };
    }

    it('"this occurrence" edits only the task itself', async () => {
      const { second, third, template } = await seedSeries();
      await updateTaskInScope(second, "one", { title: "Renamed", difficulty: "boss" });
      expect((await db.tasks.get(second.id))!.title).toBe("Renamed");
      expect((await db.tasks.get(third.id))!.title).toBe("Old title");
      expect((await db.tasks.get(template.id))!.title).toBe("Old title");
    });

    it('"this and following" edits the task and what future slots copy', async () => {
      const { second, third, template } = await seedSeries();
      await updateTaskInScope(second, "following", { title: "New title", difficulty: "hard" });
      expect((await db.tasks.get(second.id))!.title).toBe("New title");
      expect((await db.tasks.get(template.id))!.title).toBe("New title");
      // Already-spawned siblings keep their values...
      expect((await db.tasks.get(third.id))!.title).toBe("Old title");
      expect((await db.tasks.get(third.id))!.difficulty).toBeUndefined();
      // ...while the next spawn inherits the change.
      await materializeRecurrences(daysFromNow(3));
      const fresh = (await db.tasks.get(`${template.id}:${dateInDays(3)}`))!;
      expect(fresh.title).toBe("New title");
      expect(fresh.difficulty).toBe("hard");
    });

    it('"all occurrences" rewrites the whole series, completed ones included', async () => {
      const { first, second, third, template } = await seedSeries();
      await moveTask(first.id, "done");
      await updateTaskInScope(second, "all", { title: "Everywhere" });
      for (const id of [first.id, second.id, third.id, template.id]) {
        expect((await db.tasks.get(id))!.title).toBe("Everywhere");
      }
      // Completion state survives the rewrite.
      expect((await db.tasks.get(first.id))!.status).toBe("done");
    });

    it("a date change under 'following' re-anchors the schedule", async () => {
      const { second, template } = await seedSeries();
      // Move the day-1 occurrence to day 5; the grid now derives from day 5.
      await updateTaskInScope(second, "following", { dueDate: dateInDays(5) });
      expect((await db.tasks.get(second.id))!.dueDate).toBe(dateInDays(5));
      const t = (await db.tasks.get(template.id))!;
      expect(t.dueDate).toBe(dateInDays(5));
      // The moved occurrence covers the new anchor slot itself.
      expect(t.recurrenceSpawnedThrough).toBe(dateInDays(5));
      expect(nextOccurrenceDue(t, daysFromNow(5))).toBe(dateInDays(6));
      // Nothing respawns for the vacated old slots.
      expect(await materializeRecurrences(daysFromNow(2))).toBe(0);
    });

    it("a date change under 'one' never touches the schedule", async () => {
      const { second, template } = await seedSeries();
      await updateTaskInScope(second, "one", { dueDate: dateInDays(9) });
      expect((await db.tasks.get(template.id))!.dueDate).toBe(dateInDays(0));
    });

    it("clearing a date under 'following' clears only the occurrence", async () => {
      const { second, template } = await seedSeries();
      await updateTaskInScope(second, "following", { dueDate: null });
      expect((await db.tasks.get(second.id))!.dueDate).toBeUndefined();
      // The schedule keeps its anchor - a series cannot lose its grid.
      expect((await db.tasks.get(template.id))!.dueDate).toBe(dateInDays(0));
    });

    it("tags fan out by scope", async () => {
      const { second, third, template } = await seedSeries();
      const { createTag } = await import("../tagService");
      const tag = await createTag("deep work");
      await setTaskTagsInScope(second, "all", [tag.id]);
      for (const id of [second.id, third.id, template.id]) {
        expect((await db.tasks.get(id))!.tagIds).toEqual([tag.id]);
      }
      await materializeRecurrences(daysFromNow(3));
      expect((await db.tasks.get(`${template.id}:${dateInDays(3)}`))!.tagIds).toEqual([tag.id]);
    });
  });

  describe("series lifecycle", () => {
    it("a rule on a plain task converts it into a series' first occurrence", async () => {
      const project = await seedProject();
      const task = await createTask(project.id, "Water plants", "backlog", {
        dueDate: dateInDays(2),
      });
      await setSeriesRule(task, { freq: "weekly", interval: 1 });
      const converted = (await db.tasks.get(task.id))!;
      expect(converted.recurrence).toBeUndefined();
      const template = await templateOf(converted);
      expect(template.recurrence).toEqual({ freq: "weekly", interval: 1 });
      expect(template.dueDate).toBe(dateInDays(2));
      expect(nextOccurrenceDue(template)).toBe(dateInDays(9));
    });

    it("rule changes reach the template from any occurrence", async () => {
      const project = await seedProject();
      const first = await createTask(project.id, "Habit", "backlog", {
        dueDate: dateInDays(0),
        recurrence: { freq: "daily", interval: 1 },
      });
      await setSeriesRule(first, { freq: "weekly", interval: 2 });
      const template = await templateOf(first);
      expect(template.recurrence).toEqual({ freq: "weekly", interval: 2 });
      expect(nextOccurrenceDue(template)).toBe(dateInDays(14));
    });

    it("stopping a series archives the template and keeps occurrences; resume undoes it", async () => {
      const project = await seedProject();
      const first = await createTask(project.id, "Habit", "backlog", {
        dueDate: dateInDays(0),
        recurrence: { freq: "daily", interval: 1 },
      });
      const template = await templateOf(first);
      await materializeRecurrences(daysFromNow(1));

      const removed = await stopSeries(template.id);
      expect(removed).toEqual({ freq: "daily", interval: 1 });
      const stopped = (await db.tasks.get(template.id))!;
      expect(stopped.recurrence).toBeUndefined();
      expect(stopped.archivedAt).toBeDefined();
      expect(await materializeRecurrences(daysFromNow(5))).toBe(0);
      // Existing occurrences survive as normal tasks.
      expect(await db.tasks.get(`${template.id}:${dateInDays(1)}`)).toBeDefined();

      await resumeSeries(template.id, removed!);
      const revived = (await db.tasks.get(template.id))!;
      expect(revived.recurrence).toEqual({ freq: "daily", interval: 1 });
      expect(revived.archivedAt).toBeUndefined();
      // The schedule resumes from its watermark, not from the beginning.
      expect(await materializeRecurrences(daysFromNow(2))).toBe(1);
    });

    it("deleting a series removes the template and every occurrence", async () => {
      const project = await seedProject();
      const first = await createTask(project.id, "Habit", "backlog", {
        dueDate: dateInDays(0),
        recurrence: { freq: "daily", interval: 1 },
      });
      const template = await templateOf(first);
      await materializeRecurrences(daysFromNow(2));
      expect(await deleteSeries(template.id)).toBe(3); // first + 2 spawned
      expect(await db.tasks.filter((t) => t.projectId === project.id).count()).toBe(0);
    });

    it("re-anchoring an empty slot spawns the anchor itself when it arrives", async () => {
      const project = await seedProject();
      const first = await createTask(project.id, "Habit", "backlog", {
        dueDate: dateInDays(0),
        recurrence: { freq: "weekly", interval: 1 },
      });
      const template = await templateOf(first);
      await reanchorSeries(template.id, dateInDays(2), false);
      const t = (await db.tasks.get(template.id))!;
      expect(nextOccurrenceDue(t)).toBe(dateInDays(2));
      expect(await materializeRecurrences(daysFromNow(2))).toBe(1);
      expect(await db.tasks.get(`${template.id}:${dateInDays(2)}`)).toBeDefined();
    });
  });

  describe("legacy migration", () => {
    /** A template as the OLD model stored it: visible, acting as the first occurrence. */
    async function seedLegacyTemplate(extra: Partial<Task> = {}): Promise<Task> {
      const project = await seedProject();
      const task = await createTask(project.id, "Legacy habit", "backlog", {
        dueDate: dateInDays(1),
      });
      await db.tasks.update(task.id, {
        recurrence: { freq: "daily", interval: 1 },
        ...extra,
      });
      return (await db.tasks.get(task.id))!;
    }

    it("gives a fresh legacy template a faithful visible stand-in", async () => {
      const legacy = await seedLegacyTemplate({ difficulty: "hard" });
      await migrateLegacySeries();

      const copy = (await db.tasks.get(`${legacy.id}:${dateInDays(1)}`))!;
      expect(copy.title).toBe("Legacy habit");
      expect(copy.status).toBe("backlog");
      expect(copy.difficulty).toBe("hard");
      expect(copy.dueDate).toBe(dateInDays(1));
      expect(copy.recurringSourceId).toBe(legacy.id);

      const template = (await db.tasks.get(legacy.id))!;
      expect(template.recurrenceSpawnedThrough).toBe(dateInDays(1));

      // Idempotent: a second pass changes nothing.
      await migrateLegacySeries();
      expect(
        await db.tasks.filter((t) => t.recurringSourceId === legacy.id).count(),
      ).toBe(1);
    });

    it("leaves an already-flowing legacy template alone", async () => {
      const legacy = await seedLegacyTemplate({ recurrenceSpawnedThrough: dateInDays(0) });
      await migrateLegacySeries();
      expect(await db.tasks.filter((t) => t.recurringSourceId === legacy.id).count()).toBe(0);
      expect((await db.tasks.get(legacy.id))!.recurrenceSpawnedThrough).toBe(dateInDays(0));
    });

    it("the stand-in inherits completion so a done card stays done", async () => {
      const legacy = await seedLegacyTemplate();
      await moveTask(legacy.id, "done");
      await migrateLegacySeries();
      const copy = (await db.tasks.get(`${legacy.id}:${dateInDays(1)}`))!;
      expect(copy.status).toBe("done");
      expect(copy.completedAt).toBeDefined();
    });
  });
});
