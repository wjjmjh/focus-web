import { Download } from "lucide-react";
import { useEffect } from "react";

/**
 * Full-screen media viewer shared by the task panel and the Files page
 * (A7). Escape and backdrop close it; the media streams straight from the
 * file URL. Focus returns to the opener on close (U03).
 */
export function MediaLightbox({
  url,
  video,
  name,
  onClose,
}: {
  url: string;
  video: boolean;
  name: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={name}
    >
      <a
        href={url}
        download={name}
        onClick={(e) => e.stopPropagation()}
        aria-label={`Download ${name}`}
        className="absolute right-4 top-4 flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-sm text-zinc-100 hover:bg-white/20"
      >
        <Download className="h-4 w-4" aria-hidden />
        Download
      </a>
      {video ? (
        <video
          src={url}
          controls
          autoPlay
          className="max-h-full max-w-full rounded-lg"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <img
          src={url}
          alt={name}
          className="max-h-full max-w-full rounded-lg object-contain"
          onClick={(e) => e.stopPropagation()}
        />
      )}
    </div>
  );
}
