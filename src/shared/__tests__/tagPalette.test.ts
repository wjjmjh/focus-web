import { describe, expect, it } from "vitest";
import { TAG_PALETTE, defaultTagColor } from "../tagPalette";

describe("tag palette", () => {
  it("holds distinct, named, valid hex colors", () => {
    const values = TAG_PALETTE.map((c) => c.value);
    expect(new Set(values).size).toBe(TAG_PALETTE.length);
    for (const c of TAG_PALETTE) {
      expect(c.value).toMatch(/^#[0-9a-f]{6}$/);
      expect(c.name.length).toBeGreaterThan(0);
    }
  });

  it("assigns new tags a deterministic palette color, never gray", () => {
    const gray = TAG_PALETTE[TAG_PALETTE.length - 1].value;
    const values = new Set(TAG_PALETTE.map((c) => c.value));
    for (const name of ["frontend", "backend", "urgent", "home", "деплой", "日本語"]) {
      const color = defaultTagColor(name);
      expect(defaultTagColor(name)).toBe(color); // same name → same color
      expect(values.has(color)).toBe(true);
      expect(color).not.toBe(gray);
    }
  });
});
