import { describe, expect, it } from "vitest";
import { compareSortOrder, orderForAppend, orderForInsert } from "../ordering";

const sorted = (orders: string[]) => [...orders].sort(compareSortOrder);

describe("fractional string ordering", () => {
  it("appends after the current maximum", () => {
    let orders: string[] = [];
    for (let i = 0; i < 50; i++) {
      const next = orderForAppend(orders);
      for (const existing of orders) {
        expect(compareSortOrder(existing, next)).toBeLessThan(0);
      }
      orders.push(next);
      orders = sorted(orders);
    }
  });

  it("inserts between any two neighbours without ever needing a renumber", () => {
    const orders = [orderForAppend([])];
    orders.push(orderForAppend(orders));
    // Repeatedly insert into the middle - the classic renumber trigger.
    for (let i = 0; i < 100; i++) {
      const index = 1;
      const next = orderForInsert(orders, index);
      expect(compareSortOrder(orders[index - 1], next)).toBeLessThan(0);
      expect(compareSortOrder(next, orders[index])).toBeLessThan(0);
      orders.splice(index, 0, next);
    }
    expect(sorted(orders)).toEqual(orders);
  });

  it("inserts at the head and tail", () => {
    const a = orderForInsert([], 0);
    const head = orderForInsert([a], 0);
    const tail = orderForInsert([a], 1);
    expect(compareSortOrder(head, a)).toBeLessThan(0);
    expect(compareSortOrder(a, tail)).toBeLessThan(0);
  });

  it("orders legacy numeric values before strings, stably", () => {
    expect(compareSortOrder(1000, 2000)).toBeLessThan(0);
    expect(compareSortOrder(1000, "i")).toBeLessThan(0);
    expect(compareSortOrder("i", 1000)).toBeGreaterThan(0);
  });
});
