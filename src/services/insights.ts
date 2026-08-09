import { endOfWeek, startOfWeek } from "date-fns";
import type { FocusSession, Priority, Project, Task } from "../shared/types";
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
  },
  now: Date = new Date(),
): WeeklyInsights {
  const weekStart = startOfWeek(now, { weekStartsOn: 1 });
  const weekEnd = endOfWeek(now, { weekStartsOn: 1 });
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
    const task = taskById.get(session.taskId);
    if (task) byPriority[task.priority] += ms;
  }

  const completedCount = input.tasks.filter(
    (t) =>
      t.completedAt !== undefined &&
      Date.parse(t.completedAt) >= weekStart.getTime() &&
      Date.parse(t.completedAt) <= weekEnd.getTime(),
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
