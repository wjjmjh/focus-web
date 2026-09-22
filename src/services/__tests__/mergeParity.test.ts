import { describe, expect, it } from "vitest";
import rawFixtures from "../../../server/testdata/merge_fixtures.json";
import type { TagClocks, TextCrdtElement } from "../../shared/types";
import { mergeCrdt, textOf } from "../textCrdt";

/**
 * Shared fixtures (A6): the same cases run against the Go server's merge
 * implementations (server/main_test.go). If either side changes semantics,
 * one of the two suites fails.
 */
interface Fixtures {
  textCrdt: { name: string; a: TextCrdtElement[]; b: TextCrdtElement[]; expectedText: string }[];
  tagSets: {
    name: string;
    server: TagClocks;
    client: TagClocks;
    expectedMembers: string[];
  }[];
}

const fixtures = rawFixtures as unknown as Fixtures;

/** The client-side statement of the server's tag-set merge rule. */
function mergeTagSetsClient(a: TagClocks, b: TagClocks): string[] {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  const members: string[] = [];
  for (const id of ids) {
    const add = Math.max(a[id]?.a ?? 0, b[id]?.a ?? 0);
    const remove = Math.max(a[id]?.r ?? 0, b[id]?.r ?? 0);
    if (add >= remove && add > 0) members.push(id);
  }
  return members.sort();
}

describe("client/server merge parity (A6)", () => {
  for (const c of fixtures.textCrdt) {
    it(`text: ${c.name}`, () => {
      expect(textOf(mergeCrdt(c.a, c.b))).toBe(c.expectedText);
      expect(textOf(mergeCrdt(c.b, c.a))).toBe(c.expectedText);
    });
  }
  for (const c of fixtures.tagSets) {
    it(`tags: ${c.name}`, () => {
      expect(mergeTagSetsClient(c.server, c.client)).toEqual([...c.expectedMembers].sort());
    });
  }
});
