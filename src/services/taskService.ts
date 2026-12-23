import { db } from "../db/database";
import type {
  Difficulty,
  Priority,
  Task,
  TaskRecurrence,
  TaskStatus,
  TextCrdtElement,
} from "../shared/types";
import {
  compareSortOrder,
  orderForAppend,
  orderForInsert,
} from "../shared/utils/ordering";
import { nowIso } from "../shared/utils/time";
import { activityRecord } from "./activity";
import { seedTagClocks, updateTagClocks } from "./orSet";
import { applyTextEdit, crdtFromText, mergeCrdt, textOf } from "./textCrdt";
import { closeSessionsForTask, openSession } from "./focusService";
import { deleteAttachment } from "./attachmentService";
import { localDateOnly } from "./recurrence";
import { buildSeriesTemplate } from "./seriesModel";

function boardTasksQuery(projectId: string, status: TaskStatus) {
  return db.tasks
    .where("[projectId+status]")
    .equals([projectId, status])
    .filter((t) => t.archivedAt === undefined);
}

async function sortedColumn(projectId: string, status: TaskStatus): Promise<Task[]> {
  const tasks = await boardTasksQuery(projectId, status).toArray();
  return tasks.sort((a, b) => compareSortOrder(a.sortOrder, b.sortOrder));
}

export interface NewTaskExtras {
  priority?: Priority;
  difficulty?: Difficulty;
  description?: string;
  dueDate?: string;
  tagIds?: string[];
  recurrence?: TaskRecurrence;
}

export async function createTask(
  projectId: string,
  title: string,
  status: TaskStatus = "backlog",
  extras: NewTaskExtras = {},
): Promise<Task> {
  const trimmed = title.trim();
  if (!trimmed) throw new Error("A task needs a title.");
  return db.transaction("rw", [db.tasks, db.taskActivities, db.focusSessions], async () => {
    const column = await sortedColumn(projectId, status);
    const now = nowIso();
    const description = extras.description?.trim();
    const task: Task = {
      ...(description ? { descriptionCrdt: crdtFromText(description) } : {}),
      id: crypto.randomUUID(),
      projectId,
      title: trimmed,
      status,
      priority: extras.priority ?? "none",
      ...(extras.difficulty ? { difficulty: extras.difficulty } : {}),
      ...(description ? { description } : {}),
      // A repeat rule needs an anchor date to advance from.
      ...(extras.dueDate
        ? { dueDate: extras.dueDate }
        : extras.recurrence
          ? { dueDate: localDateOnly(new Date()) }
          : {}),
      tagIds: extras.tagIds ?? [],
      ...(extras.tagIds?.length ? { tagClocks: seedTagClocks(extras.tagIds) } : {}),
      sortOrder: orderForAppend(column.map((t) => t.sortOrder)),
      createdAt: now,
      updatedAt: now,
      ...(status === "done" ? { completedAt: now } : {}),
    };
    if (extras.recurrence) {
      // A repeating task is born as TWO rows: this visible task is the
      // series' first occurrence, and a hidden template behind it carries
      // the schedule and the defaults future occurrences copy.
      const template = buildSeriesTemplate(task, extras.recurrence, task.dueDate!);
      task.recurringSourceId = template.id;
      await db.tasks.add(template);
    }
    await db.tasks.add(task);
    await db.taskActivities.add(activityRecord(task.id, "created"));
    if (status === "focus") {
      await openSession(task);
      await db.taskActivities.add(
        activityRecord(task.id, "status_changed", { from: null, to: "focus" }),
      );
    }
    return task;
  });
}

export interface TaskPatch {
  title?: string;
  description?: string;
  /** The document state the description draft was typed against (C04). */
  descriptionBase?: { text: string; crdt: TextCrdtElement[] };
  priority?: Priority;
  difficulty?: Difficulty | null;
  dueDate?: string | null;
  recurrence?: TaskRecurrence | null;
}

export async function updateTask(id: string, patch: TaskPatch): Promise<void> {
  await db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    const task = await db.tasks.get(id);
    if (!task) throw new Error("This task no longer exists.");
    const update: Partial<Task> = { updatedAt: nowIso() };
    if (patch.title !== undefined && patch.title.trim()) update.title = patch.title.trim();
    if (patch.description !== undefined) {
      const prevText = task.description ?? "";
      const nextText = patch.description || "";
      if (nextText !== prevText) {
        // The edit is expressed against the draft's base document when the
        // caller provides one, then merged with the latest replica state:
        // remote text that arrived while the user was typing survives
        // instead of being read as an intentional deletion (C04).
        const latestCrdt = task.descriptionCrdt ?? crdtFromText(prevText);
        if (patch.descriptionBase && patch.descriptionBase.text !== prevText) {
          const edited = applyTextEdit(
            patch.descriptionBase.crdt,
            patch.descriptionBase.text,
            nextText,
          );
          update.descriptionCrdt = mergeCrdt(latestCrdt, edited);
          update.description = textOf(update.descriptionCrdt) || undefined;
        } else {
          update.descriptionCrdt = applyTextEdit(latestCrdt, prevText, nextText);
          update.description = patch.description || undefined;
        }
      } else {
        update.description = patch.description || undefined;
      }
    }
    if (patch.priority !== undefined && patch.priority !== task.priority) {
      update.priority = patch.priority;
      await db.taskActivities.add(
        activityRecord(id, "priority_changed", { from: task.priority, to: patch.priority }),
      );
    }
    if (patch.difficulty !== undefined) {
      const next = patch.difficulty ?? undefined;
      if (next !== task.difficulty) {
        update.difficulty = next;
        await db.taskActivities.add(
          activityRecord(id, "difficulty_changed", {
            from: task.difficulty ?? null,
            to: next ?? null,
          }),
        );
      }
    }
    if (patch.dueDate !== undefined) {
      const next = patch.dueDate ?? undefined;
      if (next !== task.dueDate) {
        update.dueDate = next;
        await db.taskActivities.add(
          activityRecord(id, "due_date_changed", { from: task.dueDate ?? null, to: next ?? null }),
        );
      }
    }
    if (patch.recurrence !== undefined) {
      const next = patch.recurrence ?? undefined;
      const prev = task.recurrence;
      if (next?.freq !== prev?.freq || next?.interval !== prev?.interval) {
        update.recurrence = next;
        // A repeat rule needs an anchor date to advance from.
        if (next && task.dueDate === undefined && update.dueDate === undefined) {
          update.dueDate = localDateOnly(new Date());
          await db.taskActivities.add(
            activityRecord(id, "due_date_changed", { from: null, to: update.dueDate }),
          );
        }
      }
    }
    await db.tasks.update(id, update);
  });
}

export interface MoveResult {
  task: Task;
  /** True when this move completed the task through an explicit user action. */
  completed: boolean;
}

/**
 * Moves a task to a column position. Handles ordering, focus session
 * lifecycle and completion - atomically. Any number of tasks may be in
 * Focus; each carries its own running session.
 */
export async function moveTask(
  taskId: string,
  toStatus: TaskStatus,
  targetIndex?: number,
): Promise<MoveResult> {
  return db.transaction("rw", [db.tasks, db.focusSessions, db.taskActivities], async () => {
    const task = await db.tasks.get(taskId);
    if (!task) throw new Error("The task could not be moved. It no longer exists.");
    if (task.archivedAt !== undefined) throw new Error("Archived tasks cannot be moved.");
    const fromStatus = task.status;
    const now = nowIso();

    const column = (await sortedColumn(task.projectId, toStatus)).filter((t) => t.id !== taskId);
    const orders = column.map((t) => t.sortOrder);
    const sortOrder =
      targetIndex === undefined ? orderForAppend(orders) : orderForInsert(orders, targetIndex);

    const patch: Partial<Task> = { status: toStatus, sortOrder, updatedAt: now };
    let completed = false;

    if (toStatus === "done" && fromStatus !== "done") {
      patch.completedAt = now;
      completed = true;
    }
    if (fromStatus === "done" && toStatus !== "done") {
      patch.completedAt = undefined;
    }

    if (toStatus === "focus" && fromStatus !== "focus") {
      await openSession(task);
      patch.focusPaused = false;
    }
    if (fromStatus === "focus" && toStatus !== "focus") {
      await closeSessionsForTask(taskId);
      patch.focusPaused = false;
    }

    await db.tasks.update(taskId, patch);

    if (fromStatus !== toStatus) {
      await db.taskActivities.add(
        activityRecord(taskId, "status_changed", { from: fromStatus, to: toStatus }),
      );
      if (completed) {
        await db.taskActivities.add(activityRecord(taskId, "completed"));
      }
    }

    const updated = (await db.tasks.get(taskId))!;
    return { task: updated, completed };
  });
}

export async function archiveTask(taskId: string): Promise<void> {
  await archiveTasks([taskId]);
}

export async function archiveTasks(taskIds: string[]): Promise<void> {
  await db.transaction("rw", [db.tasks, db.focusSessions, db.taskActivities], async () => {
    const now = nowIso();
    for (const id of taskIds) {
      const task = await db.tasks.get(id);
      if (!task || task.archivedAt !== undefined) continue;
      if (task.status === "focus") {
        // Archiving keeps the column, so a focused task is parked paused:
        // the clock must stop, and restore puts it back in Focus to resume.
        await closeSessionsForTask(id);
      }
      await db.tasks.update(id, {
        archivedAt: now,
        updatedAt: now,
        ...(task.status === "focus" ? { focusPaused: true } : {}),
      });
      await db.taskActivities.add(activityRecord(id, "archived"));
    }
  });
}

export async function restoreTask(taskId: string): Promise<void> {
  await db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    const task = await db.tasks.get(taskId);
    if (!task || task.archivedAt === undefined) return;
    const column = await sortedColumn(task.projectId, task.status);
    await db.tasks.update(taskId, {
      archivedAt: undefined,
      sortOrder: orderForAppend(column.map((t) => t.sortOrder)),
      updatedAt: nowIso(),
    });
    await db.taskActivities.add(activityRecord(taskId, "restored"));
  });
}

/** Permanently deletes a task with all its local resources. */
export async function deleteTask(taskId: string): Promise<void> {
  const attachments = await db.attachments.where("taskId").equals(taskId).toArray();
  for (const a of attachments) {
    await deleteAttachment(a.id);
  }
  await db.transaction("rw", [db.tasks, db.focusSessions, db.taskActivities, db.comments], async () => {
    await db.focusSessions.where("taskId").equals(taskId).delete();
    await db.taskActivities.where("taskId").equals(taskId).delete();
    await db.comments.where("taskId").equals(taskId).delete();
    await db.tasks.delete(taskId);
  });
}

export async function setTaskTags(taskId: string, tagIds: string[]): Promise<void> {
  await db.transaction("rw", [db.tasks, db.taskActivities], async () => {
    const task = await db.tasks.get(taskId);
    if (!task) return;
    const before = new Set(task.tagIds);
    const after = new Set(tagIds);
    await db.tasks.update(taskId, {
      tagIds,
      tagClocks: updateTagClocks(task.tagIds, task.tagClocks, tagIds),
      updatedAt: nowIso(),
    });
    for (const id of tagIds) {
      if (!before.has(id)) {
        await db.taskActivities.add(activityRecord(taskId, "tag_added", { tagId: id }));
      }
    }
    for (const id of task.tagIds) {
      if (!after.has(id)) {
        await db.taskActivities.add(activityRecord(taskId, "tag_removed", { tagId: id }));
      }
    }
  });
}
