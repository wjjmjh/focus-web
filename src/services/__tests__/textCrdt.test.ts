import { describe, expect, it } from "vitest";
import { applyTextEdit, crdtFromText, mergeCrdt, midpoint, textOf } from "../textCrdt";

describe("midpoint", () => {
  it("always produces a value strictly between its bounds", () => {
    expect(midpoint("", "")).toBeTruthy();
    let a = "";
    // Repeated head-inserts: midpoint(a="", b=prev) must keep shrinking.
    let b = midpoint("", "");
    for (let i = 0; i < 200; i++) {
      const m = midpoint(a, b);
      expect(m > a).toBe(true);
      expect(m < b).toBe(true);
      b = m;
    }
    // Repeated tail-inserts.
    let left = b;
    for (let i = 0; i < 200; i++) {
      const m = midpoint(left, "");
      expect(m > left).toBe(true);
      left = m;
    }
  });
});

describe("text CRDT", () => {
  it("round-trips text", () => {
    const doc = crdtFromText("Hello, world");
    expect(textOf(doc)).toBe("Hello, world");
  });

  it("applies inserts and deletes like string editing", () => {
    let doc = crdtFromText("Hello world");
    doc = applyTextEdit(doc, "Hello world", "Hello brave world");
    expect(textOf(doc)).toBe("Hello brave world");
    doc = applyTextEdit(doc, "Hello brave world", "Hello brave new world!");
    expect(textOf(doc)).toBe("Hello brave new world!");
    doc = applyTextEdit(doc, "Hello brave new world!", "Hello world!");
    expect(textOf(doc)).toBe("Hello world!");
  });

  it("random edit sequences match plain string edits", () => {
    let text = "The quick brown fox";
    let doc = crdtFromText(text);
    let rng = 42;
    const rand = (n: number) => {
      rng = (rng * 1103515245 + 12345) & 0x7fffffff;
      return rng % n;
    };
    for (let i = 0; i < 120; i++) {
      const start = rand(text.length + 1);
      const end = Math.min(text.length, start + rand(4));
      const insert = ["", "x", "ab", "Zw9"][rand(4)];
      const next = text.slice(0, start) + insert + text.slice(end);
      doc = applyTextEdit(doc, text, next);
      text = next;
      expect(textOf(doc)).toBe(text);
    }
  });

  it("merges concurrent edits from two replicas — both survive", () => {
    const base = crdtFromText("Hello world");
    // Replica A appends; replica B prepends — both diverge from base.
    const a = applyTextEdit(base, "Hello world", "Hello world from A");
    const b = applyTextEdit(base, "Hello world", "Say: Hello world");

    const mergedAB = mergeCrdt(a, b);
    const mergedBA = mergeCrdt(b, a);

    expect(textOf(mergedAB)).toBe("Say: Hello world from A");
    // Convergence: merge order must not matter.
    expect(textOf(mergedBA)).toBe(textOf(mergedAB));
  });

  it("merges a delete against a concurrent insert", () => {
    const base = crdtFromText("abc def");
    const a = applyTextEdit(base, "abc def", "abc"); // deleted " def"
    const b = applyTextEdit(base, "abc def", "abc def!"); // appended "!"
    expect(textOf(mergeCrdt(a, b))).toBe("abc!");
    expect(textOf(mergeCrdt(b, a))).toBe("abc!");
  });

  it("merge is idempotent", () => {
    const base = crdtFromText("same");
    const a = applyTextEdit(base, "same", "same but different");
    expect(textOf(mergeCrdt(a, a))).toBe("same but different");
  });
});
