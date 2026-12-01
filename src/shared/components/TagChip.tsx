import type { Tag } from "../types";

const FALLBACK = "#71717a";

/**
 * Tag pill. With `onPick` the name becomes a button reporting its own rect,
 * where the tag editor anchors the color swatches.
 */
export function TagChip({
  tag,
  onRemove,
  onPick,
}: {
  tag: Tag;
  onRemove?: () => void;
  onPick?: (anchor: DOMRect) => void;
}) {
  const color = tag.color ?? FALLBACK;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
      style={{ backgroundColor: `${color}1a`, color }}
    >
      {onPick ? (
        <button
          type="button"
          onClick={(e) => onPick(e.currentTarget.getBoundingClientRect())}
          title="Change color"
          aria-label={`Change color of tag ${tag.name}`}
          className="decoration-dotted underline-offset-2 hover:underline"
        >
          {tag.name}
        </button>
      ) : (
        tag.name
      )}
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
