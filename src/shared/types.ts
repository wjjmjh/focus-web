export type TaskStatus = "backlog" | "ready" | "focus" | "done";

export type Priority = "none" | "low" | "medium" | "high" | "critical";

export const TASK_STATUSES: TaskStatus[] = ["backlog", "ready", "focus", "done"];

export const PRIORITIES: Priority[] = ["critical", "high", "medium", "low", "none"];

export interface Project {
  id: string;
  name: string;
  description?: string;
  /** CRDT form of `description`; concurrent edits merge character-wise. */
  descriptionCrdt?: TextCrdtElement[];
  color?: string;
  icon?: string;
  /** Optional labels; absent on records created before project tags existed. */
  tagIds?: string[];
  /** OR-Set clocks for `tagIds`; concurrent tag adds/removes merge. */
  tagClocks?: TagClocks;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

/** Add/remove clocks per tag id — the add-wins OR-Set backing `tagIds`. */
export type TagClocks = Record<string, { a: number; r?: number }>;

/** One character of a task description's sequence CRDT. */
export interface TextCrdtElement {
  /** Fractional position string; total order by plain string comparison. */
  p: string;
  /** The character. */
  c: string;
  /** Tombstone: deleted but kept for ordering. */
  d?: 1;
}

/**
 * Repeat rule. A recurring task is ONE row for its whole life: completing
 * it records the completion and rolls the same row back to Backlog with
 * the next due date. Nothing is ever spawned, so offline devices cannot
 * duplicate occurrences and concurrent completions merge as ordinary
 * field-LWW writes.
 */
export interface TaskRecurrence {
  freq: "daily" | "weekly" | "monthly";
  /** Every N days/weeks/months; >= 1. */
  interval: number;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  /** CRDT form of `description`; concurrent edits merge character-wise. */
  descriptionCrdt?: TextCrdtElement[];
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
  /** Repeat rule; completing the task rolls it forward instead of finishing it. */
  recurrence?: TaskRecurrence;
  tagIds: string[];
  /** OR-Set clocks for `tagIds`; concurrent tag adds/removes merge. */
  tagClocks?: TagClocks;
  /**
   * Fractional position string (see positionBetween); plain string
   * comparison orders a column. Legacy rows may still hold numbers until
   * the startup migration converts them.
   */
  sortOrder: string;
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

/**
 * Which task section an attachment belongs to. Set explicitly when the user
 * adds a file through the Media or Attachments section (drop or picker);
 * older rows without it are classified by MIME type.
 */
export type AttachmentKind = "media" | "file";

export interface Attachment {
  id: string;
  taskId: string;
  projectId: string;
  name: string;
  mimeType: string;
  size: number;
  storageKey: string;
  createdAt: string;
  kind?: AttachmentKind;
  /** Storage key of a small preview image generated at upload (media only). */
  thumbKey?: string;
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
