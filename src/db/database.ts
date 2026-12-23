import Dexie, { type Table } from "dexie";
import type {
  Attachment,
  Comment,
  FocusSession,
  Project,
  SettingRow,
  Tag,
  Task,
  TaskActivity,
} from "../shared/types";

import type {
  InflightRequest,
  MetaRow,
  OutboxRow,
  RecoveryEntry,
  ShadowRow,
} from "../services/sync/types";

export class FocusDatabase extends Dexie {
  projects!: Table<Project, string>;
  tasks!: Table<Task, string>;
  tags!: Table<Tag, string>;
  focusSessions!: Table<FocusSession, string>;
  taskActivities!: Table<TaskActivity, string>;
  attachments!: Table<Attachment, string>;
  comments!: Table<Comment, string>;
  settings!: Table<SettingRow, string>;
  /** Sync queue: committed in the same transaction as the domain write. */
  _outbox!: Table<OutboxRow, number>;
  /** The one frozen, immutable request currently awaiting the server (R01). */
  _inflight!: Table<InflightRequest, string>;
  /** Shared replica metadata (workspace generation): transactional with the
   * replica it describes, and shared by every tab (U01). */
  _meta!: Table<MetaRow, string>;
  /** Authoritative remote rows deferred because local intent was pending -
   * reconciled when that intent is acknowledged (V01). */
  _shadow!: Table<ShadowRow, string>;
  /** Paper trail of autonomous sync recovery (refused/replayed changes).
   * Local-only; listed read-only in Settings. */
  _recovery!: Table<RecoveryEntry, number>;

  constructor(name = "focus-manager") {
    super(name);
    this.version(1).stores({
      projects: "id, name, archivedAt, createdAt",
      tasks: "id, projectId, status, priority, dueDate, archivedAt, [projectId+status]",
      tags: "id, name",
      // P04 (evaluated, deferred): "open session" queries filter on
      // endedAt === undefined, which no IndexedDB index can serve (absent
      // keys are unindexed). A denormalized boolean would buy an indexed
      // lookup at the cost of a schema field every writer must maintain;
      // at realistic session counts the filter scan has not shown up in
      // profiles, so the field is deliberately not added yet.
      focusSessions: "id, taskId, projectId, startedAt, endedAt",
      taskActivities: "id, taskId, type, createdAt",
      attachments: "id, taskId, projectId, createdAt",
      settings: "key",
      fileBlobs: "storageKey",
    });
    // v2: the sync outbox moves into IndexedDB so queueing is atomic with
    // the domain mutation; the abandoned browser-storage file fallback goes.
    this.version(2).stores({
      _outbox: "++seq, userId",
      fileBlobs: null,
    });
    // v3: a sent push is frozen verbatim until acknowledged, so a retry can
    // never mutate a payload whose operation id the server may have already
    // recorded (R01).
    this.version(3).stores({
      _inflight: "userId",
    });
    // v4: the workspace generation lives WITH the replica it describes -
    // one shared, transactional value instead of per-tab module state (U01).
    this.version(4).stores({
      _meta: "key",
    });
    // v5: remote rows skipped over pending local intent are retained as
    // authoritative shadows, so a historical acknowledgement can never
    // finalize the replica behind state the cursor already passed (V01).
    this.version(5).stores({
      _shadow: "key",
    });
    this.version(6).stores({
      _recovery: "++id, userId",
    });
    // v7: task comments; attachments gain a commentId index so a comment's
    // files resolve without scanning the task's whole attachment list.
    this.version(7).stores({
      comments: "id, taskId, projectId, createdAt",
      attachments: "id, taskId, projectId, commentId, createdAt",
    });
  }
}

export const db = new FocusDatabase();

// Dev/test seam: scale fixtures and diagnostics reach the replica directly
// (used by e2e/scale.spec.ts). Never set in production builds.
if (typeof window !== "undefined" && import.meta.env?.DEV) {
  (window as unknown as { __focusDb?: FocusDatabase }).__focusDb = db;
}
