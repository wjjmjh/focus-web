import { db } from "../db/database";
import type { Project } from "../shared/types";
import { compareSortOrder } from "../shared/utils/ordering";
import { nowIso } from "../shared/utils/time";
import { seedTagClocks, updateTagClocks } from "./orSet";
import { applyTextEdit, crdtFromText, positionBetween } from "./textCrdt";
import { deleteTask } from "./taskService";

/**
 * Display order of project lists: dragged projects (those holding a
 * sortOrder) come first in their chosen order; the rest follow by name,
 * which is also the pre-drag default for the whole list.
 */
export function compareProjects(a: Project, b: Project): number {
  const ak = typeof a.sortOrder === "string" && a.sortOrder !== "" ? a.sortOrder : undefined;
  const bk = typeof b.sortOrder === "string" && b.sortOrder !== "" ? b.sortOrder : undefined;
  if (ak !== undefined && bk !== undefined && ak !== bk) return compareSortOrder(ak, bk);
  if (ak !== undefined && bk === undefined) return -1;
  if (ak === undefined && bk !== undefined) return 1;
  return a.name.localeCompare(b.name);
}

/**
 * Persist a drag. `orderedIds` is the full desired order of the live
 * project list, `movedId` the project that was dragged. Normally only the
 * moved project gets a fresh fractional key between its new neighbours;
 * the first drag ever (or an inconsistent list) materializes keys for
 * every project so the whole order becomes explicit.
 */
export async function reorderProjects(orderedIds: string[], movedId: string): Promise<void> {
  await db.transaction("rw", db.projects, async () => {
    const rows = await db.projects.bulkGet(orderedIds);
    const byId = new Map<string, Project>();
    for (const row of rows) if (row) byId.set(row.id, row);
    const now = nowIso();

    // Are the unmoved projects already explicitly ordered as displayed?
    let consistent = true;
    let prev = "";
    for (const id of orderedIds) {
      if (id === movedId) continue;
      const key = byId.get(id)?.sortOrder;
      if (typeof key !== "string" || key === "" || (prev !== "" && key <= prev)) {
        consistent = false;
        break;
      }
      prev = key;
    }

    if (consistent && byId.has(movedId)) {
      const idx = orderedIds.indexOf(movedId);
      const before = idx > 0 ? (byId.get(orderedIds[idx - 1])?.sortOrder as string) : "";
      const after =
        idx >= 0 && idx < orderedIds.length - 1
          ? (byId.get(orderedIds[idx + 1])?.sortOrder as string)
          : "";
      await db.projects.update(movedId, {
        sortOrder: positionBetween(before, after),
        updatedAt: now,
      });
      return;
    }

    let key = "";
    for (const id of orderedIds) {
      key = positionBetween(key, "");
      const row = byId.get(id);
      if (row && row.sortOrder !== key) {
        await db.projects.update(id, { sortOrder: key, updatedAt: now });
      }
    }
  });
}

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
    ...(extras.description ? { descriptionCrdt: crdtFromText(extras.description) } : {}),
    ...(extras.tagIds?.length ? { tagClocks: seedTagClocks(extras.tagIds) } : {}),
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
  const project = await db.projects.get(id);
  if (!project) return;
  const update: Partial<Project> = { ...patch, updatedAt: nowIso() };
  // Key presence, not value, decides whether the description was edited:
  // clearing it arrives as undefined/"" and must tombstone the CRDT too,
  // or a later merge would resurrect the old text.
  if ("description" in patch) {
    const prevText = project.description ?? "";
    const nextText = patch.description ?? "";
    if (nextText !== prevText) {
      const prevCrdt = project.descriptionCrdt ?? crdtFromText(prevText);
      update.descriptionCrdt = applyTextEdit(prevCrdt, prevText, nextText);
    }
  }
  if (patch.tagIds !== undefined) {
    update.tagClocks = updateTagClocks(project.tagIds ?? [], project.tagClocks, patch.tagIds);
  }
  await db.projects.update(id, update);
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
