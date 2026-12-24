import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../../db/database";
import { clearDatabase, seedProject } from "../../test/helpers";
import { createTask } from "../taskService";
import { localDateOnly } from "../recurrence";
import { materializeRecurrences } from "../recurrenceMaterializer";
import { isSeriesPaused, nextOccurrenceDue } from "../seriesModel";
import { pauseSeries, unpauseSeries } from "../seriesService";
import type { Task } from "../../shared/types";

/**
 * Pausing a series: slots whose days fall inside the pause window are
 * skipped for good (a pause never piles anything up), the grid keeps its
 * anchor, and the series resumes by itself on the chosen day - or earlier
 * via unpause, from which point spawning continues normally.
 */
describe("series pause", () => {
  beforeEach(clearDatabase);

  const daysFromNow = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return d;
  };
  const dateInDays = (n: number) => localDateOnly(daysFromNow(n));

  async function dailySeries(): Promise<{ template: Task; first: Task }> {
    const project = await seedProject();
    const first = await createTask(project.id, "Daily thing", "backlog", {
      dueDate: dateInDays(0),
      recurrence: { freq: "daily", interval: 1 },
    });
    const template = await db.tasks.get(first.recurringSourceId!);
    return { template: template!, first };
  }

  /** Occurrences the materializer created (the visible anchor one aside). */
  async function spawnedOf(templateId: string, firstId: string): Promise<Task[]> {
    return db.tasks
      .filter((t) => t.recurringSourceId === templateId && t.id !== firstId)
      .toArray();
  }

  it("skips every slot inside the pause window, even after it ends", async () => {
    const { template, first } = await dailySeries();
    await pauseSeries(template.id, dateInDays(4));

    // Mid-pause sweeps create nothing.
    expect(await materializeRecurrences(daysFromNow(1))).toBe(0);
    expect(await materializeRecurrences(daysFromNow(3))).toBe(0);
    expect(isSeriesPaused((await db.tasks.get(template.id))!, daysFromNow(3))).toBe(true);

    // On the resume day: only that day's slot - days 1..3 never backfill.
    expect(await materializeRecurrences(daysFromNow(4))).toBe(1);
    const spawned = await spawnedOf(template.id, first.id);
    expect(spawned.map((t) => t.dueDate)).toEqual([dateInDays(4)]);

    // The expired pause is cleaned off the row.
    const after = (await db.tasks.get(template.id))!;
    expect(after.recurrencePausedUntil).toBeUndefined();
    expect(after.recurrenceSpawnedThrough).toBe(dateInDays(4));
  });

  it("the ghost projection shows the first post-pause slot while paused", async () => {
    const { template } = await dailySeries();
    expect(nextOccurrenceDue((await db.tasks.get(template.id))!)).toBe(dateInDays(1));

    await pauseSeries(template.id, dateInDays(7));
    expect(nextOccurrenceDue((await db.tasks.get(template.id))!)).toBe(dateInDays(7));
  });

  it("unpausing clears the pause; days it covered stay skipped", async () => {
    const { template, first } = await dailySeries();
    await pauseSeries(template.id, dateInDays(10));

    // Time passes inside the pause window without spawning.
    expect(await materializeRecurrences(daysFromNow(2))).toBe(0);

    // Resume early. Today's slot is the anchor, already covered by the
    // visible first occurrence, so nothing new appears - and nothing from
    // the covered window backfills either.
    await unpauseSeries(template.id);
    expect(await spawnedOf(template.id, first.id)).toHaveLength(0);

    const after = (await db.tasks.get(template.id))!;
    expect(after.recurrencePausedUntil).toBeUndefined();
    expect(isSeriesPaused(after)).toBe(false);

    // The grid is intact: the next projection is tomorrow, as if the
    // pause had never happened.
    expect(nextOccurrenceDue(after)).toBe(dateInDays(1));
  });

  it("changing the pause takes effect immediately", async () => {
    const { template } = await dailySeries();
    await pauseSeries(template.id, dateInDays(14));
    await pauseSeries(template.id, dateInDays(2));

    expect(await materializeRecurrences(daysFromNow(1))).toBe(0);
    expect(await materializeRecurrences(daysFromNow(2))).toBe(1);
  });

  it("refuses a resume day that is not after today", async () => {
    const { template } = await dailySeries();
    await expect(pauseSeries(template.id, dateInDays(0))).rejects.toThrow(
      "after today",
    );
    await expect(pauseSeries(template.id, dateInDays(-3))).rejects.toThrow(
      "after today",
    );
    expect((await db.tasks.get(template.id))!.recurrencePausedUntil).toBeUndefined();
  });

  it("a paused series round-trips through a workspace backup", async () => {
    const { template } = await dailySeries();
    await pauseSeries(template.id, dateInDays(5));

    const { setAttachmentStorage } = await import("../attachmentService");
    const { exportWorkspace, validateWorkspaceArchive, importWorkspace } = await import(
      "../backupService"
    );
    class NullStorage {
      async save(storageKey: string) {
        return { storageKey };
      }
      async get(): Promise<Blob> {
        throw new Error("missing");
      }
      async delete() {}
    }
    setAttachmentStorage(new NullStorage());

    const preview = await validateWorkspaceArchive(await exportWorkspace());
    await clearDatabase();
    await importWorkspace(preview);

    const restored = (await db.tasks.get(template.id))!;
    expect(restored.recurrence).toEqual({ freq: "daily", interval: 1 });
    expect(restored.recurrencePausedUntil).toBe(dateInDays(5));
    // The visible occurrence (non-UUID deterministic id) survived too.
    const occurrences = await db.tasks
      .filter((t) => t.recurringSourceId === template.id)
      .toArray();
    expect(occurrences).toHaveLength(1);
  });
});
