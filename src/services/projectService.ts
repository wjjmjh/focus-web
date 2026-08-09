import { db } from "../db/database";
import type { Project } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { deleteTask } from "./taskService";

export async function createProject(
  name: string,
  extras: Pick<Project, "description" | "color" | "icon" | "tagIds"> = {},
): Promise<Project> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A project needs a name.");
  const now = nowIso();
  const project: Project = {
    id: crypto.randomUUID(),
    name: trimmed,
    ...extras,
    createdAt: now,
    updatedAt: now,
  };
  await db.projects.add(project);
  return project;
}

export async function updateProject(
  id: string,
  patch: Partial<Pick<Project, "name" | "description" | "color" | "icon" | "tagIds">>,
): Promise<void> {
  await db.projects.update(id, { ...patch, updatedAt: nowIso() });
}

export async function archiveProject(id: string): Promise<void> {
  await db.transaction("rw", [db.projects, db.tasks, db.focusSessions, db.taskActivities], async () => {
    const now = nowIso();
    // A project going to the archive must not keep an active focus session.
    const focused = await db.tasks
      .where("[projectId+status]")
      .equals([id, "focus"])
      .filter((t) => t.archivedAt === undefined)
      .toArray();
    for (const task of focused) {
      const open = await db.focusSessions
        .where("taskId")
        .equals(task.id)
        .filter((s) => s.endedAt === undefined)
        .toArray();
      for (const s of open) {
        await db.focusSessions.update(s.id, {
          endedAt: now,
          durationMs: Math.max(0, Date.parse(now) - Date.parse(s.startedAt)),
        });
      }
      await db.tasks.update(task.id, { status: "ready", updatedAt: now });
    }
    await db.projects.update(id, { archivedAt: now, updatedAt: now });
  });
}

export async function restoreProject(id: string): Promise<void> {
  await db.projects.update(id, { archivedAt: undefined, updatedAt: nowIso() });
}

/** Permanently deletes the project and everything inside it. */
export async function deleteProject(id: string): Promise<void> {
  const tasks = await db.tasks.where("projectId").equals(id).toArray();
  for (const task of tasks) {
    await deleteTask(task.id);
  }
  await db.projects.delete(id);
}
