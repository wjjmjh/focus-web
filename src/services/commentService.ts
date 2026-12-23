import { db } from "../db/database";
import type { Comment } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { logActivity } from "./activity";
import {
  scheduleThumbnail,
  stagedAttachmentRow,
  type StagedUpload,
} from "./attachmentService";
import { getCurrentUser } from "./sync/index";

/**
 * Task comments. Rows sync like every other table; file uploads are staged
 * by the composer (bytes first) and become ordinary attachment rows -
 * tagged with the comment's id - the moment the comment is posted, so the
 * existing storage, thumbnail, backup, and deferred-cleanup paths all
 * apply unchanged.
 */

export async function addComment(
  taskId: string,
  text: string,
  staged: StagedUpload[] = [],
): Promise<Comment> {
  const task = await db.tasks.get(taskId);
  if (!task) throw new Error("This task no longer exists.");
  const user = getCurrentUser();
  const comment: Comment = {
    id: crypto.randomUUID(),
    taskId,
    projectId: task.projectId,
    ...(user ? { authorId: user.id, authorName: user.username } : {}),
    text,
    createdAt: nowIso(),
  };
  const rows = staged.map((s) => stagedAttachmentRow(s, task, comment.id));
  await db.transaction("rw", [db.comments, db.attachments], async () => {
    await db.comments.add(comment);
    if (rows.length > 0) await db.attachments.bulkAdd(rows);
  });
  await logActivity(taskId, "comment_added", {});
  for (let i = 0; i < rows.length; i++) {
    scheduleThumbnail(rows[i].id, rows[i].storageKey, staged[i].file);
  }
  return comment;
}

export async function updateCommentText(commentId: string, text: string): Promise<void> {
  await db.comments.update(commentId, { text, editedAt: nowIso() });
}

/**
 * Deletes the comment and its attachment rows in one transaction. The
 * synced attachment tombstones make the server queue the object bytes for
 * its deferred, idempotent cleanup (D01) - same path as any attachment.
 */
export async function deleteComment(commentId: string): Promise<void> {
  const comment = await db.comments.get(commentId);
  if (!comment) return;
  await db.transaction("rw", [db.comments, db.attachments], async () => {
    await db.attachments.where("commentId").equals(commentId).delete();
    await db.comments.delete(commentId);
  });
  await logActivity(comment.taskId, "comment_removed", {});
}
