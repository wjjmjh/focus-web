/**
 * The tag color palette: a curated set of swatches instead of a free color
 * picker. Chips render the color as text over a ~10% tint of itself, so
 * every entry is a bright 400-level value that stays readable on the dark
 * surfaces — no contrast math needed anywhere.
 */
export interface TagColor {
  value: string;
  name: string;
}

export const TAG_PALETTE: TagColor[] = [
  { value: "#f87171", name: "Red" },
  { value: "#fb923c", name: "Orange" },
  { value: "#fbbf24", name: "Amber" },
  { value: "#a3e635", name: "Lime" },
  { value: "#34d399", name: "Emerald" },
  { value: "#2dd4bf", name: "Teal" },
  { value: "#38bdf8", name: "Sky" },
  { value: "#818cf8", name: "Indigo" },
  { value: "#a78bfa", name: "Violet" },
  { value: "#e879f9", name: "Fuchsia" },
  { value: "#fb7185", name: "Rose" },
  { value: "#a1a1aa", name: "Gray" },
];

/**
 * Deterministic default for a newly created tag, hashed from its name so
 * the same tag name lands on the same color on every device. Gray (the
 * last entry) is left out: an automatic color should be colorful —
 * muting a tag is a choice.
 */
export function defaultTagColor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return TAG_PALETTE[Math.abs(hash) % (TAG_PALETTE.length - 1)].value;
}
