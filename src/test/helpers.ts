import { db } from "../db/database";
import { createProject } from "../services/projectService";
import { createTask } from "../services/taskService";
import type { Project, Task, TaskStatus } from "../shared/types";

export async function clearDatabase(): Promise<void> {
  await Promise.all(db.tables.map((table) => table.clear()));
}

export async function seedProject(name = "Test Project"): Promise<Project> {
  return createProject(name);
}

export async function seedTask(
  projectId: string,
  title: string,
  status: TaskStatus = "backlog",
): Promise<Task> {
  return createTask(projectId, title, status);
}

export async function openSessions() {
  return db.focusSessions.filter((s) => s.endedAt === undefined).toArray();
}

export async function focusedTasks() {
  return db.tasks
    .where("status")
    .equals("focus")
    .filter((t) => t.archivedAt === undefined)
    .toArray();
}
