import { closestCenter, DndContext, DragOverlay } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLiveQuery } from "dexie-react-hooks";
import { ArchiveRestore, Plus, Search as SearchIcon, Timer, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { db } from "../../db/database";
import { ProjectIcon } from "./ProjectIcon";
import { useProjectReorder } from "./useProjectReorder";
import { compareProjects, deleteProject, restoreProject } from "../../services/projectService";
import { sumSessions } from "../../services/focusService";
import { ConfirmDialog } from "../../shared/components/Dialog";
import {
  ColorDot,
  FilterChip,
  FilterMenu,
  MenuHeading,
  MenuRow,
  TagMenuSection,
} from "../../shared/components/FilterMenu";
import { TagChip } from "../../shared/components/TagChip";
import type { Project, Tag } from "../../shared/types";
import { formatDuration } from "../../shared/utils/time";
import { useNow } from "../../shared/hooks/useNow";
import { reportError } from "../../store/uiStore";
import { ProjectDialog, ProjectMenu } from "./ProjectMenu";

interface ProjectStats {
  open: number;
  focus: number;
  done: number;
  total: number;
  focusMs: number;
}

export function HomePage() {
  const navigate = useNavigate();
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const tasks = useLiveQuery(
    // Series templates are hidden infrastructure; they never count as tasks.
    () => db.tasks.filter((t) => t.archivedAt === undefined && t.recurrence === undefined).toArray(),
    [],
  );
  const sessions = useLiveQuery(() => db.focusSessions.toArray(), []);

  // Only tags referenced by projects - never the whole tag table.
  const usedTagKey = useMemo(() => {
    const ids = new Set<string>();
    for (const p of projects ?? []) for (const id of p.tagIds ?? []) ids.add(id);
    return [...ids].sort().join(",");
  }, [projects]);
  const usedTags = useLiveQuery(async () => {
    const ids = usedTagKey ? usedTagKey.split(",") : [];
    return (await db.tags.bulkGet(ids)).filter((t): t is Tag => t !== undefined);
  }, [usedTagKey]);
  const tagById = useMemo(() => new Map((usedTags ?? []).map((t) => [t.id, t])), [usedTags]);

  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [focusingOnly, setFocusingOnly] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Project>();
  const filtersActive = tagFilter.length > 0 || focusingOnly;

  // Running focus totals move with time, not only with data changes (C10).
  const statsNow = useNow(60_000);
  const statsByProject = useMemo(() => {
    const map = new Map<string, ProjectStats>();
    const stats = (id: string) => {
      let s = map.get(id);
      if (!s) {
        s = { open: 0, focus: 0, done: 0, total: 0, focusMs: 0 };
        map.set(id, s);
      }
      return s;
    };
    for (const t of tasks ?? []) {
      const s = stats(t.projectId);
      s.total += 1;
      if (t.status === "done") s.done += 1;
      else s.open += 1;
      if (t.status === "focus") s.focus += 1;
    }
    const byProject = new Map<string, typeof sessions>();
    for (const session of sessions ?? []) {
      const list = byProject.get(session.projectId) ?? [];
      list.push(session);
      byProject.set(session.projectId, list);
    }
    for (const [projectId, list] of byProject) {
      stats(projectId).focusMs = sumSessions(list ?? []);
    }
    return map;
    // statsNow retriggers the running-session sums each minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, sessions, statsNow]);

  const q = search.trim().toLowerCase();
  const matches = (p: Project) => {
    if (
      q &&
      !p.name.toLowerCase().includes(q) &&
      !(p.description ?? "").toLowerCase().includes(q) &&
      !(p.tagIds ?? []).some((id) => tagById.get(id)?.name.toLowerCase().includes(q))
    ) {
      return false;
    }
    if (tagFilter.length > 0 && !tagFilter.every((id) => (p.tagIds ?? []).includes(id))) {
      return false;
    }
    if (focusingOnly && (statsByProject.get(p.id)?.focus ?? 0) === 0) return false;
    return true;
  };

  // Reordering is only offered on the full, unfiltered list - dropping a
  // card between two visible neighbours of a filtered list says nothing
  // about where it belongs among the hidden ones.
  const live = useMemo(
    () => (projects ?? []).filter((p) => p.archivedAt === undefined),
    [projects],
  );
  const reorder = useProjectReorder(live);
  const sortable = q === "" && !filtersActive;
  const active = sortable ? reorder.ordered : live.filter(matches).sort(compareProjects);
  const archived = (projects ?? [])
    .filter((p) => p.archivedAt !== undefined && matches(p))
    .sort((a, b) => a.name.localeCompare(b.name));
  const totalProjects = (projects ?? []).length;

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-zinc-100">Projects</h1>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-zinc-400"
            aria-hidden
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search projects..."
            aria-label="Search projects"
            className="w-56 rounded-lg border border-edge py-1.5 pl-8 pr-3 text-sm outline-none focus:border-emerald-500/60"
          />
        </div>
        <FilterMenu activeCount={tagFilter.length + (focusingOnly ? 1 : 0)}>
          <MenuHeading>Activity</MenuHeading>
          <MenuRow active={focusingOnly} onSelect={() => setFocusingOnly((v) => !v)}>
            <ColorDot className="bg-emerald-400" />
            Focusing now
          </MenuRow>
          <TagMenuSection
            tags={usedTags ?? []}
            selectedIds={tagFilter}
            onToggle={(id) =>
              setTagFilter((cur) =>
                cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
              )
            }
          />
        </FilterMenu>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="ml-auto flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
        >
          <Plus className="h-4 w-4" aria-hidden />
          New project
        </button>
      </div>

      {filtersActive && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {focusingOnly && (
            <FilterChip onRemove={() => setFocusingOnly(false)}>
              <ColorDot className="bg-emerald-400" />
              Focusing now
            </FilterChip>
          )}
          {tagFilter.map((id) => {
            const t = tagById.get(id);
            if (!t) return null;
            return (
              <FilterChip
                key={id}
                onRemove={() => setTagFilter((cur) => cur.filter((x) => x !== id))}
              >
                <ColorDot color={t.color} />
                {t.name}
              </FilterChip>
            );
          })}
          <span className="ml-1 text-xs text-zinc-500">
            {active.length + archived.length} of {totalProjects} projects
          </span>
          <button
            type="button"
            onClick={() => {
              setTagFilter([]);
              setFocusingOnly(false);
            }}
            className="ml-auto text-xs text-zinc-500 hover:text-zinc-200"
          >
            Clear all
          </button>
        </div>
      )}

      {totalProjects === 0 && (
        <div className="mt-10 rounded-xl border border-dashed border-edge p-8 text-sm text-zinc-400">
          <h2 className="text-base font-semibold text-zinc-100">Welcome to Focus</h2>
          <ol className="mt-3 list-decimal space-y-1.5 pl-5">
            <li>Create a project for something you're working on.</li>
            <li>
              Capture tasks into <span className="text-zinc-200">Backlog</span>, promote the next
              ones to <span className="text-zinc-200">Ready</span>.
            </li>
            <li>
              Drag a task into <span className="text-zinc-200">Focus</span> - its timer starts
              automatically. Pause or finish it from the card.
            </li>
            <li>
              Done tasks archive from the <span className="text-zinc-200">Done</span> column;
              your focused time shows up in Insights.
            </li>
          </ol>
          <p className="mt-3 text-xs text-zinc-500">
            Your work syncs to your own server; export a backup any time from Settings.
          </p>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="mt-4 rounded-lg bg-white px-4 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300"
          >
            Create your first project
          </button>
        </div>
      )}
      {totalProjects > 0 && active.length === 0 && archived.length === 0 && (
        <p className="mt-10 text-center text-sm text-zinc-500">
          {q ? `No projects match "${search.trim()}".` : "No projects match these filters."}
        </p>
      )}

      <DndContext
        sensors={reorder.sensors}
        collisionDetection={closestCenter}
        onDragStart={reorder.onDragStart}
        onDragEnd={reorder.onDragEnd}
        onDragCancel={reorder.onDragCancel}
      >
        <SortableContext items={active.map((p) => p.id)} strategy={rectSortingStrategy}>
          <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {active.map((p) => (
              <SortableCardShell key={p.id} id={p.id} enabled={sortable}>
                <ProjectCard
                  project={p}
                  tags={(p.tagIds ?? [])
                    .map((id) => tagById.get(id))
                    .filter((t): t is Tag => t !== undefined)}
                  stats={statsByProject.get(p.id)}
                  onOpen={() => {
                    // A drag's trailing click event must not navigate.
                    if (!reorder.justDropped()) navigate(`/project/${p.id}`);
                  }}
                />
              </SortableCardShell>
            ))}
          </div>
        </SortableContext>
        <DragOverlay>
          {reorder.activeProject && (
            <div data-testid="drag-overlay" className="cursor-grabbing">
              <ProjectCard
                project={reorder.activeProject}
                tags={(reorder.activeProject.tagIds ?? [])
                  .map((id) => tagById.get(id))
                  .filter((t): t is Tag => t !== undefined)}
                stats={statsByProject.get(reorder.activeProject.id)}
                onOpen={() => {}}
              />
            </div>
          )}
        </DragOverlay>
      </DndContext>

      {archived.length > 0 && (
        <section className="mt-12">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">
            Archived projects
          </h2>
          <ul className="mt-3 space-y-2">
            {archived.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between rounded-lg border border-edge bg-card px-4 py-2.5"
              >
                <span className="text-sm text-zinc-400">
                  <ProjectIcon icon={p.icon} />
                  {p.name}
                </span>
                <span className="flex gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      void restoreProject(p.id).catch((err) =>
                        reportError(err, "The project could not be restored."),
                      )
                    }
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-white/5"
                  >
                    <ArchiveRestore className="h-4 w-4" aria-hidden />
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleting(p)}
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {creating && (
        <ProjectDialog
          onClose={() => setCreating(false)}
          onSaved={(p) => navigate(`/project/${p.id}`)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete project?"
          body={`"${deleting.name}" and all of its tasks, focus history and attachments will be permanently deleted. This cannot be undone.`}
          confirmLabel="Delete project"
          destructive
          onConfirm={() => {
            const project = deleting;
            setDeleting(undefined);
            void deleteProject(project.id).catch((err) =>
              reportError(err, "The project could not be deleted."),
            );
          }}
          onCancel={() => setDeleting(undefined)}
        />
      )}
    </div>
  );
}

/** Makes a project card a sortable drag item; inert when lists are filtered. */
function SortableCardShell({
  id,
  enabled,
  children,
}: {
  id: string;
  enabled: boolean;
  children: ReactNode;
}) {
  // Pointer-only drag: dnd-kit's aria attributes would wrap the card (a
  // role=button with its own controls) in a second focusable button.
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !enabled,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? "opacity-30" : undefined}
      {...listeners}
    >
      {children}
    </div>
  );
}

function ProjectCard({
  project,
  tags,
  stats,
  onOpen,
}: {
  project: Project;
  tags: Tag[];
  stats: ProjectStats | undefined;
  onOpen: () => void;
}) {
  const done = stats?.done ?? 0;
  const total = stats?.total ?? 0;
  const progress = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      className="group cursor-pointer rounded-xl border border-edge bg-card p-4 shadow-sm transition-shadow hover:border-zinc-600 hover:shadow"
    >
      <div className="flex items-center gap-2">
        <span
          className="h-3 w-3 shrink-0 rounded-full"
          style={{ backgroundColor: project.color ?? "#a1a1aa" }}
          aria-hidden
        />
        <span className="truncate font-medium text-zinc-100">
          <ProjectIcon icon={project.icon} />
          {project.name}
        </span>
        <div
          className="ml-auto opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <ProjectMenu project={project} />
        </div>
      </div>
      {project.description && (
        <p className="mt-1 line-clamp-2 text-sm text-zinc-500">{project.description}</p>
      )}
      {tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <TagChip key={t.id} tag={t} />
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
        <span>
          {stats?.open ?? 0} open · {done} done
        </span>
        {(stats?.focus ?? 0) > 0 && (
          <span className="font-medium text-emerald-400">
            {stats!.focus} focusing now
          </span>
        )}
        {(stats?.focusMs ?? 0) > 0 && (
          <span className="inline-flex items-center gap-1">
            <Timer className="h-3 w-3" aria-hidden />
            {formatDuration(stats!.focusMs)}
          </span>
        )}
      </div>

      {total > 0 && (
        <div className="mt-3 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/5">
            <div
              className="h-full rounded-full"
              style={{ width: `${progress}%`, backgroundColor: project.color ?? "#34d399" }}
            />
          </div>
          <span className="text-xs tabular-nums text-zinc-500">{progress}%</span>
        </div>
      )}
    </div>
  );
}
