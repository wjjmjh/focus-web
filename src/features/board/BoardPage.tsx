import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove, sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Paperclip } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { db } from "../../db/database";
import type { Tag, Task, TaskStatus, Priority } from "../../shared/types";
import { TASK_STATUSES } from "../../shared/types";
import { compareSortOrder } from "../../shared/utils/ordering";
import { markDragEnded } from "../../store/uiStore";
import { Column } from "./Column";
import { COLUMN_TITLES } from "./columns";
import { ActiveFilterChips, FilterBar } from "./FilterBar";
import { SavedViews } from "./SavedViews";
import { taskMatchesFilters, type BoardFilters } from "./filters";
import { ProjectIcon } from "../projects/ProjectIcon";
import { ProjectMenu } from "../projects/ProjectMenu";
import { requestMove } from "./requestMove";
import { nextOccurrenceDue } from "../../services/seriesModel";
import { getSettings, updateSettings } from "../../services/settingsService";
import { useNow } from "../../shared/hooks/useNow";
import { type GhostData } from "./GhostCard";
import { SeriesDialog } from "./SeriesDialog";
import { TaskCardContent, type TaskCardData } from "./TaskCard";

/**
 * Prefer whatever is directly under the pointer (a card for reordering, a
 * column for cross-column drops); closestCorners alone favours nearby cards
 * over the large column rect and makes empty columns hard to hit.
 */
const boardCollisions: CollisionDetection = (args) => {
  const withPointer = pointerWithin(args);
  if (withPointer.length > 0) return withPointer;
  return closestCorners(args);
};

type ColumnIds = Record<TaskStatus, string[]>;

const EMPTY_COLUMNS: ColumnIds = { backlog: [], ready: [], focus: [], done: [] };

export function BoardPage() {
  const { projectId = "" } = useParams();
  const project = useLiveQuery(async () => (await db.projects.get(projectId)) ?? null, [projectId]);
  // Series templates are hidden infrastructure: the board shows only real
  // occurrences, plus one computed ghost per series previewing its next slot.
  const tasks = useLiveQuery(
    () =>
      db.tasks
        .where("projectId")
        .equals(projectId)
        .filter((t) => t.archivedAt === undefined && t.recurrence === undefined)
        .toArray(),
    [projectId],
  );
  const templates = useLiveQuery(
    () =>
      db.tasks
        .where("projectId")
        .equals(projectId)
        .filter((t) => t.recurrence !== undefined && t.archivedAt === undefined)
        .toArray(),
    [projectId],
  );
  const sessions = useLiveQuery(
    () => db.focusSessions.where("projectId").equals(projectId).toArray(),
    [projectId],
  );
  const archivedCount = useLiveQuery(
    () =>
      db.tasks
        .where("projectId")
        .equals(projectId)
        .filter((t) => t.archivedAt !== undefined && t.recurrence === undefined)
        .count(),
    [projectId],
  );
  const attachments = useLiveQuery(
    () => db.attachments.where("projectId").equals(projectId).toArray(),
    [projectId],
  );

  // Filters are URL state (U08): back/forward, reload, bookmarks and
  // shared links reproduce the same view.
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo<BoardFilters>(
    () => ({
      search: searchParams.get("q") ?? "",
      priorities: (searchParams.get("pr")?.split(",").filter(Boolean) ?? []) as Priority[],
      tagIds: searchParams.get("tags")?.split(",").filter(Boolean) ?? [],
      due: (searchParams.get("due") as BoardFilters["due"] | null) ?? "all",
    }),
    [searchParams],
  );
  const setFilters = useCallback(
    (next: BoardFilters) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          const assign = (key: string, value: string) => {
            if (value) params.set(key, value);
            else params.delete(key);
          };
          assign("q", next.search);
          assign("pr", next.priorities.join(","));
          assign("tags", next.tagIds.join(","));
          assign("due", next.due === "all" ? "" : next.due);
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [activeTaskId, setActiveTaskId] = useState<string>();
  const [autoAddColumn, setAutoAddColumn] = useState<TaskStatus>();
  // Ghost cards open the series settings dialog for their template.
  const [seriesId, setSeriesId] = useState<string>();
  const searchRef = useRef<HTMLInputElement>(null);
  const draggingRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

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
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setAutoAddColumn("backlog");
      }
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Only the tags actually referenced by this board (plus any selected in the
  // filter) are loaded - never the whole tag table.
  const usedTagKey = useMemo(() => {
    const ids = new Set<string>(filters.tagIds);
    for (const t of tasks ?? []) for (const id of t.tagIds) ids.add(id);
    return [...ids].sort().join(",");
  }, [tasks, filters.tagIds]);
  const usedTags = useLiveQuery(async () => {
    const ids = usedTagKey ? usedTagKey.split(",") : [];
    return (await db.tags.bulkGet(ids)).filter((t): t is Tag => t !== undefined);
  }, [usedTagKey]);
  const tagById = useMemo(() => new Map((usedTags ?? []).map((t) => [t.id, t])), [usedTags]);
  const sessionsByTask = useMemo(() => {
    const map = new Map<string, typeof sessions>();
    for (const s of sessions ?? []) {
      const list = map.get(s.taskId) ?? [];
      list.push(s);
      map.set(s.taskId, list);
    }
    return map;
  }, [sessions]);
  const attachmentCountByTask = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of attachments ?? []) {
      map.set(a.taskId, (map.get(a.taskId) ?? 0) + 1);
    }
    return map;
  }, [attachments]);

  const matchesFilters = useCallback(
    (task: Task): boolean => taskMatchesFilters(task, filters, tagById),
    [filters, tagById],
  );

  // Ghosts: the next slot of each live series, projected (never stored).
  // They respect the active filters like any card would.
  const settings = useLiveQuery(() => getSettings(), []);
  const showGhosts = settings?.showGhostCards ?? true;
  const ghostNow = useNow(60_000);
  const ghosts = useMemo<GhostData[]>(() => {
    const out: GhostData[] = [];
    for (const template of templates ?? []) {
      const dueDate = nextOccurrenceDue(template, ghostNow);
      if (!dueDate) continue;
      if (!matchesFilters({ ...template, dueDate, recurrence: undefined })) continue;
      out.push({ template, dueDate });
    }
    return out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  }, [templates, matchesFilters, ghostNow]);

  const cardById = useMemo(() => {
    const map = new Map<string, TaskCardData>();
    for (const task of tasks ?? []) {
      if (!matchesFilters(task)) continue;
      map.set(task.id, {
        task,
        tags: task.tagIds.map((id) => tagById.get(id)).filter((t) => t !== undefined),
        sessions: sessionsByTask.get(task.id) ?? [],
        attachmentCount: attachmentCountByTask.get(task.id) ?? 0,
      });
    }
    return map;
  }, [tasks, matchesFilters, tagById, sessionsByTask, attachmentCountByTask]);

  /**
   * Optimistic column layout. During a drag, onDragOver re-slots ids across
   * columns so cards make room in real time; the database sync effect below
   * leaves it alone until the persisted data catches up. The ref mirrors the
   * state synchronously - drag events can fire faster than React flushes, so
   * handlers must never rely on the last rendered state.
   */
  const [columnIds, setColumnIds] = useState<ColumnIds>(EMPTY_COLUMNS);
  const layoutRef = useRef<ColumnIds>(EMPTY_COLUMNS);

  const applyLayout = useCallback((next: ColumnIds) => {
    layoutRef.current = next;
    setColumnIds(next);
  }, []);

  const layoutFromData = useCallback((): ColumnIds => {
    const next: ColumnIds = { backlog: [], ready: [], focus: [], done: [] };
    const visible = [...cardById.values()].sort((a, b) => compareSortOrder(a.task.sortOrder, b.task.sortOrder));
    for (const card of visible) {
      next[card.task.status].push(card.task.id);
    }
    return next;
  }, [cardById]);

  useEffect(() => {
    if (draggingRef.current) return;
    applyLayout(layoutFromData());
  }, [layoutFromData, applyLayout]);

  const findContainer = (id: string): TaskStatus | undefined => {
    if (TASK_STATUSES.includes(id as TaskStatus)) return id as TaskStatus;
    return TASK_STATUSES.find((s) => layoutRef.current[s].includes(id));
  };

  /** Re-slots the active card next to whatever it is over. Ref-synchronous. */
  const reslot = (
    activeId: string,
    overId: string,
    activeTop: number | undefined,
    overRect: { top: number; height: number } | undefined,
  ) => {
    const from = findContainer(activeId);
    const to = findContainer(overId);
    if (!from || !to || from === to) return;
    const prev = layoutRef.current;
    const fromList = prev[from].filter((id) => id !== activeId);
    const toList = prev[to].filter((id) => id !== activeId);
    let index = toList.length;
    if (overId !== to) {
      const overIndex = toList.indexOf(overId);
      if (overIndex >= 0) {
        const isBelow =
          activeTop !== undefined &&
          overRect !== undefined &&
          activeTop > overRect.top + overRect.height / 2;
        index = overIndex + (isBelow ? 1 : 0);
      }
    }
    toList.splice(index, 0, activeId);
    applyLayout({ ...prev, [from]: fromList, [to]: toList });
  };

  const activeCard = activeTaskId ? cardById.get(activeTaskId) : undefined;

  const onDragStart = (e: DragStartEvent) => {
    draggingRef.current = true;
    setActiveTaskId(String(e.active.id));
  };

  const onDragOver = (e: DragOverEvent) => {
    const { active, over } = e;
    if (!over) return;
    reslot(
      String(active.id),
      String(over.id),
      active.rect.current.translated?.top,
      over.rect,
    );
  };

  const finishDrag = () => {
    draggingRef.current = false;
    markDragEnded();
    setActiveTaskId(undefined);
  };

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    const activeId = String(active.id);
    const task = (tasks ?? []).find((t) => t.id === activeId);

    if (!over || !task) {
      finishDrag();
      applyLayout(layoutFromData());
      return;
    }

    const overId = String(over.id);
    // Fast drags can end before any onDragOver flush - re-slot now so the
    // final layout reflects where the card was actually dropped.
    reslot(activeId, overId, active.rect.current.translated?.top, over.rect);

    const container = findContainer(activeId);
    if (!container) {
      finishDrag();
      applyLayout(layoutFromData());
      return;
    }

    // Same-column drop on another card: land at its position.
    if (findContainer(overId) === container && overId !== activeId && overId !== container) {
      const list = layoutRef.current[container];
      const oldIndex = list.indexOf(activeId);
      const newIndex = list.indexOf(overId);
      if (oldIndex >= 0 && newIndex >= 0 && oldIndex !== newIndex) {
        applyLayout({
          ...layoutRef.current,
          [container]: arrayMove(list, oldIndex, newIndex),
        });
      }
    }

    finishDrag();

    // Map the visible (possibly filtered) position onto the real column by
    // anchoring on the card that follows the drop position.
    const finalList = layoutRef.current[container];
    const position = finalList.indexOf(activeId);
    const successorId = position >= 0 ? finalList[position + 1] : undefined;
    const realColumn = (tasks ?? [])
      .filter((t) => t.status === container && t.id !== activeId)
      .sort((a, b) => compareSortOrder(a.sortOrder, b.sortOrder));
    const successorIndex = successorId
      ? realColumn.findIndex((t) => t.id === successorId)
      : -1;
    const targetIndex = successorIndex >= 0 ? successorIndex : undefined;

    // Nothing actually moved - skip the write.
    if (task.status === container) {
      const before = realColumn.map((t) => t.id);
      before.splice(targetIndex ?? realColumn.length, 0, activeId);
      const current = (tasks ?? [])
        .filter((t) => t.status === container)
        .sort((a, b) => compareSortOrder(a.sortOrder, b.sortOrder))
        .map((t) => t.id);
      if (before.join() === current.join()) return;
    }

    void requestMove(activeId, container, targetIndex).then((moved) => {
      // A failed move must not leave the optimistic layout lying about
      // where the card is - snap back to persisted reality (C10).
      if (!moved) applyLayout(layoutFromData());
    });
  };

  // undefined = the query is still resolving; null = genuinely missing (U02).
  if (project === undefined) {
    return <div className="p-8 text-sm text-zinc-500">Loading…</div>;
  }
  if (project === null) {
    return <div className="p-8 text-sm text-zinc-500">This project does not exist.</div>;
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-edge bg-card px-5 py-3">
        <h1 className="text-lg font-semibold text-zinc-100">
          <ProjectIcon icon={project.icon} />
          {project.name}
        </h1>
        <ProjectMenu project={project} />
        <Link
          to={`/project/${projectId}/files`}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
        >
          <Paperclip className="h-4 w-4" aria-hidden />
          Files
          {(attachments ?? []).length > 0 && (
            <span className="rounded bg-white/10 px-1.5 text-xs tabular-nums text-zinc-300">
              {(attachments ?? []).length}
            </span>
          )}
        </Link>
        <Link
          to={`/project/${projectId}/archive`}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
        >
          <Archive className="h-4 w-4" aria-hidden />
          Archive
          {(archivedCount ?? 0) > 0 && (
            <span className="rounded bg-white/10 px-1.5 text-xs tabular-nums text-zinc-300">
              {archivedCount}
            </span>
          )}
        </Link>
        <div className="ml-auto">
          <FilterBar ref={searchRef} filters={filters} onChange={setFilters} tags={usedTags ?? []} />
        </div>
      </header>
      {project.description && (
        <p className="border-b border-edge-soft bg-card px-5 py-2 text-sm text-zinc-500">
          {project.description}
        </p>
      )}
      <SavedViews projectId={projectId} filters={filters} onApply={setFilters} />
      <ActiveFilterChips
        filters={filters}
        tags={usedTags ?? []}
        matchCount={cardById.size}
        totalCount={(tasks ?? []).length}
        onChange={setFilters}
      />
      <DndContext
        sensors={sensors}
        collisionDetection={boardCollisions}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          finishDrag();
          setColumnIds(layoutFromData());
        }}
      >
        {/* Mobile column jumper (U09): the board scroll-snaps per column
            below md, and these chips jump straight to one. */}
        <div className="flex gap-1.5 overflow-x-auto border-b border-edge-soft bg-card px-4 py-1.5 md:hidden">
          {TASK_STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() =>
                document
                  .getElementById(`board-col-${status}`)
                  ?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" })
              }
              className="shrink-0 rounded-full bg-white/5 px-3 py-1 text-xs text-zinc-300"
            >
              {COLUMN_TITLES[status]}
              <span className="ml-1.5 tabular-nums text-zinc-500">{columnIds[status].length}</span>
            </button>
          ))}
        </div>
        <div className="flex min-h-0 flex-1 snap-x snap-mandatory gap-3 overflow-x-auto p-4 md:snap-none">
          {TASK_STATUSES.map((status) => (
            <Column
              key={status}
              status={status}
              projectId={projectId}
              cards={columnIds[status]
                .map((id) => cardById.get(id))
                .filter((c) => c !== undefined)}
              ghosts={status === "backlog" && showGhosts ? ghosts : undefined}
              onOpenSeries={setSeriesId}
              ghostToggle={
                status === "backlog" && (templates ?? []).length > 0
                  ? {
                      shown: showGhosts,
                      onToggle: () => void updateSettings({ showGhostCards: !showGhosts }),
                    }
                  : undefined
              }
              autoAdd={autoAddColumn === status}
              onAutoAddHandled={() => setAutoAddColumn(undefined)}
            />
          ))}
        </div>
        {/* No drop animation: the optimistic layout already shows the card in
            place, and the animation window swallows immediately-started drags. */}
        <DragOverlay dropAnimation={null}>
          {activeCard && (
            <div data-testid="drag-overlay">
              <TaskCardContent data={activeCard} />
            </div>
          )}
        </DragOverlay>
        {seriesId !== undefined && (
          <SeriesDialog templateId={seriesId} onClose={() => setSeriesId(undefined)} />
        )}
      </DndContext>
    </div>
  );
}
