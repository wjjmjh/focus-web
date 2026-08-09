/**
 * Fractional ordering. New tasks get widely spaced sortOrder values;
 * dropping between two tasks takes the midpoint. When neighbouring values
 * get too dense to split, the caller should renumber the column.
 */
export const ORDER_GAP = 1000;

/** Minimum distance between neighbours before a column needs renumbering. */
export const MIN_GAP = 1e-6;

export function orderForAppend(existing: number[]): number {
  if (existing.length === 0) return ORDER_GAP;
  return Math.max(...existing) + ORDER_GAP;
}

export function orderForPrepend(existing: number[]): number {
  if (existing.length === 0) return ORDER_GAP;
  return Math.min(...existing) - ORDER_GAP;
}

/**
 * sortOrder for inserting at `index` into a column whose current orders
 * (sorted ascending) are `orders`. Returns NaN when the gap is too dense,
 * signalling that the column must be renumbered first.
 */
export function orderForInsert(orders: number[], index: number): number {
  if (orders.length === 0) return ORDER_GAP;
  if (index <= 0) return orders[0] - ORDER_GAP;
  if (index >= orders.length) return orders[orders.length - 1] + ORDER_GAP;
  const before = orders[index - 1];
  const after = orders[index];
  if (after - before < MIN_GAP) return NaN;
  return (before + after) / 2;
}

/** Evenly respaced orders for a full column renumber. */
export function normalizedOrders(count: number): number[] {
  return Array.from({ length: count }, (_, i) => (i + 1) * ORDER_GAP);
}
