import { format, parseISO } from "date-fns";
import { useLiveQuery } from "dexie-react-hooks";
import { ArchiveRestore, Paperclip, Search as SearchIcon, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { db } from "../../db/database";
import { sumSessions } from "../../services/focusService";
import { deleteTask, restoreTask } from "../../services/taskService";
import { ConfirmDialog } from "../../shared/components/Dialog";
import {
  ColorDot,
  FilterChip,
  FilterMenu,
  MenuHeading,
  MenuRow,
  TagMenuSection,
} from "../../shared/components/FilterMenu";
import { PRIORITY_META, PriorityBadge } from "../../shared/components/PriorityBadge";
import { TagChip } from "../../shared/components/TagChip";
import type { Priority, Tag, Task } from "../../shared/types";
import { PRIORITIES } from "../../shared/types";
import { dueState, formatDuration } from "../../shared/utils/time";
import { reportError, useUiStore } from "../../store/uiStore";

const PAGE_SIZE = 50;

export function ArchivePage() {
  const archived = useLiveQuery(
    () =>
      db.tasks
        .filter((t) => t.archivedAt !== undefined)
        .toArray()
        .then((list) =>
          list.sort((a, b) => Date.parse(b.archivedAt!) - Date.parse(a.archivedAt!)),
        ),
    [],
  );
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const sessions = useLiveQuery(() => db.focusSessions.toArray(), []);
  const attachments = useLiveQuery(() => db.attachments.toArray(), []);
  const openTask = useUiStore((s) => s.openTask);

  // Only the tags referenced by archived tasks — never the whole tag table.
  const usedTagKey = useMemo(() => {
    const ids = new Set<string>();
    for (const t of archived ?? []) for (const id of t.tagIds) ids.add(id);
    return [...ids].sort().join(",");
  }, [archived]);
  const tags = useLiveQuery(async () => {
    const ids = usedTagKey ? usedTagKey.split(",") : [];
    const found = (await db.tags.bulkGet(ids)).filter((t): t is Tag => t !== undefined);
    return found.sort((a, b) => a.name.localeCompare(b.name));
  }, [usedTagKey]);

  const [search, setSearch] = useState("");
  const [priorities, setPriorities] = useState<Priority[]>([]);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [deleting, setDeleting] = useState<Task>();
  const filtersActive = priorities.length > 0 || projectIds.length > 0 || tagIds.length > 0;

  const projectById = useMemo(() => new Map((projects ?? []).map((p) => [p.id, p])), [projects]);
  const tagById = useMemo(() => new Map((tags ?? []).map((t) => [t.id, t])), [tags]);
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

  const filtered = (archived ?? []).filter((t) => {
    if (search) {
      const q = search.toLowerCase();
      const inTitle = t.title.toLowerCase().includes(q);
      const inDescription = (t.description ?? "").toLowerCase().includes(q);
      if (!inTitle && !inDescription) return false;
    }
    if (projectIds.length > 0 && !projectIds.includes(t.projectId)) return false;
    if (tagIds.length > 0 && !tagIds.every((id) => t.tagIds.includes(id))) return false;
    if (priorities.length > 0 && !priorities.includes(t.priority)) return false;
    return true;
  });
  const visible = filtered.slice(0, limit);

  let lastMonth = "";
  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-zinc-100">Archive</h1>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-zinc-400"
            aria-hidden
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search archive..."
            aria-label="Search archived tasks"
            className="w-56 rounded-lg border border-edge py-1.5 pl-8 pr-3 text-sm outline-none focus:border-emerald-500/60"
          />
        </div>
        <FilterMenu activeCount={priorities.length + projectIds.length + tagIds.length}>
          <MenuHeading>Priority</MenuHeading>
          {[...PRIORITIES].reverse().map((p) => (
            <MenuRow
              key={p}
              active={priorities.includes(p)}
              onSelect={() =>
                setPriorities((cur) =>
                  cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p],
                )
              }
            >
              <ColorDot className={PRIORITY_META[p].dot} />
              {p === "none" ? "No priority" : PRIORITY_META[p].label}
            </MenuRow>
          ))}

          {(projects ?? []).length > 0 && (
            <>
              <MenuHeading>Projects</MenuHeading>
              {(projects ?? []).map((p) => (
                <MenuRow
                  key={p.id}
                  active={projectIds.includes(p.id)}
                  onSelect={() =>
                    setProjectIds((cur) =>
                      cur.includes(p.id) ? cur.filter((x) => x !== p.id) : [...cur, p.id],
                    )
                  }
                >
                  <ColorDot color={p.color} />
                  <span className="truncate">{p.name}</span>
                </MenuRow>
              ))}
            </>
          )}

          {(tags ?? []).length > 0 && (
            <TagMenuSection
              tags={tags ?? []}
              selectedIds={tagIds}
              onToggle={(id) =>
                setTagIds((cur) =>
                  cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
                )
              }
            />
          )}
        </FilterMenu>
      </div>

      {filtersActive && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {priorities.map((p) => (
            <FilterChip key={p} onRemove={() => setPriorities((cur) => cur.filter((x) => x !== p))}>
              <ColorDot className={PRIORITY_META[p].dot} />
              {p === "none" ? "No priority" : PRIORITY_META[p].label}
            </FilterChip>
          ))}
          {projectIds.map((id) => {
            const p = projectById.get(id);
            if (!p) return null;
            return (
              <FilterChip key={id} onRemove={() => setProjectIds((cur) => cur.filter((x) => x !== id))}>
                <ColorDot color={p.color} />
                {p.name}
              </FilterChip>
            );
          })}
          {tagIds.map((id) => {
            const t = tagById.get(id);
            if (!t) return null;
            return (
              <FilterChip key={id} onRemove={() => setTagIds((cur) => cur.filter((x) => x !== id))}>
                <ColorDot color={t.color} />
                {t.name}
              </FilterChip>
            );
          })}
          <span className="ml-1 text-xs text-zinc-500">
            {filtered.length} of {(archived ?? []).length} archived
          </span>
          <button
            type="button"
            onClick={() => {
              setPriorities([]);
              setProjectIds([]);
              setTagIds([]);
            }}
            className="ml-auto text-xs text-zinc-500 hover:text-zinc-200"
          >
            Clear all
          </button>
        </div>
      )}

      {visible.length === 0 && (
        <p className="mt-10 text-sm text-zinc-500">
          {archived?.length === 0
            ? "Nothing archived yet. Completed tasks can be archived from the Done column."
            : "No archived tasks match these filters."}
        </p>
      )}

      <div className="mt-6 space-y-2">
        {visible.map((t) => {
          const month = t.archivedAt ? format(parseISO(t.archivedAt), "MMMM yyyy") : "";
          const showMonth = month !== lastMonth;
          lastMonth = month;
          const focusMs = focusByTask.get(t.id) ?? 0;
          return (
            <div key={t.id}>
              {showMonth && (
                <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-zinc-400 first:mt-0">
                  {month}
                </h2>
              )}
              <div
                role="button"
                tabIndex={0}
                onClick={() => openTask(t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") openTask(t.id);
                }}
                className="group flex cursor-pointer items-center gap-3 rounded-lg border border-edge bg-card px-4 py-2.5 hover:border-zinc-600"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-zinc-200">✓ {t.title}</p>
                  {t.description && (
                    <p className="mt-0.5 truncate text-xs text-zinc-500">{t.description}</p>
                  )}
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                    <span>{projectById.get(t.projectId)?.name ?? "Unknown project"}</span>
                    <PriorityBadge priority={t.priority} />
                    {t.dueDate && <span>Due {dueState(t.dueDate).label.toLowerCase()}</span>}
                    {focusMs > 0 && <span>{formatDuration(focusMs)} focused</span>}
                    {(attachmentCountByTask.get(t.id) ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Paperclip className="h-3 w-3" aria-hidden />
                        {attachmentCountByTask.get(t.id)}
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
                  className="invisible flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-white/5 group-hover:visible"
                >
                  <ArchiveRestore className="h-4 w-4" aria-hidden />
                  Restore
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDeleting(t);
                  }}
                  className="invisible rounded-lg px-2 py-1 text-red-400 hover:bg-red-500/10 group-hover:visible"
                  aria-label={`Delete ${t.title}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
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
