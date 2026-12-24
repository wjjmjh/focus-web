import { db } from "../db/database";
import type { Task } from "../shared/types";
import { orderForAppend } from "../shared/utils/ordering";
import { nowIso } from "../shared/utils/time";
import { activityRecord } from "./activity";
import { seedTagClocks } from "./orSet";
import { crdtFromText } from "./textCrdt";
import { localDateOnly, occurrencesBetween, timeSuffix } from "./recurrence";
import { spawnFloor } from "./seriesModel";

/**
 * Spawns due occurrences of series templates. The template's due date
 * anchors the schedule; every slot whose date has arrived gets its own
 * ordinary occurrence task in Backlog. Ignored occurrences pile up as
 * overdue - deliberately (the user's chosen model): neglect is visible,
 * never silently rescheduled. The slot after today is previewed on the
 * board as a ghost card instead of being created early, so a future
 * occurrence never exists as an editable row before its time.
 *
 * Duplicate-safety without coordination:
 * - The occurrence id is DETERMINISTIC: `<templateId>:<slotDate>`. Two
 *   devices (or tabs) spawning the same slot offline produce the same row
 *   identity, so the server merges them into one instead of duplicating.
 * - `recurrenceSpawnedThrough` on the template is a SYNCED date-only
 *   high-water mark: slots at or before it are never spawned again, which
 *   also means a deleted occurrence stays deleted.
 */

function occurrenceId(templateId: string, slotDate: string): string {
  return `${templateId}:${slotDate}`;
}

/** One pass over all templates; returns how many occurrences were created. */
export async function materializeRecurrences(today: Date = new Date()): Promise<number> {
  const throughDate = localDateOnly(today);
  const templates = await db.tasks
    .filter((t) => t.recurrence !== undefined && t.archivedAt === undefined)
    .toArray();
  let created = 0;
  for (const template of templates) {
    try {
      created += await materializeTemplate(template, throughDate);
    } catch (err) {
      // A lost race with another tab spawning the same ids is fine - the
      // rows exist either way. Nothing here may block the next template.
      console.warn("[focus-recurrence] template skipped:", err);
    }
  }
  return created;
}

async function materializeTemplate(template: Task, throughDate: string): Promise<number> {
  const rule = template.recurrence!;
  const anchor = template.dueDate ?? throughDate;
  const anchorDate = anchor.slice(0, 10);
  // A pause raises the floor: its days are skipped for good, whether the
  // pause is still running or already over.
  const after = spawnFloor(
    template.recurrenceSpawnedThrough ?? anchorDate,
    template.recurrencePausedUntil,
  );
  const slots = occurrencesBetween(rule, anchorDate, after, throughDate);
  if (slots.length === 0) return 0;
  const suffix = timeSuffix(template.dueDate);

  return db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    // Re-read inside the transaction: another tab may have advanced the
    // watermark (or the user removed the rule) since the scan.
    const current = await db.tasks.get(template.id);
    if (!current || current.recurrence === undefined || current.archivedAt !== undefined) return 0;
    const currentAfter = spawnFloor(
      current.recurrenceSpawnedThrough ?? anchorDate,
      current.recurrencePausedUntil,
    );

    const backlog = await db.tasks
      .where("[projectId+status]")
      .equals([current.projectId, "backlog"])
      .filter((t) => t.archivedAt === undefined)
      .toArray();
    const orders = backlog.map((t) => t.sortOrder);

    let created = 0;
    let lastSlot = currentAfter;
    for (const slot of slots) {
      if (slot <= currentAfter) continue;
      lastSlot = slot;
      const id = occurrenceId(current.id, slot);
      if ((await db.tasks.get(id)) !== undefined) continue;
      const now = nowIso();
      const description = current.description;
      const occurrence: Task = {
        ...(description
          ? { description, descriptionCrdt: crdtFromText(description) }
          : {}),
        id,
        projectId: current.projectId,
        title: current.title,
        status: "backlog",
        priority: current.priority,
        ...(current.difficulty ? { difficulty: current.difficulty } : {}),
        dueDate: slot + suffix,
        tagIds: [...current.tagIds],
        ...(current.tagIds.length ? { tagClocks: seedTagClocks(current.tagIds) } : {}),
        recurringSourceId: current.id,
        sortOrder: orderForAppend(orders),
        createdAt: now,
        updatedAt: now,
      };
      orders.push(occurrence.sortOrder);
      await db.tasks.add(occurrence);
      await db.taskActivities.add(activityRecord(id, "created"));
      created++;
    }
    if (lastSlot > currentAfter) {
      const pauseOver =
        current.recurrencePausedUntil !== undefined &&
        current.recurrencePausedUntil <= throughDate;
      await db.tasks.update(current.id, {
        recurrenceSpawnedThrough: lastSlot,
        // Housekeeping: an expired pause is inert, but dropping it keeps
        // rows (and the UI's paused check) unambiguous.
        ...(pauseOver ? { recurrencePausedUntil: undefined } : {}),
        updatedAt: nowIso(),
      });
    }
    return created;
  });
}

/**
 * One-time upgrade from the old model, where the template itself sat on the
 * board as the series' first occurrence. Templates are hidden now, so each
 * legacy template that had not spawned yet (no watermark - it was still
 * playing the visible first-occurrence role) gets a faithful anchor-slot
 * occurrence in its place, carrying its status, focus history and
 * attachments. Setting the watermark doubles as the done-marker, which
 * makes the whole pass idempotent; the deterministic occurrence id makes it
 * convergent when two devices migrate the same template offline.
 */
export async function migrateLegacySeries(today: Date = new Date()): Promise<void> {
  const templates = await db.tasks
    .filter((t) => t.recurrence !== undefined && t.archivedAt === undefined)
    .toArray();
  for (const t of templates) {
    try {
      await migrateLegacyTemplate(t.id, today);
    } catch (err) {
      console.warn("[focus-recurrence] migration skipped a template:", err);
    }
  }
}

async function migrateLegacyTemplate(templateId: string, today: Date): Promise<void> {
  await db.transaction(
    "rw",
    [db.tasks, db.taskActivities, db.focusSessions, db.attachments],
    async () => {
      const t = await db.tasks.get(templateId);
      if (!t || t.recurrence === undefined || t.archivedAt !== undefined) return;
      if (t.recurrenceSpawnedThrough !== undefined) return; // already flowing or migrated
      const now = nowIso();
      const anchorDue = t.dueDate ?? localDateOnly(today);
      const anchorDate = anchorDue.slice(0, 10);
      const anchorId = occurrenceId(t.id, anchorDate);
      if ((await db.tasks.get(anchorId)) === undefined) {
        const occurrence: Task = {
          ...(t.description
            ? { description: t.description, descriptionCrdt: crdtFromText(t.description) }
            : {}),
          id: anchorId,
          projectId: t.projectId,
          title: t.title,
          status: t.status,
          priority: t.priority,
          ...(t.difficulty ? { difficulty: t.difficulty } : {}),
          dueDate: anchorDue,
          ...(t.focusPaused !== undefined ? { focusPaused: t.focusPaused } : {}),
          recurringSourceId: t.id,
          tagIds: [...t.tagIds],
          ...(t.tagIds.length ? { tagClocks: seedTagClocks(t.tagIds) } : {}),
          sortOrder: t.sortOrder,
          createdAt: t.createdAt,
          updatedAt: now,
          ...(t.completedAt ? { completedAt: t.completedAt } : {}),
        };
        await db.tasks.add(occurrence);
        // The visible card moves, so its trail moves with it.
        await db.focusSessions.where("taskId").equals(t.id).modify({ taskId: anchorId });
        await db.taskActivities.where("taskId").equals(t.id).modify({ taskId: anchorId });
        await db.attachments.where("taskId").equals(t.id).modify({ taskId: anchorId });
      }
      await db.tasks.update(t.id, {
        recurrenceSpawnedThrough: anchorDate,
        ...(t.dueDate ? {} : { dueDate: anchorDue }),
        ...(t.status === "focus" ? { status: "backlog" as const, focusPaused: undefined } : {}),
        updatedAt: now,
      });
    },
  );
}

const SWEEP_MS = 60 * 60_000;
let timer: number | undefined;

/** Boot wiring: migrate, one pass now, hourly after, and on tab wake-up. */
export function startRecurrenceMaterializer(): void {
  void migrateLegacySeries().then(() => materializeRecurrences());
  if (timer !== undefined || typeof window === "undefined") return;
  timer = window.setInterval(() => {
    if (typeof document === "undefined" || !document.hidden) void materializeRecurrences();
  }, SWEEP_MS);
  window.addEventListener("visibilitychange", () => {
    if (!document.hidden) void materializeRecurrences();
  });
}
