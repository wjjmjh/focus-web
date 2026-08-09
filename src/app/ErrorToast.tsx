import { useEffect } from "react";
import { useUiStore } from "../store/uiStore";

export function ErrorToast() {
  const message = useUiStore((s) => s.errorMessage);
  const clearError = useUiStore((s) => s.clearError);

  useEffect(() => {
    if (!message) return;
    const id = setTimeout(clearError, 6000);
    return () => clearTimeout(id);
  }, [message, clearError]);

  if (!message) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-16 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-zinc-100 px-4 py-2.5 text-sm text-zinc-900 shadow-lg"
    >
      {message}
      <button type="button" onClick={clearError} className="ml-3 text-zinc-400 hover:text-white">
        Dismiss
      </button>
    </div>
  );
}
