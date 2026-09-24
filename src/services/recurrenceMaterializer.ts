import { db } from "../db/database";
import type { Task } from "../shared/types";
import { orderForAppend } from "../shared/utils/ordering";
import { nowIso } from "../shared/utils/time";
import { activityRecord } from "./activity";
import { seedTagClocks } from "./orSet";
import { crdtFromText } from "./textCrdt";
import { localDateOnly, occurrencesBetween } from "./recurrence";

/**
 * Spawns due occurrences of recurring templates. A template's due date
 * anchors the schedule; every slot whose date has arrived gets its own
 * ordinary occurrence task in Backlog. Ignored occurrences pile up as
 * overdue — deliberately (the user's chosen model): neglect is visible,
 * never silently rescheduled.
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

function timeSuffix(due: string | undefined): string {
  if (!due) return "";
  const t = due.indexOf("T");
  return t === -1 ? "" : due.slice(t);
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
      // A lost race with another tab spawning the same ids is fine — the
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
  const after = template.recurrenceSpawnedThrough ?? anchorDate;
  const slots = occurrencesBetween(rule, anchorDate, after, throughDate);
  if (slots.length === 0) return 0;
  const suffix = timeSuffix(template.dueDate);

  return db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    // Re-read inside the transaction: another tab may have advanced the
    // watermark (or the user removed the rule) since the scan.
    const current = await db.tasks.get(template.id);
    if (!current || current.recurrence === undefined || current.archivedAt !== undefined) return 0;
    const currentAfter = current.recurrenceSpawnedThrough ?? anchorDate;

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
      await db.tasks.update(current.id, {
        recurrenceSpawnedThrough: lastSlot,
        updatedAt: nowIso(),
      });
    }
    return created;
  });
}

const SWEEP_MS = 60 * 60_000;
let timer: number | undefined;

/** Boot wiring: one pass now, hourly after, and when the tab wakes up. */
export function startRecurrenceMaterializer(): void {
  void materializeRecurrences();
  if (timer !== undefined || typeof window === "undefined") return;
  timer = window.setInterval(() => {
    if (typeof document === "undefined" || !document.hidden) void materializeRecurrences();
  }, SWEEP_MS);
  window.addEventListener("visibilitychange", () => {
    if (!document.hidden) void materializeRecurrences();
  });
}
