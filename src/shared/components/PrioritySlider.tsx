import type { Priority } from "../types";
import { PRIORITY_META } from "./PriorityBadge";

const ORDER: Priority[] = ["none", "low", "medium", "high", "critical"];

const SPECTRUM = `linear-gradient(to right, ${ORDER.map((p) => PRIORITY_META[p].hex).join(", ")})`;

/**
 * Priority as a discrete slider over the color spectrum: drag the thumb,
 * click anywhere on the track, use arrow keys, or click a stop label.
 */
export function PrioritySlider({
  value,
  onChange,
}: {
  value: Priority;
  onChange: (next: Priority) => void;
}) {
  const idx = ORDER.indexOf(value);

  return (
    <div>
      <div className="relative flex h-6 items-center">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 h-1.5 rounded-full opacity-80"
          style={{ background: SPECTRUM }}
        />
        {ORDER.map((p, i) => (
          <span
            key={p}
            aria-hidden
            className="pointer-events-none absolute h-[3px] w-[3px] rounded-full bg-black/50"
            style={{ left: `calc(${(i / (ORDER.length - 1)) * 100}% + ${8 - (i / (ORDER.length - 1)) * 16}px - 1.5px)` }}
          />
        ))}
        <input
          type="range"
          min={0}
          max={ORDER.length - 1}
          step={1}
          value={idx}
          onChange={(e) => onChange(ORDER[Number(e.target.value)])}
          aria-label="Priority"
          aria-valuetext={PRIORITY_META[value].label}
          className="priority-slider relative w-full"
          style={{ "--thumb-color": PRIORITY_META[value].hex } as React.CSSProperties}
        />
      </div>
      <div className="mt-1 flex justify-between">
        {ORDER.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onChange(p)}
            className={`text-[11px] font-medium first:text-left last:text-right ${
              p === value ? PRIORITY_META[p].text : "text-zinc-600 hover:text-zinc-400"
            }`}
          >
            {PRIORITY_META[p].label}
          </button>
        ))}
      </div>
    </div>
  );
}
