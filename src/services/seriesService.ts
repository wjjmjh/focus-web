import { db } from "../db/database";
import type { Task, TaskRecurrence } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { dayBefore, localDateOnly } from "./recurrence";
import { materializeRecurrences } from "./recurrenceMaterializer";
import { buildSeriesTemplate } from "./seriesModel";
import {
  archiveTask,
  deleteTask,
  restoreTask,
  setTaskTags,
  updateTask,
  type TaskPatch,
} from "./taskService";

/**
 * Series lifecycle and scoped editing. The three scopes mirror the calendar
 * convention, adapted to a live-commit editor: the user picks the scope
 * first, then every edit routes through it.
 *
 * - "one": this occurrence only (the default - an occurrence is an
 *   ordinary task).
 * - "following": this occurrence plus the template, so every occurrence
 *   made from now on inherits the change. A new due date RE-ANCHORS the
 *   schedule: the moved occurrence becomes the grid's slot zero.
 * - "all": "following" plus a rewrite of every other occurrence of the
 *   series, completed ones included. Due dates are the exception - past
 *   dates are history and are never rewritten, so a date edit under "all"
 *   behaves like "following".
 */
export type SeriesScope = "one" | "following" | "all";

/** The live template behind a task, or undefined when its series is over. */
export async function liveTemplateFor(task: Task): Promise<Task | undefined> {
  const id = task.recurrence !== undefined ? task.id : task.recurringSourceId;
  if (!id) return undefined;
  const template = id === task.id ? task : await db.tasks.get(id);
  if (!template || template.recurrence === undefined || template.archivedAt !== undefined) {
    return undefined;
  }
  return template;
}

async function occurrencesOf(templateId: string, excludeId?: string): Promise<Task[]> {
  return db.tasks
    .filter((t) => t.recurringSourceId === templateId && t.id !== excludeId)
    .toArray();
}

/**
 * Moves the series' schedule so it derives from `anchorDue`. When the
 * anchor slot is already covered by a real occurrence (a "this and
 * following" date move carries the occurrence there), spawning starts one
 * step later; a bare re-anchor spawns the anchor slot itself when its date
 * arrives. Slots the old grid already produced are never produced again -
 * the walk starts at the new anchor, so earlier dates do not exist on it.
 */
export async function reanchorSeries(
  templateId: string,
  anchorDue: string,
  anchorTaken: boolean,
): Promise<void> {
  const anchorDate = anchorDue.slice(0, 10);
  await updateTask(templateId, { dueDate: anchorDue });
  await db.tasks.update(templateId, {
    recurrenceSpawnedThrough: anchorTaken ? anchorDate : dayBefore(anchorDate),
    updatedAt: nowIso(),
  });
}

/**
 * Pauses spawning until `resumeOn` (date-only): slot days before it are
 * skipped for good - a pause never piles anything up - and the grid keeps
 * its anchor, so the series resumes on its original cadence by itself.
 */
export async function pauseSeries(templateId: string, resumeOn: string): Promise<void> {
  if (resumeOn <= localDateOnly(new Date())) {
    throw new Error("Pick a day after today for the series to resume.");
  }
  const template = await db.tasks.get(templateId);
  if (!template || template.recurrence === undefined) {
    throw new Error("This series no longer exists.");
  }
  await db.tasks.update(templateId, {
    recurrencePausedUntil: resumeOn,
    updatedAt: nowIso(),
  });
}

/**
 * Ends a pause today. Days that fell inside it stay skipped (the watermark
 * absorbs them); today's slot, if the grid has one, spawns right away.
 */
export async function unpauseSeries(templateId: string): Promise<void> {
  const template = await db.tasks.get(templateId);
  if (!template || template.recurrencePausedUntil === undefined) return;
  const floor = dayBefore(localDateOnly(new Date()));
  const watermark = template.recurrenceSpawnedThrough;
  await db.tasks.update(templateId, {
    recurrencePausedUntil: undefined,
    ...(watermark === undefined || watermark < floor
      ? { recurrenceSpawnedThrough: floor }
      : {}),
    updatedAt: nowIso(),
  });
  await materializeRecurrences();
}

/**
 * Applies a patch at a scope. Always edits the task itself; "following"
 * and "all" fan out per the scope contract above. Clearing a due date only
 * ever clears the occurrence's own - a schedule cannot lose its anchor.
 */
export async function updateTaskInScope(
  task: Task,
  scope: SeriesScope,
  patch: TaskPatch,
): Promise<void> {
  await updateTask(task.id, patch);
  if (scope === "one") return;
  const template = await liveTemplateFor(task);
  if (!template || template.id === task.id) return;

  const { descriptionBase: _base, dueDate, ...shared } = patch;
  if (dueDate) {
    await reanchorSeries(template.id, dueDate, true);
  }
  if (Object.keys(shared).length > 0) {
    await updateTask(template.id, shared);
  }
  if (scope === "all" && Object.keys(shared).length > 0) {
    for (const o of await occurrencesOf(template.id, task.id)) {
      await updateTask(o.id, shared);
    }
  }
}

/** `setTaskTags`, fanned out the same way as `updateTaskInScope`. */
export async function setTaskTagsInScope(
  task: Task,
  scope: SeriesScope,
  tagIds: string[],
): Promise<void> {
  await setTaskTags(task.id, tagIds);
  if (scope === "one") return;
  const template = await liveTemplateFor(task);
  if (!template || template.id === task.id) return;
  await setTaskTags(template.id, tagIds);
  if (scope === "all") {
    for (const o of await occurrencesOf(template.id, task.id)) {
      await setTaskTags(o.id, tagIds);
    }
  }
}

/**
 * Sets, changes, or removes the schedule - reachable from any task of the
 * series, since the schedule is series-level by nature.
 *
 * - On a task with a live series: the rule changes (or null stops the
 *   series).
 * - On a plain task: a rule CONVERTS it - the task stays on the board as
 *   the series' visible first occurrence and a hidden template is created
 *   behind it, anchored at the task's due date (today when it has none).
 */
export async function setSeriesRule(task: Task, rule: TaskRecurrence | null): Promise<void> {
  const template = await liveTemplateFor(task);
  if (rule === null) {
    if (template) await stopSeries(template.id);
    return;
  }
  if (template) {
    await updateTask(template.id, { recurrence: rule });
    return;
  }
  if (task.recurrence !== undefined || task.recurrenceSpawnedThrough !== undefined) {
    // A template whose series stopped (the watermark marks it as one):
    // revive its rule instead of nesting a template behind a template.
    await resumeSeries(task.id, rule);
    return;
  }
  await db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    const current = await db.tasks.get(task.id);
    if (!current) return;
    const anchorDue = current.dueDate ?? localDateOnly(new Date());
    const created = buildSeriesTemplate(current, rule, anchorDue);
    await db.tasks.add(created);
    await db.tasks.update(current.id, {
      recurringSourceId: created.id,
      ...(current.dueDate ? {} : { dueDate: anchorDue }),
      updatedAt: nowIso(),
    });
  });
}

/**
 * Ends the series: the rule is cleared and the hidden template archived,
 * so it is inert everywhere. Existing occurrences stay as normal tasks.
 * Returns the removed rule so a caller can offer undo via `resumeSeries`.
 */
export async function stopSeries(templateId: string): Promise<TaskRecurrence | undefined> {
  const template = await db.tasks.get(templateId);
  if (!template) return undefined;
  const rule = template.recurrence;
  await updateTask(templateId, { recurrence: null });
  if (template.archivedAt === undefined) await archiveTask(templateId);
  return rule;
}

/** Undo of `stopSeries`: the schedule resumes from its watermark. */
export async function resumeSeries(templateId: string, rule: TaskRecurrence): Promise<void> {
  await restoreTask(templateId);
  await updateTask(templateId, { recurrence: rule });
}

/**
 * Permanently deletes the whole series: the template and every occurrence,
 * with their focus history and attachments. Returns how many occurrences
 * went with it (for the confirm dialog's tally).
 */
export async function deleteSeries(templateId: string): Promise<number> {
  const occurrences = await occurrencesOf(templateId);
  for (const o of occurrences) {
    await deleteTask(o.id);
  }
  await deleteTask(templateId);
  return occurrences.length;
}
