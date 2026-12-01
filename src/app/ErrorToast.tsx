import { useEffect } from "react";
import { useUiStore } from "../store/uiStore";

/**
 * Errors persist until dismissed - a message the user must act on cannot
 * be allowed to vanish mid-read (U07). Action notices (e.g. "Task
 * archived · Undo") auto-hide after their undo window.
 */
export function ErrorToast() {
  const message = useUiStore((s) => s.errorMessage);
  const clearError = useUiStore((s) => s.clearError);
  const notice = useUiStore((s) => s.notice);
  const clearNotice = useUiStore((s) => s.clearNotice);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(clearNotice, 6000);
    return () => clearTimeout(id);
  }, [notice, clearNotice]);

  return (
    <>
      {message && (
        <div
          role="alert"
          className="fixed bottom-16 left-1/2 z-50 flex -translate-x-1/2 items-center rounded-lg bg-zinc-100 px-4 py-2.5 text-sm text-zinc-900 shadow-lg"
        >
          {message}
          <button
            type="button"
            onClick={clearError}
            className="ml-3 font-medium text-zinc-500 hover:text-zinc-900"
          >
            Dismiss
          </button>
        </div>
      )}
      {notice && !message && (
        <div
          role="status"
          className="fixed bottom-16 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-zinc-100 px-4 py-2.5 text-sm text-zinc-900 shadow-lg"
        >
          {notice.message}
          {notice.actionLabel && notice.onAction && (
            <button
              type="button"
              onClick={() => {
                notice.onAction?.();
                clearNotice();
              }}
              className="font-semibold text-emerald-700 hover:underline"
            >
              {notice.actionLabel}
            </button>
          )}
        </div>
      )}
    </>
  );
}
