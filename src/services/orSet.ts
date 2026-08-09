import type { TagClocks } from "../shared/types";
import { hlcNow } from "./clock";

/**
 * Add-wins OR-Set bookkeeping for tag memberships. Alongside the visible
 * `tagIds` array, rows carry `tagClocks: {tagId: {a, r?}}` — the clock of
 * the latest add and (if any) the latest remove of each tag. The server
 * merges these element-wise (max of each clock; member iff a >= r), so
 * concurrent tag additions from two devices both survive instead of one
 * array overwriting the other.
 */
export function updateTagClocks(
  prevTagIds: string[],
  prevClocks: TagClocks | undefined,
  nextTagIds: string[],
): TagClocks {
  const clocks: TagClocks = { ...(prevClocks ?? {}) };
  const before = new Set(prevTagIds);
  const after = new Set(nextTagIds);
  for (const id of nextTagIds) {
    if (!before.has(id) || !clocks[id]) {
      clocks[id] = { ...(clocks[id] ?? {}), a: hlcNow() };
    }
  }
  for (const id of prevTagIds) {
    if (!after.has(id)) {
      clocks[id] = { ...(clocks[id] ?? { a: 0 }), r: hlcNow() };
    }
  }
  return clocks;
}

/** Initial clocks for a freshly created row's tags. */
export function seedTagClocks(tagIds: string[]): TagClocks {
  const clocks: TagClocks = {};
  for (const id of tagIds) clocks[id] = { a: hlcNow() };
  return clocks;
}
