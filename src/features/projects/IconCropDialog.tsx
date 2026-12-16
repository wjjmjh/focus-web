import { ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { reportError } from "../../store/uiStore";
import {
  applyPan,
  applyZoom,
  coverScale,
  cropSourceRect,
  encodeIconCrop,
  initialCrop,
  MAX_ZOOM,
  type CropState,
  type IconSource,
} from "./projectIcon";

/** Side of the square crop frame, px. */
const FRAME = 240;
/** Dimmed margin around the frame where the image stays visible. */
const PAD = 24;

/**
 * Avatar-style cropper: a fixed square frame, the picture pans underneath
 * (drag) and zooms (wheel or slider) around a stable point. Layered above
 * the project dialog with the picker convention: `data-picker-open` makes
 * the dialog below ignore Escape, and this layer handles it itself.
 */
export function IconCropDialog({
  source,
  name,
  onSave,
  onCancel,
}: {
  source: IconSource;
  name: string;
  onSave: (dataUrl: string) => void;
  onCancel: () => void;
}) {
  const [crop, setCrop] = useState<CropState>(() =>
    initialCrop(source.width, source.height, FRAME),
  );
  const areaRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  // React registers wheel listeners passively; zooming must prevent the
  // page behind the dialog from scrolling, so attach non-passively.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = area.getBoundingClientRect();
      setCrop((c) =>
        applyZoom(
          c,
          c.z * Math.exp(-e.deltaY * 0.002),
          source.width,
          source.height,
          FRAME,
          e.clientX - rect.left - PAD,
          e.clientY - rect.top - PAD,
        ),
      );
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, [source.width, source.height]);

  const scale = coverScale(source.width, source.height, FRAME) * crop.z;
  const dispW = source.width * scale;
  const dispH = source.height * scale;
  // Sidebar-sized live preview: the same view scaled down to 16px.
  const k = 16 / FRAME;

  const save = () => {
    try {
      const { sx, sy, side } = cropSourceRect(crop, source.width, source.height, FRAME);
      onSave(encodeIconCrop(source.image, sx, sy, side));
    } catch (err) {
      reportError(err, "That image could not be used as an icon.");
    }
  };

  return (
    <div
      data-picker-open
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      onKeyDown={(e) => {
        // Enter confirms the crop; it must never submit the project form
        // this layer is mounted inside.
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Adjust icon"
        className="rounded-xl bg-card p-5 shadow-xl ring-1 ring-edge"
      >
        <h2 className="mb-1 text-lg font-semibold">Adjust icon</h2>
        <p className="mb-3 text-xs text-zinc-500">Drag to position; scroll or slide to zoom.</p>
        <div
          ref={areaRef}
          aria-label="Crop area"
          className="relative touch-none overflow-hidden rounded-lg bg-black/40"
          style={{ width: FRAME + PAD * 2, height: FRAME + PAD * 2 }}
          onPointerDown={(e) => {
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId) return;
            const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
            drag.current = { id: d.id, x: e.clientX, y: e.clientY };
            setCrop((c) => applyPan(c, dx, dy, source.width, source.height, FRAME));
          }}
          onPointerUp={() => {
            drag.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragging(false);
          }}
        >
          <img
            src={source.url}
            alt=""
            draggable={false}
            className={`absolute max-w-none select-none ${dragging ? "" : "transition-transform duration-75"}`}
            style={{
              width: dispW,
              height: dispH,
              transform: `translate(${PAD + crop.x}px, ${PAD + crop.y}px)`,
              cursor: dragging ? "grabbing" : "grab",
            }}
          />
          {/* The frame: rounded like the rendered icon, dimming outside. */}
          <div
            aria-hidden
            className="pointer-events-none absolute rounded-xl ring-1 ring-white/60 shadow-[0_0_0_999px_rgba(9,9,11,0.72)]"
            style={{ left: PAD, top: PAD, width: FRAME, height: FRAME }}
          />
        </div>
        <div className="mt-3 flex items-center gap-2">
          <ZoomOut className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
          <input
            type="range"
            aria-label="Zoom"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.z}
            onChange={(e) =>
              setCrop((c) =>
                applyZoom(c, Number(e.target.value), source.width, source.height, FRAME),
              )
            }
            className="flex-1 accent-emerald-500"
          />
          <ZoomIn className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
        </div>
        {/* How it will actually look, at sidebar size. */}
        <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/30 px-3 py-2 text-sm text-zinc-300">
          <span className="relative h-4 w-4 shrink-0 overflow-hidden rounded">
            <img
              src={source.url}
              alt=""
              aria-hidden
              draggable={false}
              className="absolute max-w-none"
              style={{
                width: dispW * k,
                height: dispH * k,
                transform: `translate(${crop.x * k}px, ${crop.y * k}px)`,
              }}
            />
          </span>
          <span className="max-w-56 truncate">{name}</span>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
          >
            Use icon
          </button>
        </div>
      </div>
    </div>
  );
}
