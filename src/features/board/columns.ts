import type { TaskStatus } from "../../shared/types";

export const COLUMN_TITLES: Record<TaskStatus, string> = {
  backlog: "Backlog",
  ready: "Ready",
  focus: "Focus",
  done: "Done",
};
