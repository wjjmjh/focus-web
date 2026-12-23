import { differenceInCalendarDays, format, formatDistanceStrict, parseISO } from "date-fns";
import { serverNow } from "../../services/clock";

export function nowIso(): string {
  return new Date(serverNow()).toISOString();
}

/**
 * Formats a millisecond duration as "1h 42m 18s", "38m 12s" or "12s".
 * Always second-granular so live displays visibly tick.
 */
export function formatDuration(ms: number): string {
  if (ms < 0) ms = 0;
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
}

/** Formats a millisecond duration as a clock, e.g. "01:42:18". */
export function formatClock(ms: number): string {
  if (ms < 0) ms = 0;
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

export interface DueState {
  label: string;
  overdue: boolean;
}

/**
 * Relative label for a due value - date-only ("2026-08-08") or timed
 * ("2026-08-08T14:30:05"). Parsed as local time so the day never shifts
 * with the timezone. All-day dues only become overdue on the next day;
 * timed dues become overdue the second they pass.
 */
export function dueState(dueDate: string, now: Date = new Date(serverNow())): DueState {
  // A malformed date from an old or foreign record must not crash the card
  // that renders it (R11).
  if (Number.isNaN(Date.parse(dueDate))) {
    return { label: "Invalid due date", overdue: false };
  }
  const due = parseISO(dueDate);
  const timed = dueDate.includes("T");
  const days = differenceInCalendarDays(due, now);
  const time = timed ? ` ${format(due, "HH:mm:ss")}` : "";

  if (days < 0) {
    return { label: days === -1 ? "Overdue by 1 day" : `Overdue by ${-days} days`, overdue: true };
  }
  if (timed && due.getTime() <= now.getTime()) {
    return { label: `Overdue by ${formatDuration(now.getTime() - due.getTime())}`, overdue: true };
  }
  if (days === 0) return { label: `Today${time}`, overdue: false };
  if (days === 1) return { label: `Tomorrow${time}`, overdue: false };
  if (days < 7) return { label: format(due, "EEEE") + time, overdue: false };
  return { label: format(due, "d MMM") + time, overdue: false };
}

export function formatTimestamp(iso: string): string {
  return format(parseISO(iso), "d MMM yyyy, HH:mm");
}

/** Compact relative label for feed timestamps ("4 minutes ago"). */
export function timeAgo(iso: string, now: Date = new Date(serverNow())): string {
  const then = parseISO(iso);
  if (now.getTime() - then.getTime() < 60_000) return "just now";
  return formatDistanceStrict(then, now, { addSuffix: true });
}

export function formatTimeOfDay(iso: string): string {
  return format(parseISO(iso), "HH:mm:ss");
}

export function formatDay(iso: string): string {
  const d = parseISO(iso);
  const days = differenceInCalendarDays(new Date(serverNow()), d);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return format(d, "EEEE");
  return format(d, "d MMM yyyy");
}
