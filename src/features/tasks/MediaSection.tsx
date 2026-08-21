import { useLiveQuery } from "dexie-react-hooks";
import { Download, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import { db } from "../../db/database";
import { attachmentUrl, isMediaAttachment } from "../../services/attachmentService";
import { DropOverlay } from "../../shared/components/DropOverlay";
import { useFileDrop } from "../../shared/hooks/useFileDrop";
import type { Attachment } from "../../shared/types";
import type { PendingUpload } from "./uploads";

interface Viewing {
  url: string;
  video: boolean;
  name: string;
}

/**
 * Live image/video gallery for a task: media picked or dropped here uploads
 * immediately (the panel owns the in-flight list) and removing deletes
 * right away. The section is its own drop zone — files dropped on it become
 * media, distinct from the Attachments zone below it.
 */
export function MediaSection({
  taskId,
  uploading,
  onAdd,
  onRemove,
}: {
  taskId: string;
  uploading: PendingUpload[];
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
}) {
  const media = useLiveQuery(
    () => db.attachments.where("taskId").equals(taskId).filter(isMediaAttachment).toArray(),
    [taskId],
  );
  const [viewing, setViewing] = useState<Viewing>();
  const uploadingMedia = uploading.filter((u) => u.kind === "media");
  const { dragging, dropProps } = useFileDrop(onAdd);

  useEffect(() => {
    if (!viewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setViewing(undefined);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewing]);

  return (
    <div className="relative -m-2 rounded-lg p-2" {...dropProps}>
      {dragging && <DropOverlay label="Drop to add as media" />}
      <div className="grid grid-cols-3 gap-2">
        {(media ?? []).map((a) => (
          <StoredMediaTile
            key={a.id}
            attachment={a}
            onView={(url, video) => setViewing({ url, video, name: a.name })}
            onRemove={() => onRemove(a.id)}
          />
        ))}
        {uploadingMedia.map(({ file }, i) => (
          <PendingMediaTile
            key={`${file.name}-${i}`}
            file={file}
            onView={(url, video) => setViewing({ url, video, name: file.name })}
          />
        ))}
      </div>
      <MediaPicker onPick={onAdd} />
      <span className="ml-2 text-xs text-zinc-500">or drop images / videos here</span>

      {viewing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
          onClick={() => setViewing(undefined)}
          role="dialog"
          aria-label={viewing.name}
        >
          <a
            href={viewing.url}
            download={viewing.name}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Download ${viewing.name}`}
            className="absolute right-4 top-4 flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-sm text-zinc-100 hover:bg-white/20"
          >
            <Download className="h-4 w-4" aria-hidden />
            Download
          </a>
          {viewing.video ? (
            <video
              src={viewing.url}
              controls
              autoPlay
              className="max-h-full max-w-full rounded-lg"
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <img
              src={viewing.url}
              alt={viewing.name}
              className="max-h-full max-w-full rounded-lg object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          )}
        </div>
      )}
    </div>
  );
}

function MediaPicker({ onPick }: { onPick: (files: File[]) => void }) {
  return (
    <label className="mt-2 inline-block cursor-pointer text-sm text-emerald-400 hover:underline">
      + Add media
      <input
        type="file"
        multiple
        accept="image/*,video/*"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) onPick(picked);
          e.target.value = "";
        }}
        className="hidden"
        aria-label="Add media"
      />
    </label>
  );
}

function StoredMediaTile({
  attachment,
  onView,
  onRemove,
}: {
  attachment: Attachment;
  onView: (url: string, video: boolean) => void;
  onRemove: () => void;
}) {
  // Direct URLs: the browser streams and caches the bytes itself.
  const url = attachmentUrl(attachment.storageKey);
  const thumbUrl = attachment.thumbKey ? attachmentUrl(attachment.thumbKey) : undefined;
  const video = attachment.mimeType?.startsWith("video/") ?? false;
  return (
    <MediaTile
      url={url}
      thumbUrl={thumbUrl}
      video={video}
      name={attachment.name}
      onView={onView}
      corner={
        <>
          <a
            href={url}
            download={attachment.name}
            aria-label={`Download ${attachment.name}`}
            title={`Download ${attachment.name}`}
            className="invisible inline-block rounded-md bg-black/60 p-1 text-zinc-200 hover:text-emerald-300 group-hover:visible"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
          <TileButton label={`Remove ${attachment.name}`} onAct={onRemove}>
            <X className="h-3.5 w-3.5" />
          </TileButton>
        </>
      }
    />
  );
}

function PendingMediaTile({
  file,
  onView,
}: {
  file: File;
  onView: (url: string, video: boolean) => void;
}) {
  // Created in an effect (not useMemo): StrictMode's mount-cleanup-remount
  // would otherwise revoke the memoized URL and leave a dead reference.
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  const video = file.type.startsWith("video/");
  return (
    <MediaTile url={url} video={video} name={file.name} pending onView={onView} corner={null} />
  );
}

export function MediaTile({
  url,
  thumbUrl,
  video,
  name,
  pending,
  corner,
  onView,
}: {
  url: string | undefined;
  /** Small preview rendered at upload; when absent the original is shown. */
  thumbUrl?: string;
  video: boolean;
  name: string;
  pending?: boolean;
  corner: React.ReactNode;
  onView: (url: string, video: boolean) => void;
}) {
  return (
    <div
      className={`group relative aspect-square overflow-hidden rounded-lg border bg-well ${
        pending ? "border-emerald-500/40" : "border-edge"
      }`}
    >
      {url && <MediaPreview url={url} thumbUrl={thumbUrl} video={video} name={name} />}
      {url && (
        <button
          type="button"
          aria-label={`View ${name}`}
          onClick={() => onView(url, video)}
          className="absolute inset-0 flex items-center justify-center bg-black/0 transition-colors hover:bg-black/30"
        >
          {video && (
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white">
              <Play className="h-4 w-4" aria-hidden />
            </span>
          )}
        </button>
      )}
      {pending && (
        <span className="absolute bottom-1 left-1 rounded bg-emerald-500/80 px-1 text-[10px] font-medium text-zinc-950">
          uploading
        </span>
      )}
      <span className="absolute right-1 top-1 flex gap-0.5">{corner}</span>
    </div>
  );
}

function TileButton({
  label,
  onAct,
  children,
}: {
  label: string;
  onAct: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onAct}
      className="invisible rounded-md bg-black/60 p-1 text-zinc-200 hover:text-red-400 group-hover:visible"
    >
      {children}
    </button>
  );
}

/**
 * What a tile paints. Prefers the thumbnail (a few KB, lazy-loaded,
 * decoded off-thread); otherwise an image is shown scaled down by the
 * browser and a video fetches only its metadata for a poster frame.
 */
export function MediaPreview({
  url,
  thumbUrl,
  video,
  name,
}: {
  url: string;
  thumbUrl?: string;
  video: boolean;
  name: string;
}) {
  const [thumbFailed, setThumbFailed] = useState(false);
  if (thumbUrl && !thumbFailed) {
    return (
      <img
        src={thumbUrl}
        alt={name}
        loading="lazy"
        decoding="async"
        onError={() => setThumbFailed(true)}
        className="h-full w-full object-cover"
      />
    );
  }
  return video ? (
    <video src={url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
  ) : (
    <img
      src={url}
      alt={name}
      loading="lazy"
      decoding="async"
      className="h-full w-full object-cover"
    />
  );
}
