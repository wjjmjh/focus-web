import { getSettings } from "../../services/settingsService";
import { moveTask } from "../../services/taskService";
import { DIFFICULTY_META } from "../../shared/difficulty";
import type { TaskStatus } from "../../shared/types";
import { reportError, useUiStore } from "../../store/uiStore";

/**
 * Move operations run strictly one after another so rapid consecutive drags
 * never interleave their transactions.
 */
let moveQueue: Promise<void> = Promise.resolve();

function enqueue<T>(op: () => Promise<T>): Promise<T> {
  const result = moveQueue.then(op);
  moveQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Single entry point every surface uses to move a task. Fires the completion
 * celebration on explicit user completions. Any number of tasks may be in
 * Focus, so moves into Focus need no confirmation.
 */
export function requestMove(
  taskId: string,
  toStatus: TaskStatus,
  targetIndex?: number,
): Promise<boolean> {
  return enqueue(async () => {
    try {
      const { task, completed } = await moveTask(taskId, toStatus, targetIndex);
      if (completed) {
        const settings = await getSettings();
        if (settings.celebrationsEnabled) {
          useUiStore.getState().celebrate(task.priority, task.difficulty);
          // Completing a dino task defeats its dino - say so.
          if (task.difficulty) {
            useUiStore.getState().showNotice({
              message: `${DIFFICULTY_META[task.difficulty].name} defeated!`,
            });
          }
        }
      }
      return true;
    } catch (err) {
      reportError(err, "The task could not be moved. Your existing data has not been changed.");
      // The caller rolls its optimistic layout back on false (C10).
      return false;
    }
  });
}
