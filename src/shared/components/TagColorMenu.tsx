import { useEffect, useRef } from "react";
import { TAG_PALETTE } from "../tagPalette";

/**
 * Fixed-position swatch popover for recoloring a tag, anchored to the chip
 * that opened it. Fixed positioning (like the date picker's popover) keeps
 * it visible from inside the scrolling task panel and dialogs.
 */
export function TagColorMenu({
  anchor,
  value,
  onPick,
  onClose,
}: {
  anchor: DOMRect;
  value?: string;
  onPick: (color: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Capture phase + stop: Escape closes the swatches, not the panel.
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const WIDTH = 196;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - WIDTH - 8));
  const pos =
    window.innerHeight - anchor.bottom > 110
      ? { left, top: anchor.bottom + 6 }
      : { left, bottom: window.innerHeight - anchor.top + 6 };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Tag color"
      className="fixed z-50 rounded-xl border border-edge bg-card p-3 shadow-xl"
      style={pos}
    >
      <div className="grid grid-cols-6 gap-2">
        {TAG_PALETTE.map((c) => (
          <button
            key={c.value}
            type="button"
            role="menuitem"
            title={c.name}
            aria-label={c.name}
            onClick={() => onPick(c.value)}
            className={`h-6 w-6 rounded-full transition-transform hover:scale-110 ${
              value === c.value ? "ring-2 ring-white/90 ring-offset-2 ring-offset-card" : ""
            }`}
            style={{ backgroundColor: c.value }}
          />
        ))}
      </div>
    </div>
  );
}
