export type TaskStatus = "backlog" | "ready" | "focus" | "done";

export type Priority = "none" | "low" | "medium" | "high" | "critical";

export const TASK_STATUSES: TaskStatus[] = ["backlog", "ready", "focus", "done"];

export const PRIORITIES: Priority[] = ["critical", "high", "medium", "low", "none"];

export interface Project {
  id: string;
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  /** Optional labels; absent on records created before project tags existed. */
  tagIds?: string[];
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  /**
   * Local wall-clock due value: date-only "2026-08-08" for all-day dues, or
   * "2026-08-08T14:30:05" when due at a specific time (second precision).
   * Never a UTC/"Z" timestamp.
   */
  dueDate?: string;
  /** A focused task whose timer is paused: in the Focus column, no open session. */
  focusPaused?: boolean;
  tagIds: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  archivedAt?: string;
}

export interface Tag {
  id: string;
  name: string;
  color?: string;
  createdAt: string;
}

export interface FocusSession {
  id: string;
  taskId: string;
  projectId: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
}

export type ActivityType =
  | "created"
  | "status_changed"
  | "priority_changed"
  | "due_date_changed"
  | "tag_added"
  | "tag_removed"
  | "attachment_added"
  | "attachment_removed"
  | "completed"
  | "archived"
  | "restored";

export interface TaskActivity {
  id: string;
  taskId: string;
  type: ActivityType;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface Attachment {
  id: string;
  taskId: string;
  projectId: string;
  name: string;
  mimeType: string;
  size: number;
  storageKey: string;
  createdAt: string;
}

export interface SettingRow {
  key: string;
  value: unknown;
}

export interface AppSettings {
  celebrationsEnabled: boolean;
  backupReminderDays: 0 | 7 | 30 | 90;
  lastBackupAt?: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  celebrationsEnabled: true,
  backupReminderDays: 0,
};
