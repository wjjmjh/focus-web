import { db } from "../db/database";
import type { Tag } from "../shared/types";
import { nowIso } from "../shared/utils/time";

export async function createTag(name: string, color?: string): Promise<Tag> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A tag needs a name.");
  const existing = await db.tags
    .filter((t) => t.name.toLowerCase() === trimmed.toLowerCase())
    .first();
  if (existing) return existing;
  const tag: Tag = { id: crypto.randomUUID(), name: trimmed, color, createdAt: nowIso() };
  await db.tags.add(tag);
  return tag;
}

export async function updateTag(
  id: string,
  patch: Partial<Pick<Tag, "name" | "color">>,
): Promise<void> {
  await db.tags.update(id, patch);
}

/** Deletes the tag and detaches it from every task; the tasks stay. */
export async function deleteTag(id: string): Promise<void> {
  await db.transaction("rw", [db.tags, db.tasks], async () => {
    await db.tasks
      .filter((t) => t.tagIds.includes(id))
      .modify((t) => {
        t.tagIds = t.tagIds.filter((tagId) => tagId !== id);
      });
    await db.tags.delete(id);
  });
}
