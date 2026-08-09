import { positionBetween } from "../../services/textCrdt";

/**
 * Fractional string ordering. Sort orders are unique base-36 fraction
 * strings; a key can always be generated between any two neighbours, so
 * columns never need renumbering (and no renumber can race a concurrent
 * insert from another device).
 *
 * Legacy rows carry numeric sort orders until the startup migration
 * converts them; compareSortOrder tolerates the mix in the meantime.
 */

export function compareSortOrder(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1; // legacy numbers sort first, stably
  if (typeof b === "number") return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function orderForAppend(existing: string[]): string {
  if (existing.length === 0) return positionBetween("", "");
  const last = [...existing].sort(compareSortOrder)[existing.length - 1];
  return positionBetween(typeof last === "string" ? last : "", "");
}

/**
 * sortOrder for inserting at `index` into a column whose current orders
 * (sorted ascending) are `orders`.
 */
export function orderForInsert(orders: string[], index: number): string {
  if (orders.length === 0) return positionBetween("", "");
  const before = index > 0 ? orders[index - 1] : "";
  const after = index < orders.length ? orders[index] : "";
  return positionBetween(
    typeof before === "string" ? before : "",
    typeof after === "string" ? after : "",
  );
}
