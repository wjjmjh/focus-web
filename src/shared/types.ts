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
  /** An emoji, or a small square image as a `data:image/...` URL. */
  icon?: string;
  /** Optional labels; absent on records created before project tags existed. */
  tagIds?: string[];
  /** OR-Set clocks for `tagIds`; concurrent tag adds/removes merge. */
  tagClocks?: TagClocks;
  /**
   * Fractional position string (see positionBetween); plain string
   * comparison orders the project lists. Absent until the user first
   * drags a project - compareProjects falls back to name order.
   */
  sortOrder?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

/** Add/remove clocks per tag id - the add-wins OR-Set backing `tagIds`. */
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
 * Repeat rule. The task carrying it is the series' hidden TEMPLATE: a
 * machine-managed row that never appears in any list. Its due date anchors
 * the schedule (the anchor is slot zero), and the materializer creates one
 * ordinary occurrence task per slot as the slot's date arrives; the next
 * future slot shows on the board as a computed ghost card. Ignored
 * occurrences pile up as overdue; stopping the series archives the
 * template and leaves its occurrences as normal tasks. Occurrence ids are
 * DETERMINISTIC (`<templateId>:<date>`), so two devices spawning the same
 * slot offline produce the same row identity and the server merges them
 * instead of duplicating.
 */
export interface TaskRecurrence {
  freq: "daily" | "weekly" | "monthly";
  /** Every N days/weeks/months; >= 1. */
  interval: number;
}

/**
 * Task difficulty, told through the dino bestiary: each level is a pixel-art
 * dinosaur ranked by how hard it is to defeat, and completing the task
 * defeats it. Orthogonal to priority (importance vs. effort).
 */
export type Difficulty = "easy" | "medium" | "hard" | "brutal" | "boss";

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description?: string;
  /** CRDT form of `description`; concurrent edits merge character-wise. */
  descriptionCrdt?: TextCrdtElement[];
  status: TaskStatus;
  priority: Priority;
  /** How tough a dino this task is; absent = no difficulty set. */
  difficulty?: Difficulty;
  /**
   * Local wall-clock due value: date-only "2026-08-08" for all-day dues, or
   * "2026-08-08T14:30:05" when due at a specific time (second precision).
   * Never a UTC/"Z" timestamp.
   */
  dueDate?: string;
  /** A focused task whose timer is paused: in the Focus column, no open session. */
  focusPaused?: boolean;
  /** Repeat rule; only on the hidden template occurrences are spawned from. */
  recurrence?: TaskRecurrence;
  /** On an occurrence: the hidden template task behind its series. */
  recurringSourceId?: string;
  /**
   * On a template: date-only high-water mark of already-spawned slots.
   * Synced, so a slot another device materialized (or the user deleted)
   * is never re-created here.
   */
  recurrenceSpawnedThrough?: string;
  /**
   * On a template: date-only day a paused series resumes. Slots before it
   * are skipped for good (they never pile up); the fixed grid is untouched,
   * so the series comes back on its own cadence automatically. Absent or
   * past means not paused.
   */
  recurrencePausedUntil?: string;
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
  | "difficulty_changed"
  | "due_date_changed"
  | "tag_added"
  | "tag_removed"
  | "attachment_added"
  | "attachment_removed"
  | "comment_added"
  | "comment_removed"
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
  /** Set when the file belongs to a comment rather than a task section. */
  commentId?: string;
}

/**
 * A comment on a task. Author identity is frozen at creation time (the
 * account can later be renamed without rewriting history); rows sync
 * whole-row CAS like sessions - only the author's devices edit them.
 */
export interface Comment {
  id: string;
  taskId: string;
  projectId: string;
  /** Account id at creation; absent when written offline before sign-in. */
  authorId?: string;
  authorName?: string;
  text: string;
  createdAt: string;
  /** Present once the text has been edited after posting. */
  editedAt?: string;
}

export interface SettingRow {
  key: string;
  value: unknown;
}

export interface AppSettings {
  celebrationsEnabled: boolean;
  backupReminderDays: 0 | 7 | 30 | 90;
  lastBackupAt?: string;
  /** Whether the board previews each series' next occurrence as a ghost card. */
  showGhostCards: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  celebrationsEnabled: true,
  backupReminderDays: 0,
  showGhostCards: true,
};
