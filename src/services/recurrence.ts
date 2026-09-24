import type { TaskRecurrence } from "../shared/types";
import { serverNow } from "./clock";

/**
 * Recurrence schedule math, all pure functions of (rule, anchor, today).
 * The template's due date anchors a fixed grid — anchor + k*interval —
 * so every device derives the identical slot dates, which (with
 * deterministic occurrence ids) is what makes uncoordinated spawning
 * duplicate-free.
 */

/** Local date-only string for a Date, matching the dueDate format. */
export function localDateOnly(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function splitDue(due: string): { date: string; time: string } {
  const t = due.indexOf("T");
  return t === -1 ? { date: due, time: "" } : { date: due.slice(0, t), time: due.slice(t) };
}

function stepDate(date: string, rule: TaskRecurrence): string {
  const [y, m, d] = date.split("-").map(Number);
  if (rule.freq === "daily") {
    const next = new Date(y, m - 1, d + rule.interval);
    return localDateOnly(next);
  }
  if (rule.freq === "weekly") {
    const next = new Date(y, m - 1, d + 7 * rule.interval);
    return localDateOnly(next);
  }
  // Monthly: same day-of-month, clamped to the target month's length so
  // "every month on the 31st" lands on Feb 28 instead of overflowing.
  const targetMonth = m - 1 + rule.interval;
  const daysInTarget = new Date(y, targetMonth + 1, 0).getDate();
  const next = new Date(y, targetMonth, Math.min(d, daysInTarget));
  return localDateOnly(next);
}

/**
 * The due date after completing an occurrence: at least one step from the
 * current due, then further steps until the date lies strictly after
 * `today` (an overdue task catches up; it never reschedules into the past).
 * A time-of-day suffix on the due is preserved.
 */
export function nextOccurrence(
  rule: TaskRecurrence,
  fromDue: string,
  today: Date = new Date(serverNow()),
): string {
  const interval = Math.max(1, Math.floor(rule.interval));
  const safeRule: TaskRecurrence = { freq: rule.freq, interval };
  const { date, time } = splitDue(fromDue);
  const todayDate = localDateOnly(today);
  let next = stepDate(date, safeRule);
  for (let i = 0; next <= todayDate && i < 1000; i++) {
    next = stepDate(next, safeRule);
  }
  return next + time;
}

/**
 * The schedule slots strictly after `afterDate` and no later than
 * `throughDate` (both date-only), walking the grid anchored at the
 * template's due date. This is what the materializer spawns from: the
 * anchor defines the rhythm, `afterDate` is the high-water mark of slots
 * already handled, `throughDate` is today.
 */
export function occurrencesBetween(
  rule: TaskRecurrence,
  anchorDue: string,
  afterDate: string,
  throughDate: string,
): string[] {
  const interval = Math.max(1, Math.floor(rule.interval));
  const safeRule: TaskRecurrence = { freq: rule.freq, interval };
  const { date } = splitDue(anchorDue);
  const slots: string[] = [];
  let slot = stepDate(date, safeRule);
  for (let i = 0; slot <= throughDate && i < 1000; i++) {
    if (slot > afterDate) slots.push(slot);
    slot = stepDate(slot, safeRule);
  }
  return slots;
}

const FREQ_NOUN: Record<TaskRecurrence["freq"], string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};

export function recurrenceLabel(rule: TaskRecurrence): string {
  const noun = FREQ_NOUN[rule.freq];
  return rule.interval <= 1 ? `Repeats every ${noun}` : `Repeats every ${rule.interval} ${noun}s`;
}
