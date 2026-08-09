import { describe, expect, it } from "vitest";
import type { FocusSession, Project, Task } from "../../shared/types";
import { computeWeeklyInsights, sessionMsInRange } from "../insights";

const HOUR = 3600_000;

function project(id: string, name: string): Project {
  const t = "2026-08-01T00:00:00.000Z";
  return { id, name, createdAt: t, updatedAt: t };
}

function task(id: string, projectId: string, overrides: Partial<Task> = {}): Task {
  const t = "2026-08-01T00:00:00.000Z";
  return {
    id,
    projectId,
    title: id,
    status: "ready",
    priority: "none",
    tagIds: [],
    sortOrder: 1000,
    createdAt: t,
    updatedAt: t,
    ...overrides,
  };
}

function session(
  id: string,
  taskId: string,
  projectId: string,
  startedAt: string,
  endedAt?: string,
): FocusSession {
  return {
    id,
    taskId,
    projectId,
    startedAt,
    endedAt,
    durationMs: endedAt !== undefined ? Date.parse(endedAt) - Date.parse(startedAt) : undefined,
  };
}

// Saturday afternoon local time; the week is Monday 3rd → Sunday 9th August 2026.
const NOW = new Date(2026, 7, 8, 15, 0, 0);

describe("sessionMsInRange", () => {
  const rangeStart = new Date(2026, 7, 3, 0, 0, 0);
  const rangeEnd = new Date(2026, 7, 10, 0, 0, 0);

  it("counts a session fully inside the range", () => {
    const s = session(
      "s1",
      "t",
      "p",
      new Date(2026, 7, 4, 9, 0).toISOString(),
      new Date(2026, 7, 4, 10, 0).toISOString(),
    );
    expect(sessionMsInRange(s, rangeStart, rangeEnd, NOW)).toBe(HOUR);
  });

  it("clips a session that started before the week (cross-boundary)", () => {
    const s = session(
      "s2",
      "t",
      "p",
      new Date(2026, 7, 2, 23, 0).toISOString(),
      new Date(2026, 7, 3, 1, 0).toISOString(),
    );
    expect(sessionMsInRange(s, rangeStart, rangeEnd, NOW)).toBe(HOUR);
  });

  it("counts an open session up to now", () => {
    const s = session("s3", "t", "p", new Date(2026, 7, 8, 14, 0).toISOString());
    expect(sessionMsInRange(s, rangeStart, rangeEnd, NOW)).toBe(HOUR);
  });

  it("ignores a session entirely outside the range", () => {
    const s = session(
      "s4",
      "t",
      "p",
      new Date(2026, 6, 20, 9, 0).toISOString(),
      new Date(2026, 6, 20, 10, 0).toISOString(),
    );
    expect(sessionMsInRange(s, rangeStart, rangeEnd, NOW)).toBe(0);
  });
});

describe("computeWeeklyInsights", () => {
  it("groups focus by priority and project, and counts remaining work", () => {
    const pA = project("pa", "Alpha");
    const pB = project("pb", "Beta");
    const highTask = task("t-high", "pa", { priority: "high" });
    const lowTask = task("t-low", "pb", { priority: "low" });
    const doneTask = task("t-done", "pa", {
      priority: "critical",
      status: "done",
      completedAt: new Date(2026, 7, 6, 12, 0).toISOString(),
    });
    const remainingCritical = task("t-crit", "pa", { priority: "critical" });

    const sessions = [
      session(
        "s1",
        "t-high",
        "pa",
        new Date(2026, 7, 4, 9, 0).toISOString(),
        new Date(2026, 7, 4, 12, 0).toISOString(),
      ),
      session(
        "s2",
        "t-low",
        "pb",
        new Date(2026, 7, 5, 9, 0).toISOString(),
        new Date(2026, 7, 5, 10, 0).toISOString(),
      ),
      // Last week — must not count.
      session(
        "s3",
        "t-high",
        "pa",
        new Date(2026, 6, 28, 9, 0).toISOString(),
        new Date(2026, 6, 28, 17, 0).toISOString(),
      ),
    ];

    const insights = computeWeeklyInsights(
      {
        sessions,
        tasks: [highTask, lowTask, doneTask, remainingCritical],
        projects: [pA, pB],
      },
      NOW,
    );

    expect(insights.totalFocusMs).toBe(4 * HOUR);
    expect(insights.focusByPriority.high).toBe(3 * HOUR);
    expect(insights.focusByPriority.low).toBe(HOUR);
    expect(insights.completedCount).toBe(1);
    expect(insights.projectsWithFocus).toBe(2);
    expect(insights.focusByProject[0].project.id).toBe("pa");
    expect(insights.focusByProject[0].ms).toBe(3 * HOUR);
    expect(insights.remainingByPriority.critical).toBe(1);
    expect(insights.remainingByPriority.high).toBe(1);
    expect(insights.remainingByPriority.low).toBe(1);
  });

  it("includes an open session's running time", () => {
    const p = project("pa", "Alpha");
    const t = task("t1", "pa", { priority: "high" });
    const open = session("s1", "t1", "pa", new Date(2026, 7, 8, 13, 0).toISOString());
    const insights = computeWeeklyInsights({ sessions: [open], tasks: [t], projects: [p] }, NOW);
    expect(insights.totalFocusMs).toBe(2 * HOUR);
  });

  it("produces factual observations without judgemental language", () => {
    const p = project("pa", "Alpha");
    const high = task("t1", "pa", { priority: "high" });
    const lowRemaining = task("t2", "pa", { priority: "low" });
    const highRemaining = task("t3", "pa", { priority: "high" });
    const sessions = [
      session(
        "s1",
        "t1",
        "pa",
        new Date(2026, 7, 4, 9, 0).toISOString(),
        new Date(2026, 7, 4, 12, 0).toISOString(),
      ),
      session(
        "s2",
        "t2",
        "pa",
        new Date(2026, 7, 5, 9, 0).toISOString(),
        new Date(2026, 7, 5, 10, 0).toISOString(),
      ),
    ];
    const insights = computeWeeklyInsights(
      { sessions, tasks: [high, lowRemaining, highRemaining], projects: [p] },
      NOW,
    );
    expect(insights.observations.length).toBeGreaterThan(0);
    expect(insights.observations[0]).toContain("75%");
    for (const o of insights.observations) {
      expect(o).not.toMatch(/wasted|failed|unproductive/i);
    }
  });

  it("returns zeroes and no observations for an empty week", () => {
    const insights = computeWeeklyInsights({ sessions: [], tasks: [], projects: [] }, NOW);
    expect(insights.totalFocusMs).toBe(0);
    expect(insights.observations).toHaveLength(0);
  });
});
