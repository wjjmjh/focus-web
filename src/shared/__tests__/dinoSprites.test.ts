import { describe, expect, it } from "vitest";
import { DIFFICULTIES, DIFFICULTY_META } from "../difficulty";

describe("difficulty bestiary", () => {
  it("has a complete, well-formed sprite for every level", () => {
    expect(DIFFICULTIES).toEqual(["easy", "medium", "hard", "brutal", "boss"]);
    for (const d of DIFFICULTIES) {
      const meta = DIFFICULTY_META[d];
      expect(meta.name.length).toBeGreaterThan(0);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.quip.length).toBeGreaterThan(0);
      expect(meta.sprite.length).toBeGreaterThan(8);
      // Every row has the same width - a ragged grid draws garbage.
      const width = meta.sprite[0].length;
      for (const row of meta.sprite) expect(row.length).toBe(width);
      // Every non-transparent pixel has a color defined.
      const used = new Set(meta.sprite.join("").replace(/\./g, ""));
      expect(used.size).toBeGreaterThan(0);
      for (const ch of used) {
        expect(meta.colors[ch], `color for "${ch}" in ${d}`).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it("every dino is a distinct species", () => {
    const names = DIFFICULTIES.map((d) => DIFFICULTY_META[d].name);
    expect(new Set(names).size).toBe(names.length);
    const sprites = DIFFICULTIES.map((d) => DIFFICULTY_META[d].sprite.join("\n"));
    expect(new Set(sprites).size).toBe(sprites.length);
  });
});
