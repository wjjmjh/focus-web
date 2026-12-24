import type { Task, TaskRecurrence } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { seedTagClocks } from "./orSet";
import { crdtFromText } from "./textCrdt";
import { dayBefore, localDateOnly, nextSlotAfter, timeSuffix } from "./recurrence";

/**
 * The series model: a repeating task is a hidden TEMPLATE plus ordinary
 * visible OCCURRENCES. The template is machine-managed - it carries the
 * schedule (rule + anchor due date + spawned-through watermark) and the
 * series defaults future occurrences copy - and never appears on the board,
 * in search, or in any list. Users only ever touch occurrences; the series
 * is edited through them (scope controls) or through the ghost card that
 * previews the next slot.
 */

/** True for the hidden template row behind a series. */
export function isSeriesTemplate(t: Task): boolean {
  return t.recurrence !== undefined;
}

/** True while the series is paused; it resumes on recurrencePausedUntil. */
export function isSeriesPaused(template: Task, today: Date = new Date()): boolean {
  return (
    template.recurrence !== undefined &&
    template.recurrencePausedUntil !== undefined &&
    template.recurrencePausedUntil > localDateOnly(today)
  );
}

/**
 * The last day whose slot must not spawn: the spawned-through watermark,
 * raised through the pause window when one is (or was) set. An expired
 * pause stays correct here - its days remain skipped - without any state
 * transition having to run.
 */
export function spawnFloor(watermark: string, pausedUntil: string | undefined): string {
  if (pausedUntil === undefined) return watermark;
  const lastSkipped = dayBefore(pausedUntil);
  return lastSkipped > watermark ? lastSkipped : watermark;
}

/**
 * The watermark a series is born with. The anchor slot is already covered
 * by the visible first occurrence, and slots before today never backfill:
 * a rule put on a long-overdue date starts "from now" instead of
 * manufacturing a pile of overdue copies the user never had.
 */
export function birthWatermark(anchorDue: string, today: Date = new Date()): string {
  const anchorDate = anchorDue.slice(0, 10);
  const todayDate = localDateOnly(today);
  return anchorDate > todayDate ? anchorDate : todayDate;
}

/** Builds the hidden template behind a visible first occurrence. */
export function buildSeriesTemplate(
  from: Task,
  rule: TaskRecurrence,
  anchorDue: string,
  today: Date = new Date(),
): Task {
  const now = nowIso();
  return {
    id: crypto.randomUUID(),
    projectId: from.projectId,
    title: from.title,
    ...(from.description
      ? { description: from.description, descriptionCrdt: crdtFromText(from.description) }
      : {}),
    status: "backlog",
    priority: from.priority,
    ...(from.difficulty ? { difficulty: from.difficulty } : {}),
    dueDate: anchorDue,
    recurrence: rule,
    recurrenceSpawnedThrough: birthWatermark(anchorDue, today),
    tagIds: [...from.tagIds],
    ...(from.tagIds.length ? { tagClocks: seedTagClocks(from.tagIds) } : {}),
    sortOrder: from.sortOrder,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * The due value of the series' next occurrence - the slot the ghost card
 * previews and the materializer will spawn next. Undefined when the series
 * cannot produce one (no rule, no anchor, or a stopped/archived template).
 */
export function nextOccurrenceDue(template: Task, today: Date = new Date()): string | undefined {
  if (!template.recurrence || !template.dueDate || template.archivedAt !== undefined) {
    return undefined;
  }
  const anchorDate = template.dueDate.slice(0, 10);
  const after = spawnFloor(
    template.recurrenceSpawnedThrough ?? anchorDate,
    template.recurrencePausedUntil,
  );
  const todayDate = localDateOnly(today);
  const slot = nextSlotAfter(
    template.recurrence,
    template.dueDate,
    after > todayDate ? after : todayDate,
  );
  return slot === undefined ? undefined : slot + timeSuffix(template.dueDate);
}
