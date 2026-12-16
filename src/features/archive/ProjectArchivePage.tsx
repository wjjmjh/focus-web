import { format, parseISO } from "date-fns";
import { useLiveQuery } from "dexie-react-hooks";
import { ArchiveRestore, ArrowLeft, Paperclip, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { db } from "../../db/database";
import { sumSessions } from "../../services/focusService";
import { deleteTask, restoreTask } from "../../services/taskService";
import { ConfirmDialog } from "../../shared/components/Dialog";
import { ProjectIcon } from "../projects/ProjectIcon";
import { PriorityBadge } from "../../shared/components/PriorityBadge";
import { TagChip } from "../../shared/components/TagChip";
import type { Tag, Task } from "../../shared/types";
import { formatDuration } from "../../shared/utils/time";
import { reportError, useUiStore } from "../../store/uiStore";
import { ActiveFilterChips, FilterBar } from "../board/FilterBar";
import { COLUMN_TITLES } from "../board/columns";
import { EMPTY_FILTERS, taskMatchesFilters, type BoardFilters } from "../board/filters";

const PAGE_SIZE = 50;

/**
 * A project's archived tasks, reached from the board header (like Files).
 * Search and filtering are the board's own FilterBar - tag-name search,
 * priority/due/tag filters, "/" to focus - applied to the archive, with
 * tasks grouped by month archived.
 */
export function ProjectArchivePage() {
  const { projectId = "" } = useParams();
  const openTask = useUiStore((s) => s.openTask);

  const project = useLiveQuery(async () => (await db.projects.get(projectId)) ?? null, [projectId]);
  const archived = useLiveQuery(
    () =>
      db.tasks
        .where("projectId")
        .equals(projectId)
        // Stopped series park their hidden template as archived; it is
        // machine bookkeeping, not a task anyone archived.
        .filter((t) => t.archivedAt !== undefined && t.recurrence === undefined)
        .toArray()
        .then((list) =>
          list.sort((a, b) => Date.parse(b.archivedAt!) - Date.parse(a.archivedAt!)),
        ),
    [projectId],
  );
  const sessions = useLiveQuery(() => db.focusSessions.toArray(), []);
  const attachments = useLiveQuery(
    () => db.attachments.where("projectId").equals(projectId).toArray(),
    [projectId],
  );

  const [filters, setFilters] = useState<BoardFilters>(EMPTY_FILTERS);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [deleting, setDeleting] = useState<Task>();
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Only the tags referenced by the archive (plus any selected in the
  // filter) are loaded - never the whole tag table.
  const usedTagKey = useMemo(() => {
    const ids = new Set<string>(filters.tagIds);
    for (const t of archived ?? []) for (const id of t.tagIds) ids.add(id);
    return [...ids].sort().join(",");
  }, [archived, filters.tagIds]);
  const usedTags = useLiveQuery(async () => {
    const ids = usedTagKey ? usedTagKey.split(",") : [];
    return (await db.tags.bulkGet(ids)).filter((t): t is Tag => t !== undefined);
  }, [usedTagKey]);
  const tagById = useMemo(() => new Map((usedTags ?? []).map((t) => [t.id, t])), [usedTags]);

  const attachmentCountByTask = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of attachments ?? []) map.set(a.taskId, (map.get(a.taskId) ?? 0) + 1);
    return map;
  }, [attachments]);

  const focusByTask = useMemo(() => {
    const map = new Map<string, number>();
    const bySession = new Map<string, typeof sessions>();
    for (const s of sessions ?? []) {
      const list = bySession.get(s.taskId) ?? [];
      list.push(s);
      bySession.set(s.taskId, list);
    }
    for (const [taskId, list] of bySession) {
      map.set(taskId, sumSessions(list ?? []));
    }
    return map;
  }, [sessions]);

  const totalFocusMs = (archived ?? []).reduce(
    (sum, t) => sum + (focusByTask.get(t.id) ?? 0),
    0,
  );

  const filtered = (archived ?? []).filter((t) => taskMatchesFilters(t, filters, tagById));
  const visible = filtered.slice(0, limit);

  // undefined = the query is still resolving; null = genuinely missing (U02).
  if (project === undefined) {
    return <div className="p-8 text-sm text-zinc-500">Loading…</div>;
  }
  if (project === null) {
    return <div className="p-8 text-sm text-zinc-500">This project does not exist.</div>;
  }

  let lastMonth = "";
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
          <ProjectIcon icon={project.icon} className="h-5 w-5" />
          {project.name}
          <span className="ml-2 font-normal text-zinc-500">Archive</span>
        </h1>
        {(archived ?? []).length > 0 && (
          <span className="ml-auto text-sm text-zinc-500">
            {(archived ?? []).length} archived
            {totalFocusMs > 0 && <> · {formatDuration(totalFocusMs)} focused</>}
          </span>
        )}
        <div className={(archived ?? []).length > 0 ? "" : "ml-auto"}>
          <FilterBar
            ref={searchRef}
            filters={filters}
            onChange={setFilters}
            tags={usedTags ?? []}
            showDue={false}
          />
        </div>
      </header>

      <ActiveFilterChips
        filters={filters}
        tags={usedTags ?? []}
        matchCount={filtered.length}
        totalCount={(archived ?? []).length}
        onChange={setFilters}
      />

      <div className="mx-auto w-full max-w-3xl px-5 py-6">
        {visible.length === 0 && (
          <p className="mt-4 text-sm text-zinc-500">
            {(archived ?? []).length === 0
              ? "Nothing archived yet. Any task can be archived from its card or its details; restoring puts it back in its column."
              : "No archived tasks match these filters."}
          </p>
        )}

        <div className="space-y-2">
          {visible.map((t) => {
            const month = t.archivedAt ? format(parseISO(t.archivedAt), "MMMM yyyy") : "";
            const showMonth = month !== lastMonth;
            lastMonth = month;
            return (
              <div key={t.id}>
                {showMonth && (
                  <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-zinc-400 first:mt-0">
                    {month}
                  </h2>
                )}
                <ArchivedRow
                  task={t}
                  focusMs={focusByTask.get(t.id) ?? 0}
                  attachmentCount={attachmentCountByTask.get(t.id) ?? 0}
                  tagById={tagById}
                  onOpen={() => openTask(t.id)}
                  onDelete={() => setDeleting(t)}
                />
              </div>
            );
          })}
        </div>

        {filtered.length > limit && (
          <button
            type="button"
            onClick={() => setLimit((n) => n + PAGE_SIZE)}
            className="mt-4 text-sm font-medium text-emerald-400 hover:underline"
          >
            Show more ({filtered.length - limit} remaining)
          </button>
        )}
      </div>

      {deleting && (
        <ConfirmDialog
          title="Delete task permanently?"
          body={`"${deleting.title}" and its focus history and attachments will be permanently deleted.`}
          confirmLabel="Delete"
          destructive
          onConfirm={() => {
            const task = deleting;
            setDeleting(undefined);
            void deleteTask(task.id).catch((err) =>
              reportError(err, "The task could not be deleted."),
            );
          }}
          onCancel={() => setDeleting(undefined)}
        />
      )}
    </div>
  );
}

function ArchivedRow({
  task: t,
  focusMs,
  attachmentCount,
  tagById,
  onOpen,
  onDelete,
}: {
  task: Task;
  focusMs: number;
  attachmentCount: number;
  tagById: Map<string, Tag>;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      className="group flex cursor-pointer items-center gap-3 rounded-lg border border-edge bg-card px-4 py-2.5 hover:border-zinc-600"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-zinc-200">
          {t.status === "done" ? "✓ " : ""}
          {t.title}
        </p>
        {t.description && (
          <p className="mt-0.5 truncate text-xs text-zinc-500">{t.description}</p>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
          <span className="rounded bg-white/5 px-1.5 py-0.5 font-medium text-zinc-400">
            {COLUMN_TITLES[t.status]}
          </span>
          <PriorityBadge priority={t.priority} />
          {t.dueDate && <span>Was due {format(parseISO(t.dueDate), "d MMM yyyy")}</span>}
          {focusMs > 0 && <span>{formatDuration(focusMs)} focused</span>}
          {attachmentCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <Paperclip className="h-3 w-3" aria-hidden />
              {attachmentCount}
            </span>
          )}
          {t.archivedAt && <span>Archived {format(parseISO(t.archivedAt), "d MMM")}</span>}
          {t.tagIds.map((id) => {
            const tag = tagById.get(id);
            return tag ? <TagChip key={id} tag={tag} /> : null;
          })}
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void restoreTask(t.id).catch((err) =>
            reportError(err, "The task could not be restored."),
          );
        }}
        title={`Restore to ${COLUMN_TITLES[t.status]}`}
        className="invisible flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-white/5 group-hover:visible group-focus-within:visible pointer-coarse:visible"
      >
        <ArchiveRestore className="h-4 w-4" aria-hidden />
        Restore
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
        className="invisible rounded-lg px-2 py-1 text-red-400 hover:bg-red-500/10 group-hover:visible group-focus-within:visible pointer-coarse:visible"
        aria-label={`Delete ${t.title}`}
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
