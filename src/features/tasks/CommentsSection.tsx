import { useLiveQuery } from "dexie-react-hooks";
import {
  Check,
  Download,
  Loader2,
  Paperclip,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { db } from "../../db/database";
import {
  attachmentUrl,
  deleteAttachment,
  discardStaged,
  formatBytes,
  isMediaAttachment,
  isMediaType,
  uploadStaged,
  type StagedUpload,
} from "../../services/attachmentService";
import { addComment, deleteComment, updateCommentText } from "../../services/commentService";
import { DropOverlay } from "../../shared/components/DropOverlay";
import { MediaLightbox } from "../../shared/components/MediaLightbox";
import { useFileDrop } from "../../shared/hooks/useFileDrop";
import { useNow } from "../../shared/hooks/useNow";
import type { Attachment, Comment } from "../../shared/types";
import { downloadAttachment } from "../../shared/utils/download";
import { formatTimestamp, timeAgo } from "../../shared/utils/time";
import { reportError } from "../../store/uiStore";
import { MediaPreview, MediaTile } from "./MediaSection";

/** A file picked into the composer: uploading, or staged and ready. */
interface PendingFile {
  id: string;
  file: File;
  progress: number;
  staged?: StagedUpload;
  cancel: () => void;
}

interface Viewing {
  url: string;
  video: boolean;
  name: string;
}

/**
 * The comment thread of a task: chronological list plus a composer that
 * takes text, picked files, dropped files, and pasted images. Files upload
 * the moment they are added (visible progress, cancellable) and become
 * attachment rows only when the comment is posted - so posting is instant
 * and an abandoned draft never leaves metadata behind.
 *
 * Mount with key={taskId}: all composer state is per-task.
 */
export function CommentsSection({ taskId }: { taskId: string }) {
  const comments = useLiveQuery(
    () => db.comments.where("taskId").equals(taskId).sortBy("createdAt"),
    [taskId],
  );
  const commentFiles = useLiveQuery(
    () =>
      db.attachments
        .where("taskId")
        .equals(taskId)
        .filter((a) => a.commentId !== undefined)
        .toArray(),
    [taskId],
  );
  const filesByComment = useMemo(() => {
    const map = new Map<string, Attachment[]>();
    for (const a of commentFiles ?? []) {
      const list = map.get(a.commentId!) ?? [];
      list.push(a);
      map.set(a.commentId!, list);
    }
    for (const list of map.values()) list.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
    return map;
  }, [commentFiles]);

  const [viewing, setViewing] = useState<Viewing>();
  const count = comments?.length ?? 0;

  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">
        Comments{count > 0 ? ` (${count})` : ""}
      </p>
      {count > 0 && (
        <ul className="space-y-4">
          {(comments ?? []).map((c) => (
            <CommentItem
              key={c.id}
              comment={c}
              files={filesByComment.get(c.id) ?? []}
              onView={(url, video, name) => setViewing({ url, video, name })}
            />
          ))}
        </ul>
      )}
      <Composer
        taskId={taskId}
        firstComment={count === 0}
        onView={(url, video, name) => setViewing({ url, video, name })}
      />
      {viewing && (
        <MediaLightbox
          url={viewing.url}
          video={viewing.video}
          name={viewing.name}
          onClose={() => setViewing(undefined)}
        />
      )}
    </div>
  );
}

/** Stable, name-derived avatar tint so each author reads consistently. */
function avatarStyle(name: string): React.CSSProperties {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return {
    backgroundColor: `hsl(${hue} 40% 26%)`,
    color: `hsl(${hue} 70% 78%)`,
  };
}

function CommentItem({
  comment,
  files,
  onView,
}: {
  comment: Comment;
  files: Attachment[];
  onView: (url: string, video: boolean, name: string) => void;
}) {
  const now = useNow(30_000);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.text);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const name = comment.authorName ?? "You";
  const media = files.filter(isMediaAttachment);
  const plain = files.filter((a) => !isMediaAttachment(a));

  const saveEdit = () => {
    const text = draft.trim();
    if (text === "" && files.length === 0) return;
    setEditing(false);
    if (text === comment.text) return;
    void updateCommentText(comment.id, text).catch((err) =>
      reportError(err, "The comment could not be updated."),
    );
  };

  const removeFile = (a: Attachment) =>
    void deleteAttachment(a.id).catch((err) =>
      reportError(err, "The file could not be removed."),
    );

  return (
    <li className="group">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          style={avatarStyle(name)}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold uppercase"
        >
          {name.slice(0, 1)}
        </span>
        <span className="truncate text-sm font-medium text-zinc-200">{name}</span>
        <span
          className="shrink-0 text-xs text-zinc-500"
          title={formatTimestamp(comment.createdAt)}
        >
          {timeAgo(comment.createdAt, now)}
        </span>
        {comment.editedAt !== undefined && (
          <span className="shrink-0 text-xs text-zinc-600" title={formatTimestamp(comment.editedAt)}>
            (edited)
          </span>
        )}
        {!editing && !confirmingDelete && (
          <span className="invisible ml-auto flex shrink-0 gap-0.5 group-hover:visible group-focus-within:visible pointer-coarse:visible">
            <button
              type="button"
              aria-label="Edit comment"
              title="Edit comment"
              onClick={() => {
                setDraft(comment.text);
                setEditing(true);
              }}
              className="rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="Delete comment"
              title="Delete comment"
              onClick={() => setConfirmingDelete(true)}
              className="rounded-md p-1 text-zinc-400 hover:bg-red-500/10 hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
      </div>

      <div className="mt-1 pl-8">
        {confirmingDelete && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-400/20 bg-red-500/5 px-2.5 py-1.5">
            <p className="min-w-0 flex-1 text-xs text-red-300">
              Delete this comment{files.length > 0 ? ` and its ${files.length === 1 ? "file" : `${files.length} files`}` : ""}?
            </p>
            <button
              type="button"
              onClick={() => setConfirmingDelete(false)}
              className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="button"
              aria-label="Confirm comment deletion"
              onClick={() =>
                void deleteComment(comment.id).catch((err) =>
                  reportError(err, "The comment could not be deleted."),
                )
              }
              className="rounded-md bg-red-500 px-2 py-1 text-xs font-medium text-white hover:bg-red-400"
            >
              Delete
            </button>
          </div>
        )}
        {editing ? (
          <div>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setEditing(false);
                  return;
                }
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  saveEdit();
                }
              }}
              rows={2}
              autoFocus
              aria-label="Edit comment text"
              className="w-full resize-y rounded-lg border border-edge bg-well px-2.5 py-1.5 text-sm text-zinc-200 outline-none focus:border-emerald-500/50"
            />
            <div className="mt-1 flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveEdit}
                disabled={draft.trim() === "" && files.length === 0}
                className="flex items-center gap-1 rounded-md bg-emerald-500 px-2 py-1 text-xs font-medium text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
              >
                <Check className="h-3 w-3" aria-hidden /> Save
              </button>
            </div>
          </div>
        ) : (
          comment.text !== "" && (
            <p className="whitespace-pre-wrap break-words text-sm text-zinc-300">{comment.text}</p>
          )
        )}

        {media.length > 0 && (
          <div className="mt-2 grid grid-cols-3 gap-2">
            {media.map((a) => (
              <CommentMediaTile key={a.id} attachment={a} onView={onView} onRemove={() => removeFile(a)} />
            ))}
          </div>
        )}
        {plain.length > 0 && (
          <ul className="mt-2 space-y-1">
            {plain.map((a) => (
              <li key={a.id} className="group/file flex items-center gap-2 text-sm">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
                <button
                  type="button"
                  onClick={() =>
                    void downloadAttachment(a).catch((err) =>
                      reportError(err, "The file could not be downloaded."),
                    )
                  }
                  title={`Download ${a.name}`}
                  className="truncate text-left text-zinc-300 hover:text-emerald-300 hover:underline"
                >
                  {a.name}
                </button>
                <span className="ml-auto shrink-0 text-xs text-zinc-500">{formatBytes(a.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${a.name}`}
                  onClick={() => removeFile(a)}
                  className="invisible shrink-0 text-zinc-400 hover:text-red-400 group-hover/file:visible pointer-coarse:visible"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function CommentMediaTile({
  attachment,
  onView,
  onRemove,
}: {
  attachment: Attachment;
  onView: (url: string, video: boolean, name: string) => void;
  onRemove: () => void;
}) {
  const url = attachmentUrl(attachment.storageKey);
  const thumbUrl = attachment.thumbKey ? attachmentUrl(attachment.thumbKey) : undefined;
  const video = attachment.mimeType.startsWith("video/");
  return (
    <div className="group/tile relative aspect-square overflow-hidden rounded-lg border border-edge bg-well">
      <MediaPreview url={url} thumbUrl={thumbUrl} video={video} name={attachment.name} />
      <button
        type="button"
        aria-label={`View ${attachment.name}`}
        onClick={() => onView(url, video, attachment.name)}
        className="absolute inset-0 bg-black/0 transition-colors hover:bg-black/30"
      />
      <span className="absolute right-1 top-1 flex gap-0.5">
        <a
          href={url}
          download={attachment.name}
          aria-label={`Download ${attachment.name}`}
          className="invisible inline-block rounded-md bg-black/60 p-1 text-zinc-200 hover:text-emerald-300 group-hover/tile:visible pointer-coarse:visible"
        >
          <Download className="h-3.5 w-3.5" />
        </a>
        <button
          type="button"
          aria-label={`Remove ${attachment.name}`}
          onClick={onRemove}
          className="invisible rounded-md bg-black/60 p-1 text-zinc-200 hover:text-red-400 group-hover/tile:visible pointer-coarse:visible"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </span>
    </div>
  );
}

function Composer({
  taskId,
  firstComment,
  onView,
}: {
  taskId: string;
  firstComment: boolean;
  onView: (url: string, video: boolean, name: string) => void;
}) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [posting, setPosting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Unposted staged bytes are discarded when the composer goes away
  // (section is keyed by task, so a task switch cleans up too).
  const pendingRef = useRef<PendingFile[]>([]);
  pendingRef.current = pending;
  const postedRef = useRef(false);
  useEffect(
    () => () => {
      if (postedRef.current) return;
      for (const p of pendingRef.current) {
        if (p.staged) discardStaged(p.staged);
        else p.cancel();
      }
    },
    [],
  );

  const stageFiles = (files: File[]) => {
    for (const file of files) {
      const controller = new AbortController();
      const id = crypto.randomUUID();
      setPending((list) => [
        ...list,
        { id, file, progress: 0, cancel: () => controller.abort() },
      ]);
      void uploadStaged(file, {
        signal: controller.signal,
        onProgress: (fraction) =>
          setPending((list) => list.map((p) => (p.id === id ? { ...p, progress: fraction } : p))),
      })
        .then((staged) =>
          setPending((list) => list.map((p) => (p.id === id ? { ...p, staged } : p))),
        )
        .catch((err) => {
          setPending((list) => list.filter((p) => p.id !== id));
          if (err instanceof DOMException && err.name === "AbortError") return;
          reportError(err, `"${file.name}" could not be uploaded.`);
        });
    }
  };

  const removePending = (p: PendingFile) => {
    if (p.staged) discardStaged(p.staged);
    else p.cancel();
    setPending((list) => list.filter((e) => e.id !== p.id));
  };

  const uploadsDone = pending.every((p) => p.staged !== undefined);
  const canPost =
    !posting && uploadsDone && (text.trim() !== "" || pending.length > 0);

  const post = () => {
    if (!canPost) return;
    const staged = pending.map((p) => p.staged!);
    setPosting(true);
    postedRef.current = true;
    void addComment(taskId, text.trim(), staged)
      .then(() => {
        setText("");
        setPending([]);
      })
      .catch((err) => reportError(err, "The comment could not be posted."))
      .finally(() => {
        setPosting(false);
        postedRef.current = false;
      });
  };

  const { dragging, dropProps } = useFileDrop(stageFiles);

  return (
    <div className={`relative ${firstComment ? "" : "mt-4"}`} {...dropProps}>
      {dragging && <DropOverlay label="Drop to attach to your comment" />}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            post();
            return;
          }
          // Escape with a draft just leaves the field; without one it
          // falls through to the panel's close handler.
          if (e.key === "Escape" && (text !== "" || pending.length > 0)) {
            e.stopPropagation();
            e.currentTarget.blur();
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData?.files ?? []);
          if (files.length > 0) {
            e.preventDefault();
            stageFiles(files);
          }
        }}
        rows={2}
        placeholder={firstComment ? "Add a comment..." : "Reply..."}
        aria-label="New comment"
        className="w-full resize-y rounded-lg border border-edge bg-well px-2.5 py-1.5 text-sm text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-emerald-500/50"
      />

      {pending.some((p) => isMediaType(p.file.type)) && (
        <div className="mt-1.5 grid grid-cols-3 gap-2">
          {pending
            .filter((p) => isMediaType(p.file.type))
            .map((p) => (
              <ComposerMediaTile
                key={p.id}
                pendingFile={p}
                onCancel={() => removePending(p)}
                onView={onView}
              />
            ))}
        </div>
      )}
      {pending.some((p) => !isMediaType(p.file.type)) && (
        <ul className="mt-1.5 space-y-1">
          {pending
            .filter((p) => !isMediaType(p.file.type))
            .map((p) => (
              <li key={p.id} className="flex items-center gap-2 text-sm">
                {p.staged ? (
                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" aria-hidden />
                )}
                <span className="truncate text-zinc-400">{p.file.name}</span>
                {!p.staged && (
                  <span className="shrink-0 rounded bg-emerald-500/10 px-1 text-[11px] font-medium tabular-nums text-emerald-300">
                    {Math.round(p.progress * 100)}%
                  </span>
                )}
                <span className="ml-auto shrink-0 text-xs text-zinc-500">
                  {formatBytes(p.file.size)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${p.file.name}`}
                  onClick={() => removePending(p)}
                  className="shrink-0 text-zinc-400 hover:text-red-400"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
        </ul>
      )}

      <div className="mt-1.5 flex items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            if (picked.length > 0) stageFiles(picked);
            e.target.value = "";
          }}
          className="hidden"
          aria-label="Attach files to comment"
        />
        <button
          type="button"
          aria-label="Attach files"
          title="Attach files (or drop / paste them)"
          onClick={() => fileInput.current?.click()}
          className="rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <span className="text-xs text-zinc-600">drop or paste files too</span>
        <span className="ml-auto text-xs text-zinc-600">Ctrl+Enter</span>
        <button
          type="button"
          onClick={post}
          disabled={!canPost}
          className="rounded-lg bg-emerald-500 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
        >
          Comment
        </button>
      </div>
    </div>
  );
}

/**
 * Dropped or pasted media previews in the composer exactly as it will look
 * in the posted comment: a thumbnail tile (object URL - nothing fetched),
 * with upload progress while the bytes are still on their way.
 */
function ComposerMediaTile({
  pendingFile,
  onCancel,
  onView,
}: {
  pendingFile: PendingFile;
  onCancel: () => void;
  onView: (url: string, video: boolean, name: string) => void;
}) {
  // Created in an effect (not useMemo): StrictMode's mount-cleanup-remount
  // would otherwise revoke the memoized URL and leave a dead reference.
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(pendingFile.file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [pendingFile.file]);
  const video = pendingFile.file.type.startsWith("video/");
  return (
    <MediaTile
      url={url}
      video={video}
      name={pendingFile.file.name}
      pending={pendingFile.staged === undefined}
      progress={pendingFile.staged === undefined ? pendingFile.progress : undefined}
      onView={(u, v) => onView(u, v, pendingFile.file.name)}
      corner={
        <button
          type="button"
          aria-label={`Remove ${pendingFile.file.name}`}
          title={`Remove ${pendingFile.file.name}`}
          onClick={onCancel}
          className="rounded-md bg-black/60 p-1 text-zinc-200 hover:text-red-400"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      }
    />
  );
}
