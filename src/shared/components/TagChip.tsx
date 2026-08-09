import type { Tag } from "../types";

const FALLBACK = "#71717a";

export function TagChip({ tag, onRemove }: { tag: Tag; onRemove?: () => void }) {
  const color = tag.color ?? FALLBACK;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ backgroundColor: `${color}1a`, color }}
    >
      {tag.name}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove tag ${tag.name}`}
          className="ml-0.5 opacity-60 hover:opacity-100"
        >
          ×
        </button>
      )}
    </span>
  );
}
