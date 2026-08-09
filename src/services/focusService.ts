import { db } from "../db/database";
import type { FocusSession, Task } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { serverNow } from "./clock";

/**
 * Session primitives. These assume they run inside an open Dexie transaction
 * covering focusSessions (Dexie reuses the ambient transaction), so callers
 * in taskService compose them atomically with status changes.
 */

export async function openSession(task: Task): Promise<FocusSession> {
  const session: FocusSession = {
    id: crypto.randomUUID(),
    taskId: task.id,
    projectId: task.projectId,
    startedAt: nowIso(),
  };
  await db.focusSessions.add(session);
  return session;
}

/** Closes every open session for the task (defensively also strays). */
export async function closeSessionsForTask(taskId: string): Promise<void> {
  const open = await db.focusSessions
    .where("taskId")
    .equals(taskId)
    .filter((s) => s.endedAt === undefined)
    .toArray();
  const endedAt = nowIso();
  for (const s of open) {
    await db.focusSessions.update(s.id, {
      endedAt,
      durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(s.startedAt)),
    });
  }
}

export async function getOpenSessions(): Promise<FocusSession[]> {
  return db.focusSessions.filter((s) => s.endedAt === undefined).toArray();
}

export interface CurrentFocus {
  task: Task;
  session: FocusSession;
}

/** Every focused task with its running session, oldest session first. */
export async function getCurrentFocuses(): Promise<CurrentFocus[]> {
  const sessions = await getOpenSessions();
  const result: CurrentFocus[] = [];
  for (const session of sessions) {
    const task = await db.tasks.get(session.taskId);
    if (task) result.push({ task, session });
  }
  return result.sort((a, b) => Date.parse(a.session.startedAt) - Date.parse(b.session.startedAt));
}

/** Completed + running focus time for a task, in milliseconds. */
export async function totalFocusTimeMs(
  taskId: string,
  now: Date = new Date(serverNow()),
): Promise<number> {
  const sessions = await db.focusSessions.where("taskId").equals(taskId).toArray();
  return sumSessions(sessions, now);
}

export function sumSessions(sessions: FocusSession[], now: Date = new Date(serverNow())): number {
  return sessions.reduce((total, s) => {
    if (s.endedAt !== undefined) return total + (s.durationMs ?? 0);
    return total + Math.max(0, now.getTime() - Date.parse(s.startedAt));
  }, 0);
}

/** Stops the clock on a focused task without leaving the Focus column. */
export async function pauseFocus(taskId: string): Promise<void> {
  await db.transaction("rw", [db.tasks, db.focusSessions], async () => {
    const task = await db.tasks.get(taskId);
    if (!task || task.status !== "focus") return;
    await closeSessionsForTask(taskId);
    await db.tasks.update(taskId, { focusPaused: true, updatedAt: nowIso() });
  });
}

export async function resumeFocus(taskId: string): Promise<void> {
  await db.transaction("rw", [db.tasks, db.focusSessions], async () => {
    const task = await db.tasks.get(taskId);
    if (!task || task.status !== "focus") return;
    const open = await db.focusSessions
      .where("taskId")
      .equals(taskId)
      .filter((s) => s.endedAt === undefined)
      .count();
    if (open === 0) await openSession(task);
    await db.tasks.update(taskId, { focusPaused: false, updatedAt: nowIso() });
  });
}

/**
 * Permanently deletes the task's entire focus history. A focused, unpaused
 * task immediately gets a fresh session so its timer restarts at zero.
 */
export async function resetFocusTime(taskId: string): Promise<void> {
  await db.transaction("rw", [db.tasks, db.focusSessions], async () => {
    const task = await db.tasks.get(taskId);
    if (!task) throw new Error("This task no longer exists.");
    await db.focusSessions.where("taskId").equals(taskId).delete();
    if (task.status === "focus" && !task.focusPaused && task.archivedAt === undefined) {
      await openSession(task);
    }
  });
}

export interface SessionEdit {
  startedAt: string;
  endedAt: string;
}

/** Manual correction of a recorded session. Validates end > start. */
export async function editSession(sessionId: string, edit: SessionEdit): Promise<void> {
  const start = Date.parse(edit.startedAt);
  const end = Date.parse(edit.endedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    throw new Error("Session times must be valid dates.");
  }
  if (end <= start) {
    throw new Error("A session must end after it starts.");
  }
  await db.focusSessions.update(sessionId, {
    startedAt: edit.startedAt,
    endedAt: edit.endedAt,
    durationMs: end - start,
  });
}

export async function deleteSession(sessionId: string): Promise<void> {
  await db.focusSessions.delete(sessionId);
}
