import { db } from "../db/database";
import type { ActivityType, TaskActivity } from "../shared/types";
import { nowIso } from "../shared/utils/time";

/** Must be called inside an open transaction covering taskActivities, or standalone. */
export function activityRecord(
  taskId: string,
  type: ActivityType,
  metadata?: Record<string, unknown>,
): TaskActivity {
  return {
    id: crypto.randomUUID(),
    taskId,
    type,
    metadata,
    createdAt: nowIso(),
  };
}

export async function logActivity(
  taskId: string,
  type: ActivityType,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await db.taskActivities.add(activityRecord(taskId, type, metadata));
}
