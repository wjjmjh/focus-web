import type { TagClocks } from "../shared/types";
import { hlcNow } from "./clock";

/**
 * Timestamp-based membership bookkeeping for tags (LWW-element-set with
 * add-wins ties - NOT a causal observed-remove OR-Set). Alongside the
 * visible `tagIds` array, rows carry `tagClocks: {tagId: {a, r?}}` - the
 * HLC of the latest add and (if any) the latest remove of each tag. The
 * server merges element-wise (max of each clock) and a tag is a member iff
 * `a >= r`.
 *
 * Consequences, deliberately accepted (C07):
 *  - Concurrent adds from two devices both survive (each side's `a` merges).
 *  - A concurrent add and remove of the same tag is decided by timestamp,
 *    add winning ties - a remove stamped later beats an unseen earlier add.
 *    True causal add-wins semantics would need per-add identifiers; the
 *    product behavior ("last action wins, ties keep the tag") matches how
 *    tags are actually used here.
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
