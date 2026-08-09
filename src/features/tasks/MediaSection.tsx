import { useLiveQuery } from "dexie-react-hooks";
import { Download, Play, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { db } from "../../db/database";
import { getAttachmentBlob } from "../../services/attachmentService";
import type { Attachment } from "../../shared/types";
import type { AttachmentDraft } from "./AttachmentSection";

export function isMediaType(mimeType: string | undefined): boolean {
  return !!mimeType && (mimeType.startsWith("image/") || mimeType.startsWith("video/"));
}

interface Viewing {
  url: string;
  video: boolean;
  name: string;
}

/**
 * Image/video gallery for a task. Shares the panel's staged attachment draft:
 * media files added or removed here are applied by the panel's Save.
 */
export function MediaSection({
  taskId,
  draft,
  onStage,
}: {
  taskId: string;
  draft: AttachmentDraft;
  onStage: (next: AttachmentDraft) => void;
}) {
  const media = useLiveQuery(
    () =>
      db.attachments
        .where("taskId")
        .equals(taskId)
        .filter((a) => isMediaType(a.mimeType))
        .toArray(),
    [taskId],
  );
  const [viewing, setViewing] = useState<Viewing>();
  const addedMedia = draft.addedFiles.filter((f) => isMediaType(f.type));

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

  const stageRemove = (id: string) => onStage({ ...draft, removedIds: [...draft.removedIds, id] });
  const stageRestore = (id: string) =>
    onStage({ ...draft, removedIds: draft.removedIds.filter((r) => r !== id) });
  const unstageFile = (file: File) =>
    onStage({ ...draft, addedFiles: draft.addedFiles.filter((f) => f !== file) });

  return (
    <div>
      {(media ?? []).length === 0 && addedMedia.length === 0 && (
        <p className="text-sm text-zinc-500">No media yet.</p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {(media ?? []).map((a) => (
          <StoredMediaTile
            key={a.id}
            attachment={a}
            removed={draft.removedIds.includes(a.id)}
            onView={(url, video) => setViewing({ url, video, name: a.name })}
            onRemove={() => stageRemove(a.id)}
            onRestore={() => stageRestore(a.id)}
          />
        ))}
        {addedMedia.map((file, i) => (
          <PendingMediaTile
            key={`${file.name}-${i}`}
            file={file}
            onView={(url, video) => setViewing({ url, video, name: file.name })}
            onUnstage={() => unstageFile(file)}
          />
        ))}
      </div>
      <MediaPicker
        onPick={(files) => onStage({ ...draft, addedFiles: [...draft.addedFiles, ...files] })}
      />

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

/** Object URL for a stored attachment blob; revoked on unmount. */
function useAttachmentUrl(attachment: Attachment): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    let alive = true;
    let objectUrl: string | undefined;
    getAttachmentBlob(attachment)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(new Blob([blob], { type: attachment.mimeType }));
        setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachment.id]);
  return url;
}

function StoredMediaTile({
  attachment,
  removed,
  onView,
  onRemove,
  onRestore,
}: {
  attachment: Attachment;
  removed: boolean;
  onView: (url: string, video: boolean) => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const url = useAttachmentUrl(attachment);
  const video = attachment.mimeType?.startsWith("video/") ?? false;
  return (
    <MediaTile
      url={url}
      video={video}
      name={attachment.name}
      removed={removed}
      onView={onView}
      corner={
        removed ? (
          <TileButton label={`Keep ${attachment.name}`} onAct={onRestore}>
            <Undo2 className="h-3.5 w-3.5" />
          </TileButton>
        ) : (
          <>
            {url && (
              <a
                href={url}
                download={attachment.name}
                aria-label={`Download ${attachment.name}`}
                title={`Download ${attachment.name}`}
                className="invisible inline-block rounded-md bg-black/60 p-1 text-zinc-200 hover:text-emerald-300 group-hover:visible"
              >
                <Download className="h-3.5 w-3.5" />
              </a>
            )}
            <TileButton label={`Remove ${attachment.name}`} onAct={onRemove}>
              <X className="h-3.5 w-3.5" />
            </TileButton>
          </>
        )
      }
    />
  );
}

function PendingMediaTile({
  file,
  onView,
  onUnstage,
}: {
  file: File;
  onView: (url: string, video: boolean) => void;
  onUnstage: () => void;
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
    <MediaTile
      url={url}
      video={video}
      name={file.name}
      pending
      onView={onView}
      corner={
        <TileButton label={`Remove ${file.name}`} onAct={onUnstage}>
          <X className="h-3.5 w-3.5" />
        </TileButton>
      }
    />
  );
}

function MediaTile({
  url,
  video,
  name,
  removed,
  pending,
  corner,
  onView,
}: {
  url: string | undefined;
  video: boolean;
  name: string;
  removed?: boolean;
  pending?: boolean;
  corner: React.ReactNode;
  onView: (url: string, video: boolean) => void;
}) {
  return (
    <div
      className={`group relative aspect-square overflow-hidden rounded-lg border bg-well ${
        pending ? "border-emerald-500/40" : "border-edge"
      } ${removed ? "opacity-40" : ""}`}
    >
      {url &&
        (video ? (
          <video src={url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
        ) : (
          <img src={url} alt={name} className="h-full w-full object-cover" />
        ))}
      {url && !removed && (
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
          new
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
