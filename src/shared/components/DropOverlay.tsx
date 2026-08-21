import { Upload } from "lucide-react";

/**
 * Full-surface "drop files here" cue shown while OS files hover over a
 * drop target. Pointer events pass through so the target underneath still
 * receives the drop; the parent must be positioned (`relative`).
 */
export function DropOverlay({ label, hint }: { label: string; hint?: string }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-50 flex flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-emerald-400/70 bg-emerald-500/10 text-emerald-200 backdrop-blur-[1px]"
    >
      <Upload className="h-6 w-6" aria-hidden />
      <span className="text-sm font-medium">{label}</span>
      {hint && <span className="text-xs text-emerald-200/70">{hint}</span>}
    </div>
  );
}
