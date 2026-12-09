import { db } from "../db/database";
import { nowIso } from "../shared/utils/time";
import { openSession } from "./focusService";
import { positionBetween } from "./textCrdt";

/**
 * Startup invariant check and repair:
 *  - every non-archived task with status "focus" has exactly one open session
 *  - every open FocusSession belongs to a non-archived focused task
 *  - archived focused tasks are paused (archiving parks them; the clock stops)
 *  - done tasks have completedAt
 */
/**
 * One-time migration: numeric sort orders (legacy float scheme) become
 * fractional strings. Runs per column so relative order is preserved.
 */
async function migrateNumericSortOrders(repairs: string[]): Promise<void> {
  const numeric = await db.tasks
    .filter((t) => typeof (t.sortOrder as unknown) === "number")
    .toArray();
  if (numeric.length === 0) return;
  const byColumn = new Map<string, typeof numeric>();
  for (const t of numeric) {
    const key = `${t.projectId}|${t.status}|${t.archivedAt ?? ""}`;
    const list = byColumn.get(key) ?? [];
    list.push(t);
    byColumn.set(key, list);
  }
  for (const list of byColumn.values()) {
    list.sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
    let prev = "";
    for (const t of list) {
      const next = positionBetween(prev, "");
      await db.tasks.update(t.id, { sortOrder: next });
      prev = next;
    }
  }
  repairs.push(`Migrated ${numeric.length} task sort order(s) to fractional strings.`);
}

export async function runConsistencyCheck(): Promise<string[]> {
  const repairs: string[] = [];
  await db.transaction("rw", [db.tasks], async () => {
    await migrateNumericSortOrders(repairs);
  });
  await db.transaction("rw", [db.tasks, db.focusSessions], async () => {
    const now = nowIso();
    const closeSession = async (id: string, startedAt: string) => {
      await db.focusSessions.update(id, {
        endedAt: now,
        durationMs: Math.max(0, Date.parse(now) - Date.parse(startedAt)),
      });
    };

    // An archived focused task keeps its column for restore, but its clock
    // must be stopped: it is parked as paused. (Open sessions on it are
    // closed below as orphans.)
    const archivedFocused = await db.tasks
      .where("status")
      .equals("focus")
      .filter((t) => t.archivedAt !== undefined && t.focusPaused !== true)
      .toArray();
    for (const t of archivedFocused) {
      await db.tasks.update(t.id, { focusPaused: true });
      repairs.push(`Archived task "${t.title}" was still running; paused it.`);
    }

    const focusedTasks = await db.tasks
      .where("status")
      .equals("focus")
      .filter((t) => t.archivedAt === undefined)
      .toArray();
    const focusedIds = new Set(focusedTasks.map((t) => t.id));

    // Group open sessions by task.
    const openSessions = await db.focusSessions.filter((s) => s.endedAt === undefined).toArray();
    const openByTask = new Map<string, typeof openSessions>();
    for (const s of openSessions) {
      const list = openByTask.get(s.taskId) ?? [];
      list.push(s);
      openByTask.set(s.taskId, list);
    }

    const pausedIds = new Set(focusedTasks.filter((t) => t.focusPaused).map((t) => t.id));

    for (const [taskId, sessions] of openByTask) {
      // Sessions whose task is not focused (or gone) must be closed.
      if (!focusedIds.has(taskId)) {
        for (const s of sessions) {
          await closeSession(s.id, s.startedAt);
        }
        repairs.push("Closed an orphaned focus session with no matching focused task.");
        continue;
      }
      // A paused focus never has a running session.
      if (pausedIds.has(taskId)) {
        for (const s of sessions) {
          await closeSession(s.id, s.startedAt);
        }
        repairs.push("Closed a running session on a paused focus task.");
        continue;
      }
      // At most one open session per task - keep the most recently started.
      if (sessions.length > 1) {
        sessions.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
        for (const s of sessions.slice(1)) {
          await closeSession(s.id, s.startedAt);
        }
        repairs.push(`Closed ${sessions.length - 1} duplicate open focus session(s).`);
      }
    }

    // Focused tasks without a running session get one reopened - unless the
    // user paused them on purpose.
    for (const task of focusedTasks) {
      if (!openByTask.has(task.id) && !task.focusPaused) {
        await openSession(task);
        repairs.push("Reopened a focus session for a focused task.");
      }
    }

    // Done tasks need a completion date.
    const doneWithout = await db.tasks
      .where("status")
      .equals("done")
      .filter((t) => t.completedAt === undefined)
      .toArray();
    for (const t of doneWithout) {
      await db.tasks.update(t.id, { completedAt: t.updatedAt });
      repairs.push("A done task had no completion date; used its last update time.");
    }
  });

  if (repairs.length > 0) {
    console.warn("[focus-manager] startup consistency repairs:", repairs);
  }
  return repairs;
}
