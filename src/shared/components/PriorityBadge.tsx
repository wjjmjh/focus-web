import type { Priority } from "../types";

export const PRIORITY_META: Record<Priority, { label: string; dot: string; text: string }> = {
  critical: { label: "Critical", dot: "bg-red-400", text: "text-red-400" },
  high: { label: "High", dot: "bg-orange-400", text: "text-orange-400" },
  medium: { label: "Medium", dot: "bg-amber-300", text: "text-amber-300" },
  low: { label: "Low", dot: "bg-sky-400", text: "text-sky-400" },
  none: { label: "None", dot: "bg-zinc-600", text: "text-zinc-500" },
};

export function PriorityBadge({ priority }: { priority: Priority }) {
  if (priority === "none") return null;
  const meta = PRIORITY_META[priority];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.text}`}>
      <span className={`h-2 w-2 rounded-full ${meta.dot}`} aria-hidden />
      {meta.label}
    </span>
  );
}
