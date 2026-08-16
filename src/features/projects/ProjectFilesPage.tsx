import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, Download, FileText, Play } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { db } from "../../db/database";
import { formatBytes } from "../../services/attachmentService";
import type { Attachment } from "../../shared/types";
import { downloadAttachment } from "../../shared/utils/download";
import { formatTimestamp } from "../../shared/utils/time";
import { reportError, useUiStore } from "../../store/uiStore";
import { isMediaType, useAttachmentUrl } from "../tasks/MediaSection";

interface Viewing {
  url: string;
  video: boolean;
  name: string;
}

/**
 * Everything uploaded across a project, in one place: a media gallery and
 * a file list, each entry linking back to the task it belongs to.
 */
export function ProjectFilesPage() {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const openTask = useUiStore((s) => s.openTask);
  const [viewing, setViewing] = useState<Viewing>();

  const project = useLiveQuery(() => db.projects.get(projectId), [projectId]);
  const attachments = useLiveQuery(
    () => db.attachments.where("projectId").equals(projectId).reverse().sortBy("createdAt"),
    [projectId],
  );
  const tasks = useLiveQuery(
    () => db.tasks.where("projectId").equals(projectId).toArray(),
    [projectId],
  );

  const taskTitleById = useMemo(
    () => new Map((tasks ?? []).map((t) => [t.id, t.title])),
    [tasks],
  );

  const media = (attachments ?? []).filter((a) => isMediaType(a.mimeType));
  const files = (attachments ?? []).filter((a) => !isMediaType(a.mimeType));
  const totalBytes = (attachments ?? []).reduce((sum, a) => sum + a.size, 0);

  useEffect(() => {
    if (!viewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewing(undefined);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [viewing]);

  const goToTask = (taskId: string) => {
    openTask(taskId);
    navigate(`/project/${projectId}`);
  };

  const download = (attachment: Attachment) =>
    void downloadAttachment(attachment).catch((err) =>
      reportError(err, "The file could not be downloaded."),
    );

  if (!project) {
    return <div className="p-8 text-sm text-zinc-500">This project does not exist.</div>;
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <header className="flex flex-wrap items-center gap-3 border-b border-edge bg-card px-5 py-3">
        <Link
          to={`/project/${projectId}`}
          aria-label="Back to board"
          className="rounded-lg p-1 text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="text-lg font-semibold text-zinc-100">
          {project.icon ? `${project.icon} ` : ""}
          {project.name}
          <span className="ml-2 font-normal text-zinc-500">Files</span>
        </h1>
        {(attachments ?? []).length > 0 && (
          <span className="ml-auto text-sm text-zinc-500">
            {(attachments ?? []).length} file{(attachments ?? []).length === 1 ? "" : "s"} ·{" "}
            {formatBytes(totalBytes)}
          </span>
        )}
      </header>

      <div className="space-y-8 p-5">
        {(attachments ?? []).length === 0 && (
          <p className="text-sm text-zinc-500">
            Nothing uploaded yet. Media and files added to this project's tasks appear here.
          </p>
        )}

        {media.length > 0 && (
          <section>
            <SectionHeading label="Media" count={media.length} />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
              {media.map((a) => (
                <MediaCard
                  key={a.id}
                  attachment={a}
                  taskTitle={taskTitleById.get(a.taskId)}
                  onView={(url, video) => setViewing({ url, video, name: a.name })}
                  onOpenTask={() => goToTask(a.taskId)}
                />
              ))}
            </div>
          </section>
        )}

        {files.length > 0 && (
          <section>
            <SectionHeading label="Files" count={files.length} />
            <ul className="divide-y divide-edge-soft rounded-xl border border-edge">
              {files.map((a) => (
                <li key={a.id} className="group flex items-center gap-3 px-3 py-2.5 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => download(a)}
                      title={`Download ${a.name}`}
                      className="block max-w-full truncate text-left text-zinc-200 hover:text-emerald-300 hover:underline"
                    >
                      {a.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => goToTask(a.taskId)}
                      className="block max-w-full truncate text-left text-xs text-zinc-500 hover:text-zinc-300 hover:underline"
                    >
                      {taskTitleById.get(a.taskId) ?? "Unknown task"}
                    </button>
                  </div>
                  <span className="shrink-0 text-xs text-zinc-500">{formatBytes(a.size)}</span>
                  <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline">
                    {formatTimestamp(a.createdAt)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Download ${a.name}`}
                    onClick={() => download(a)}
                    className="invisible shrink-0 text-zinc-400 hover:text-emerald-300 group-hover:visible"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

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

function SectionHeading({ label, count }: { label: string; count: number }) {
  return (
    <p className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-zinc-400">
      {label} <span className="font-normal text-zinc-600">{count}</span>
    </p>
  );
}

function MediaCard({
  attachment,
  taskTitle,
  onView,
  onOpenTask,
}: {
  attachment: Attachment;
  taskTitle: string | undefined;
  onView: (url: string, video: boolean) => void;
  onOpenTask: () => void;
}) {
  const url = useAttachmentUrl(attachment);
  const video = attachment.mimeType.startsWith("video/");
  return (
    <div className="group">
      <div className="relative aspect-square overflow-hidden rounded-lg border border-edge bg-well">
        {url &&
          (video ? (
            <video
              src={url}
              muted
              playsInline
              preload="metadata"
              className="h-full w-full object-cover"
            />
          ) : (
            <img src={url} alt={attachment.name} className="h-full w-full object-cover" />
          ))}
        {url && (
          <button
            type="button"
            aria-label={`View ${attachment.name}`}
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
        {url && (
          <a
            href={url}
            download={attachment.name}
            aria-label={`Download ${attachment.name}`}
            title={`Download ${attachment.name}`}
            className="invisible absolute right-1 top-1 rounded-md bg-black/60 p-1 text-zinc-200 hover:text-emerald-300 group-hover:visible"
          >
            <Download className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
      <p className="mt-1 truncate text-xs text-zinc-400" title={attachment.name}>
        {attachment.name}
      </p>
      <button
        type="button"
        onClick={onOpenTask}
        className="block max-w-full truncate text-left text-xs text-zinc-600 hover:text-zinc-300 hover:underline"
        title={taskTitle}
      >
        {taskTitle ?? "Unknown task"}
      </button>
    </div>
  );
}
