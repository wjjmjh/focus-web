import type { TaskRecurrence } from "../shared/types";

/**
 * Recurrence schedule math, all pure functions of (rule, anchor, today).
 * The series anchor date defines a fixed grid - anchor + k*interval, k >= 0
 * (the anchor itself is slot zero) - so every device derives the identical
 * slot dates, which (with deterministic occurrence ids) is what makes
 * uncoordinated spawning duplicate-free.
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

/** The "T09:30:00" part of a due value, or "" for all-day dues. */
export function timeSuffix(due: string | undefined): string {
  if (!due) return "";
  const t = due.indexOf("T");
  return t === -1 ? "" : due.slice(t);
}

/** The local date one day before a date-only string. */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return localDateOnly(new Date(y, m - 1, d - 1));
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

function safeRuleOf(rule: TaskRecurrence): TaskRecurrence {
  return { freq: rule.freq, interval: Math.max(1, Math.floor(rule.interval)) };
}

/**
 * The schedule slots strictly after `afterDate` and no later than
 * `throughDate` (both date-only), walking the grid anchored at the series'
 * anchor due date - the anchor itself is the first slot. This is what the
 * materializer spawns from: `afterDate` is the high-water mark of slots
 * already handled, `throughDate` is today.
 */
export function occurrencesBetween(
  rule: TaskRecurrence,
  anchorDue: string,
  afterDate: string,
  throughDate: string,
): string[] {
  const safeRule = safeRuleOf(rule);
  const { date } = splitDue(anchorDue);
  const slots: string[] = [];
  let slot = date;
  for (let i = 0; slot <= throughDate && i < 1000; i++) {
    if (slot > afterDate) slots.push(slot);
    slot = stepDate(slot, safeRule);
  }
  return slots;
}

/**
 * The first slot strictly after `afterDate` on the grid anchored at
 * `anchorDue` - the date the series produces next. Returns a date-only
 * string; undefined only if the walk overruns its safety cap.
 */
export function nextSlotAfter(
  rule: TaskRecurrence,
  anchorDue: string,
  afterDate: string,
): string | undefined {
  const safeRule = safeRuleOf(rule);
  let slot = splitDue(anchorDue).date;
  for (let i = 0; i < 1000; i++) {
    if (slot > afterDate) return slot;
    slot = stepDate(slot, safeRule);
  }
  return undefined;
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
