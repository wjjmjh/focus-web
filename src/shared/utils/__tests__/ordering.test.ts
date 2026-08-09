import { describe, expect, it } from "vitest";
import {
  ORDER_GAP,
  normalizedOrders,
  orderForAppend,
  orderForInsert,
  orderForPrepend,
} from "../ordering";

describe("fractional ordering", () => {
  it("appends with a gap", () => {
    expect(orderForAppend([])).toBe(ORDER_GAP);
    expect(orderForAppend([1000, 2000])).toBe(3000);
  });

  it("prepends with a gap", () => {
    expect(orderForPrepend([])).toBe(ORDER_GAP);
    expect(orderForPrepend([1000, 2000])).toBe(0);
  });

  it("inserts at the midpoint", () => {
    expect(orderForInsert([1000, 2000], 1)).toBe(1500);
  });

  it("inserts at the edges", () => {
    expect(orderForInsert([1000, 2000], 0)).toBe(0);
    expect(orderForInsert([1000, 2000], 2)).toBe(3000);
    expect(orderForInsert([], 0)).toBe(ORDER_GAP);
  });

  it("signals NaN when neighbours are too dense to split", () => {
    const a = 1000;
    const b = 1000 + 1e-9;
    expect(Number.isNaN(orderForInsert([a, b], 1))).toBe(true);
  });

  it("normalizes to evenly spaced values", () => {
    expect(normalizedOrders(3)).toEqual([1000, 2000, 3000]);
  });
});
