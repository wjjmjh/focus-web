import { getSettings } from "../../services/settingsService";
import { moveTask } from "../../services/taskService";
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
): Promise<void> {
  return enqueue(async () => {
    try {
      const { task, completed } = await moveTask(taskId, toStatus, targetIndex);
      if (completed) {
        const settings = await getSettings();
        if (settings.celebrationsEnabled) {
          useUiStore.getState().celebrate(task.priority);
        }
      }
    } catch (err) {
      reportError(err, "The task could not be moved. Your existing data has not been changed.");
    }
  });
}
