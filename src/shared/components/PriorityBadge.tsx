import type { Priority } from "../types";

// Re-exported for existing importers; the definition lives in shared/priority (A9).
export { PRIORITY_META } from "../priority";
import { PRIORITY_META } from "../priority";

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
