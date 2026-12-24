import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { trapTab } from "./focusTrap";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}


export function Dialog({ title, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Focus returns to the opener when the dialog closes (U03).
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (ref.current) trapTab(ref.current, e);
      if (e.key === "Escape") {
        // An open picker popover owns this Escape (both handlers listen on
        // window in the capture phase, so stopPropagation cannot arbitrate).
        if (document.querySelector("[data-picker-open]")) return;
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    // Focus the dialog only when nothing inside it (e.g. an autofocused
    // input) already has focus.
    if (ref.current && !ref.current.contains(document.activeElement)) {
      ref.current.focus();
    }
    return () => {
      window.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="w-full max-w-md rounded-xl bg-card p-5 shadow-xl ring-1 ring-edge outline-none"
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="Close dialog"
            title="Close"
            onClick={onClose}
            className="-m-1 shrink-0 rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

interface ConfirmDialogProps {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  destructive,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog title={title} onClose={onCancel}>
      <div className="mb-4 text-sm text-zinc-400">{body}</div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            destructive ? "bg-red-500 text-white hover:bg-red-600" : "bg-white text-zinc-900 hover:bg-zinc-300"
          }`}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
