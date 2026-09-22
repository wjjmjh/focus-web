import { db } from "../db/database";
import type { Tag } from "../shared/types";
import { nowIso } from "../shared/utils/time";
import { updateTagClocks } from "./orSet";

export async function createTag(name: string, color?: string): Promise<Tag> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A tag needs a name.");
  // Check-then-insert inside one transaction: IndexedDB serializes the
  // write transaction, so two rapid creates cannot both pass the check.
  return db.transaction("rw", [db.tags], async () => {
    const existing = await db.tags
      .filter((t) => t.name.toLowerCase() === trimmed.toLowerCase())
      .first();
    if (existing) return existing;
    const tag: Tag = { id: crypto.randomUUID(), name: trimmed, color, createdAt: nowIso() };
    await db.tags.add(tag);
    return tag;
  });
}

export async function updateTag(
  id: string,
  patch: Partial<Pick<Tag, "name" | "color">>,
): Promise<void> {
  await db.tags.update(id, patch);
}

/**
 * Deletes the tag and detaches it from every task and project. Removal goes
 * through the OR-set clocks, so a later merge with a stale replica records
 * the membership as removed instead of resurrecting it (C06).
 */
export async function deleteTag(id: string): Promise<void> {
  await db.transaction("rw", [db.tags, db.tasks, db.projects], async () => {
    await db.tasks
      .filter((t) => t.tagIds.includes(id))
      .modify((t) => {
        const next = t.tagIds.filter((tagId) => tagId !== id);
        t.tagClocks = updateTagClocks(t.tagIds, t.tagClocks, next);
        t.tagIds = next;
      });
    await db.projects
      .filter((p) => (p.tagIds ?? []).includes(id))
      .modify((p) => {
        const next = (p.tagIds ?? []).filter((tagId) => tagId !== id);
        p.tagClocks = updateTagClocks(p.tagIds ?? [], p.tagClocks, next);
        p.tagIds = next;
      });
    await db.tags.delete(id);
  });
}
