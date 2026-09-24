import { addWeeks, startOfWeek } from "date-fns";
import type { FocusSession, Priority, Project, Task, TaskActivity } from "../shared/types";
import { formatDuration } from "../shared/utils/time";

/**
 * Portion of a session's time that falls inside [rangeStart, rangeEnd).
 * Open sessions run until `now`. Sessions crossing the boundary are clipped.
 */
export function sessionMsInRange(
  session: FocusSession,
  rangeStart: Date,
  rangeEnd: Date,
  now: Date,
): number {
  const start = Date.parse(session.startedAt);
  const end = session.endedAt !== undefined ? Date.parse(session.endedAt) : now.getTime();
  const clippedStart = Math.max(start, rangeStart.getTime());
  const clippedEnd = Math.min(end, rangeEnd.getTime());
  return Math.max(0, clippedEnd - clippedStart);
}

export interface WeeklyInsights {
  weekStart: Date;
  weekEnd: Date;
  totalFocusMs: number;
  completedCount: number;
  projectsWithFocus: number;
  focusByProject: { project: Project; ms: number }[];
  focusByPriority: Record<Priority, number>;
  remainingByPriority: Record<Priority, number>;
  observations: string[];
}

const EMPTY_PRIORITY_RECORD: Record<Priority, number> = {
  none: 0,
  low: 0,
  medium: 0,
  high: 0,
  critical: 0,
};

export function computeWeeklyInsights(
  input: {
    sessions: FocusSession[];
    tasks: Task[];
    projects: Project[];
    /** Needed to count recurring completions: a rolled task never keeps completedAt. */
    activities?: TaskActivity[];
  },
  now: Date = new Date(),
): WeeklyInsights {
  // Half-open [weekStart, nextWeekStart): endOfWeek's 23:59:59.999 would
  // silently drop the last millisecond of Sunday (C11).
  const weekStart = startOfWeek(now, { weekStartsOn: 1 });
  const weekEnd = startOfWeek(addWeeks(now, 1), { weekStartsOn: 1 });
  return computeRangeInsights(input, weekStart, weekEnd, now);
}

/** Insights over an arbitrary half-open [rangeStart, rangeEnd) (Stage D). */
export function computeRangeInsights(
  input: {
    sessions: FocusSession[];
    tasks: Task[];
    projects: Project[];
    /** Needed to count recurring completions: a rolled task never keeps completedAt. */
    activities?: TaskActivity[];
  },
  weekStart: Date,
  weekEnd: Date,
  now: Date = new Date(),
): WeeklyInsights {
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));
  const projectById = new Map(input.projects.map((p) => [p.id, p]));

  let totalFocusMs = 0;
  const byProject = new Map<string, number>();
  const byPriority: Record<Priority, number> = { ...EMPTY_PRIORITY_RECORD };

  for (const session of input.sessions) {
    const ms = sessionMsInRange(session, weekStart, weekEnd, now);
    if (ms <= 0) continue;
    totalFocusMs += ms;
    byProject.set(session.projectId, (byProject.get(session.projectId) ?? 0) + ms);
    // Deliberate semantics (C11): focus time is attributed to the task's
    // CURRENT priority — the report answers "where does my attention go
    // relative to what matters now", so re-prioritising re-frames history.
    // Totals are accumulated task time: parallel focus sessions all count,
    // so the sum can exceed wall-clock time.
    const task = taskById.get(session.taskId);
    if (task) byPriority[task.priority] += ms;
  }

  const inRange = (iso: string) =>
    Date.parse(iso) >= weekStart.getTime() && Date.parse(iso) < weekEnd.getTime();
  // Ordinary completions live on the task; recurring completions live only
  // in the activity log, because completing a recurring task rolls the row
  // forward instead of parking it in Done. No overlap: a recurring
  // completion never sets completedAt.
  const completedCount =
    input.tasks.filter((t) => t.completedAt !== undefined && inRange(t.completedAt)).length +
    (input.activities ?? []).filter(
      (a) =>
        a.type === "completed" &&
        (a.metadata as { recurring?: boolean } | undefined)?.recurring === true &&
        inRange(a.createdAt),
    ).length;

  const remainingByPriority: Record<Priority, number> = { ...EMPTY_PRIORITY_RECORD };
  for (const t of input.tasks) {
    if (t.status !== "done" && t.archivedAt === undefined) {
      remainingByPriority[t.priority] += 1;
    }
  }

  const focusByProject = [...byProject.entries()]
    .map(([projectId, ms]) => ({ project: projectById.get(projectId), ms }))
    .filter((e): e is { project: Project; ms: number } => e.project !== undefined)
    .sort((a, b) => b.ms - a.ms);

  return {
    weekStart,
    weekEnd,
    totalFocusMs,
    completedCount,
    projectsWithFocus: focusByProject.length,
    focusByProject,
    focusByPriority: byPriority,
    remainingByPriority,
    observations: buildObservations({
      totalFocusMs,
      focusByPriority: byPriority,
      remainingByPriority,
      focusByProject,
    }),
  };
}

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/** Deterministic, non-judgemental observations from local data. */
export function buildObservations(input: {
  totalFocusMs: number;
  focusByPriority: Record<Priority, number>;
  remainingByPriority: Record<Priority, number>;
  focusByProject: { project: Project; ms: number }[];
}): string[] {
  const { totalFocusMs, focusByPriority, remainingByPriority, focusByProject } = input;
  const observations: string[] = [];
  if (totalFocusMs <= 0) return observations;

  const importantMs = focusByPriority.high + focusByPriority.critical;
  const importantPct = pct(importantMs, totalFocusMs);
  observations.push(
    `${importantPct}% of your focus time this week went toward High or Critical priority work.`,
  );

  const lowMs = focusByPriority.low + focusByPriority.none;
  const remainingImportant = remainingByPriority.high + remainingByPriority.critical;
  if (lowMs > 0 && remainingImportant > 0) {
    const label = remainingImportant === 1 ? "task remained" : "tasks remained";
    observations.push(
      `You spent ${formatDuration(lowMs)} on low or unprioritised work this week while ${remainingImportant} high or critical priority ${label} incomplete.`,
    );
  }

  if (focusByProject.length > 0) {
    const top = focusByProject[0];
    const topPct = pct(top.ms, totalFocusMs);
    if (topPct >= 30) {
      observations.push(
        `${top.project.name} accounted for ${topPct}% of your focus time this week.`,
      );
    }
  }

  return observations;
}

/** CSV of focus time per project per day over [rangeStart, rangeEnd). */
export function buildInsightsCsv(
  input: { sessions: FocusSession[]; projects: Project[] },
  rangeStart: Date,
  rangeEnd: Date,
  now: Date = new Date(),
): string {
  const projectById = new Map(input.projects.map((p) => [p.id, p]));
  const byDayProject = new Map<string, number>();
  for (const session of input.sessions) {
    // Walk the session day by day so multi-day sessions split correctly.
    for (
      let day = new Date(rangeStart);
      day < rangeEnd;
      day = new Date(day.getTime() + 86_400_000)
    ) {
      const next = new Date(Math.min(day.getTime() + 86_400_000, rangeEnd.getTime()));
      const ms = sessionMsInRange(session, day, next, now);
      if (ms <= 0) continue;
      const key = `${day.toISOString().slice(0, 10)}|${session.projectId}`;
      byDayProject.set(key, (byDayProject.get(key) ?? 0) + ms);
    }
  }
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  const lines = ["date,project,minutes"];
  for (const [key, ms] of [...byDayProject.entries()].sort()) {
    const [date, projectId] = key.split("|");
    const name = projectById.get(projectId)?.name ?? "(deleted project)";
    lines.push(`${date},${esc(name)},${(ms / 60000).toFixed(1)}`);
  }
  return lines.join("\n") + "\n";
}
