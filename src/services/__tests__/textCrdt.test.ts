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

describe("position growth (server rejects positions over 10k chars)", () => {
  const maxPosLen = (doc: ReturnType<typeof crdtFromText>) =>
    Math.max(...doc.map((el) => el.p.length));

  it("keeps positions flat when converting a long legacy description", () => {
    const doc = crdtFromText("x".repeat(5000));
    // Old chained-midpoint conversion crossed 200 chars at ~1k characters.
    expect(maxPosLen(doc)).toBeLessThanOrEqual(12);
    expect(textOf(doc)).toBe("x".repeat(5000));
  });

  it("crdtFromText is deterministic and strictly ordered", () => {
    const text = "deterministic legacy conversion";
    const a = crdtFromText(text);
    const b = crdtFromText(text);
    expect(a).toEqual(b);
    for (let i = 1; i < a.length; i++) expect(a[i].p > a[i - 1].p).toBe(true);
  });

  it("gives a long paste positions as flat as a single character", () => {
    let doc = crdtFromText("intro");
    doc = applyTextEdit(doc, "intro", "intro" + "y".repeat(2000));
    expect(textOf(doc)).toBe("intro" + "y".repeat(2000));
    // base + 3-digit run index + 14-char unique suffix, with margin.
    expect(maxPosLen(doc)).toBeLessThanOrEqual(30);
  });

  it("keeps positions short across hundreds of end-of-text edits", () => {
    let text = "note";
    let doc = crdtFromText(text);
    for (let i = 0; i < 300; i++) {
      const next = text + "abc"[i % 3];
      doc = applyTextEdit(doc, text, next);
      text = next;
    }
    expect(textOf(doc)).toBe(text);
    // Old allocator grew ~1 char per ~5.6 appends (~68 chars by now); the
    // raise-a-digit allocator grows ~1 char per 36 appends.
    expect(maxPosLen(doc)).toBeLessThanOrEqual(40);
  });

  it("refuses inserts once accumulated edit history outgrows a sync record", () => {
    // Write MAX_TEXT_CHARS, delete it all (tombstones stay), then refill:
    // the document now holds ~200k elements of history behind empty text.
    const full = "x".repeat(100_000);
    let doc = crdtFromText(full);
    doc = applyTextEdit(doc, full, "");
    expect(textOf(doc)).toBe("");
    expect(() => applyTextEdit(doc, "", full)).toThrow(/edit history/);
    // Deletions (and no-ops) must stay possible so the document is reducible.
    expect(() => applyTextEdit(doc, "", "")).not.toThrow();
  });

  it("keeps positions short when repeatedly typing at the same mid-document spot", () => {
    let text = "start|end";
    let doc = crdtFromText(text);
    for (let i = 0; i < 300; i++) {
      const cut = text.indexOf("|");
      const next = text.slice(0, cut) + "ab"[i % 2] + text.slice(cut);
      doc = applyTextEdit(doc, text, next);
      text = next;
    }
    expect(textOf(doc)).toBe(text);
    expect(maxPosLen(doc)).toBeLessThanOrEqual(40);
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

  it("merges concurrent edits from two replicas - both survive", () => {
    const base = crdtFromText("Hello world");
    // Replica A appends; replica B prepends - both diverge from base.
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

describe("unicode edits (code points beyond the BMP)", () => {
  const roundTrip = (before: string, after: string) => {
    const doc = crdtFromText(before);
    return textOf(applyTextEdit(doc, before, after));
  };

  // The three cases reproduced in the repository review.
  it("deletes a lone emoji", () => {
    expect(roundTrip("😀", "")).toBe("");
  });
  it("replaces text after an emoji", () => {
    expect(roundTrip("😀a", "😀b")).toBe("😀b");
  });
  it("appends after a trailing emoji", () => {
    expect(roundTrip("Hi 😀", "Hi 😀!")).toBe("Hi 😀!");
  });

  it("handles skin tones, ZWJ sequences, flags, and combining marks", () => {
    expect(roundTrip("👍🏽 ok", "👍🏽 done")).toBe("👍🏽 done");
    expect(roundTrip("a👩‍👩‍👧‍👦b", "ab")).toBe("ab");
    expect(roundTrip("🇩🇪 plan", "🇩🇪 plan!")).toBe("🇩🇪 plan!");
    expect(roundTrip("café", "cafés")).toBe("cafés");
    expect(roundTrip("中文說明", "中文的說明")).toBe("中文的說明");
  });

  it("inserts into the middle of emoji-heavy text", () => {
    expect(roundTrip("🎯🎯🎯", "🎯🎯X🎯")).toBe("🎯🎯X🎯");
  });

  it("merges concurrent emoji edits convergently", () => {
    const base = crdtFromText("plan 😀 done");
    const a = applyTextEdit(base, "plan 😀 done", "plan 😀🎉 done");
    const b = applyTextEdit(base, "plan 😀 done", "plan 😀 done!");
    expect(textOf(mergeCrdt(a, b))).toBe(textOf(mergeCrdt(b, a)));
    expect(textOf(mergeCrdt(a, b))).toBe("plan 😀🎉 done!");
  });

  it("degrades to a partial edit instead of crashing on a stale caller", () => {
    const doc = crdtFromText("ab");
    // oldText claims more characters than the document has.
    expect(() => applyTextEdit(doc, "abcd", "x")).not.toThrow();
  });
});
