import Dexie, { type Table } from "dexie";
import type {
  Attachment,
  FocusSession,
  Project,
  SettingRow,
  Tag,
  Task,
  TaskActivity,
} from "../shared/types";

/** Blob contents for the IndexedDB attachment-storage fallback (no OPFS). */
export interface FileBlobRow {
  storageKey: string;
  blob: Blob;
}

export class FocusDatabase extends Dexie {
  projects!: Table<Project, string>;
  tasks!: Table<Task, string>;
  tags!: Table<Tag, string>;
  focusSessions!: Table<FocusSession, string>;
  taskActivities!: Table<TaskActivity, string>;
  attachments!: Table<Attachment, string>;
  settings!: Table<SettingRow, string>;
  fileBlobs!: Table<FileBlobRow, string>;

  constructor(name = "focus-manager") {
    super(name);
    this.version(1).stores({
      projects: "id, name, archivedAt, createdAt",
      tasks: "id, projectId, status, priority, dueDate, archivedAt, [projectId+status]",
      tags: "id, name",
      focusSessions: "id, taskId, projectId, startedAt, endedAt",
      taskActivities: "id, taskId, type, createdAt",
      attachments: "id, taskId, projectId, createdAt",
      settings: "key",
      fileBlobs: "storageKey",
    });
  }
}

export const db = new FocusDatabase();
