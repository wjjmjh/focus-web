import type { Priority } from "./types";

/**
 * The single source of priority presentation (A9): label, Tailwind classes,
 * and the equivalent hex for canvas/gradient uses. Change colors here only.
 */
export const PRIORITY_META: Record<
  Priority,
  { label: string; dot: string; text: string; hex: string }
> = {
  critical: { label: "Critical", dot: "bg-red-400", text: "text-red-400", hex: "#f87171" },
  high: { label: "High", dot: "bg-orange-400", text: "text-orange-400", hex: "#fb923c" },
  medium: { label: "Medium", dot: "bg-amber-300", text: "text-amber-300", hex: "#fcd34d" },
  low: { label: "Low", dot: "bg-sky-400", text: "text-sky-400", hex: "#38bdf8" },
  none: { label: "None", dot: "bg-zinc-600", text: "text-zinc-500", hex: "#52525b" },
};
