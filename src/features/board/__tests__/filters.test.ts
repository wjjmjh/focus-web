import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { EMPTY_FILTERS, taskMatchesFilters } from "../filters";

/**
 * Dueness semantics: "overdue" means "needs attention past its date" - a
 * completed task never qualifies, however old its due date. Regression for
 * the Done column turning red once recurring occurrences (which always
 * carry their slot date) started finishing there.
 */

const base: Task = {
  id: "t1",
  projectId: "p1",
  title: "Pay rent",
  status: "backlog",
  priority: "none",
  tagIds: [],
  sortOrder: "a",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const daysFromNow = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const overdueFilter = { ...EMPTY_FILTERS, due: "overdue" as const };
const tags = new Map();

describe("overdue filter vs completed tasks", () => {
  it("matches an open task with a past due date", () => {
    const task: Task = { ...base, dueDate: daysFromNow(-3) };
    expect(taskMatchesFilters(task, overdueFilter, tags)).toBe(true);
  });

  it("never matches a done task, however old its due date", () => {
    const task: Task = {
      ...base,
      status: "done",
      dueDate: daysFromNow(-30),
      completedAt: new Date().toISOString(),
    };
    expect(taskMatchesFilters(task, overdueFilter, tags)).toBe(false);
  });

  it("still matches done tasks for factual date filters like today", () => {
    const task: Task = {
      ...base,
      status: "done",
      dueDate: daysFromNow(0),
      completedAt: new Date().toISOString(),
    };
    expect(taskMatchesFilters(task, { ...EMPTY_FILTERS, due: "today" }, tags)).toBe(true);
  });
});
