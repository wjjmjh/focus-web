import { differenceInCalendarDays, parseISO } from "date-fns";
import type { Priority, Tag, Task } from "../../shared/types";

export type DueFilter = "all" | "overdue" | "today" | "week" | "none";

export interface BoardFilters {
  search: string;
  priorities: Priority[];
  tagIds: string[];
  due: DueFilter;
}

export const EMPTY_FILTERS: BoardFilters = {
  search: "",
  priorities: [],
  tagIds: [],
  due: "all",
};

export function hasActiveFilters(f: BoardFilters): boolean {
  return f.priorities.length > 0 || f.tagIds.length > 0 || f.due !== "all";
}

/** The one matching rule for every task list the FilterBar drives. */
export function taskMatchesFilters(
  task: Task,
  filters: BoardFilters,
  tagById: Map<string, Tag>,
): boolean {
  if (filters.search) {
    const q = filters.search.toLowerCase();
    const inTitle = task.title.toLowerCase().includes(q);
    const inDescription = (task.description ?? "").toLowerCase().includes(q);
    const inTags = task.tagIds.some((id) => tagById.get(id)?.name.toLowerCase().includes(q));
    if (!inTitle && !inDescription && !inTags) return false;
  }
  if (filters.priorities.length > 0 && !filters.priorities.includes(task.priority)) {
    return false;
  }
  if (filters.tagIds.length > 0 && !filters.tagIds.every((id) => task.tagIds.includes(id))) {
    return false;
  }
  if (filters.due === "none") {
    if (task.dueDate) return false;
  } else if (filters.due !== "all") {
    if (!task.dueDate) return false;
    const days = differenceInCalendarDays(parseISO(task.dueDate), new Date());
    // Done tasks are never overdue: the filter means "needs attention
    // past its date", and a completed task no longer does.
    if (filters.due === "overdue" && (days >= 0 || task.status === "done")) return false;
    if (filters.due === "today" && days !== 0) return false;
    if (filters.due === "week" && (days < 0 || days > 6)) return false;
  }
  return true;
}
