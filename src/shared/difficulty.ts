import type { Difficulty } from "./types";

/**
 * The difficulty bestiary: hand-pixeled 8-bit dinosaurs, one per level,
 * ranked by how hard they are to defeat. Drawn as pixel maps rendered to
 * SVG rects (crispEdges), so they look genuinely 8-bit, scale cleanly and
 * stay identical on every platform - emoji dinos are neither 8-bit nor
 * consistent across OSes, and Unicode only has two of them anyway.
 *
 * The five tiers follow a threat ramp of increasing color intensity:
 * green, yellow, orange, red, violet - calm to boss fight at a glance.
 *
 * Map legend: "." is transparent; any other character is looked up in the
 * dino's color table.
 */
export interface DinoMeta {
  /** Difficulty label shown in pickers. */
  label: string;
  /** The species - what you are up against. */
  name: string;
  /** Playful one-liner for tooltips. */
  quip: string;
  sprite: string[];
  colors: Record<string, string>;
}

export const DIFFICULTIES: Difficulty[] = ["easy", "medium", "hard", "brutal", "boss"];

export const DIFFICULTY_META: Record<Difficulty, DinoMeta> = {
  easy: {
    label: "Easy",
    name: "Hatchling",
    quip: "a quick snack",
    sprite: [
      "......BBBB......",
      ".....BBBBBB.....",
      ".....BEBBBB.....",
      ".....BBBBKK.....",
      ".....BBBBB......",
      "....SBBBBS......",
      "...SSSBBSSS.....",
      "...SSCSSSSS.....",
      "...SSSSSCSS.....",
      "...SSSSSSSS.....",
      "....SSSSSS......",
    ],
    colors: { B: "#4ade80", E: "#052e16", K: "#fb923c", S: "#d1fae5", C: "#86efac" },
  },
  medium: {
    label: "Medium",
    name: "Raptor",
    quip: "fast and bitey",
    sprite: [
      "...........BBBB.",
      "..........BBBBBB",
      "..........BWEBBB",
      "..........BBBBB.",
      "..........BDD...",
      "BB.......BBBB...",
      ".BBB...BBBBBBL..",
      "..BBBBBBBBBBLL..",
      "....BBBBBBBBL...",
      "......BBB.BB....",
      "......BB...BB...",
      "......D.....DD..",
    ],
    colors: { B: "#facc15", W: "#ffffff", E: "#422006", D: "#a16207", L: "#fef08a" },
  },
  hard: {
    label: "Hard",
    name: "Triceratops",
    quip: "armored - bring tools",
    sprite: [
      "......FFFF......",
      ".....FFFFFF.....",
      "....FFBBBBB.HH..",
      "....FBBEBBBHH...",
      "....FBBBBBBBH...",
      "BB..FBBBBBBB....",
      ".BBBBBBBBBBBB...",
      "..BBBBBBBBBBB...",
      "..BBBBBBBBBB....",
      "...BBBBBBBBB....",
      "...BB..BB..B....",
      "...DD..DD..D....",
    ],
    colors: { B: "#fb923c", F: "#c2410c", H: "#ffedd5", E: "#431407", D: "#9a3412" },
  },
  brutal: {
    label: "Brutal",
    name: "Ankylosaurus",
    quip: "a walking tank",
    sprite: [
      ".....S..S..S....",
      "....AAAAAAAAAA..",
      "...AAAAAAAAAAAA.",
      "..AAAAAAAAAAAA..",
      "DD.BBBBBBBBBBBBB",
      "DD.BBBBBBBBBBBEB",
      "...BBBBBBBBBBBB.",
      "...BB..BB..BB...",
      "...DD..DD..DD...",
    ],
    colors: { B: "#f87171", A: "#b91c1c", S: "#fecaca", E: "#450a0a", D: "#991b1b" },
  },
  boss: {
    label: "Boss",
    name: "T-Rex",
    quip: "the boss fight",
    sprite: [
      "..........BBBBB.",
      ".........BBBBBBB",
      ".........BWEBBBB",
      ".........BBBBBBB",
      ".........BDTDT..",
      ".........BBBB...",
      "B.......BBBBB...",
      "BB.....BBBBBLL..",
      ".BBB..BBBBBBLL..",
      "..BBBBBBBBBBL...",
      "...BBBBBBBBB....",
      "....BBB..BB.....",
      "....DD...DD.....",
    ],
    colors: { B: "#c084fc", W: "#ffffff", E: "#3b0764", D: "#7e22ce", T: "#ffffff", L: "#e9d5ff" },
  },
};
