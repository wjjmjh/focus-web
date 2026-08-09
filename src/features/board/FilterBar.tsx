import { useLiveQuery } from "dexie-react-hooks";
import { Search } from "lucide-react";
import { forwardRef, useState } from "react";
import { db } from "../../db/database";
import type { Priority, Tag } from "../../shared/types";
import { PRIORITIES } from "../../shared/types";
import { PRIORITY_META } from "../../shared/components/PriorityBadge";
import {
  ColorDot,
  FilterChip,
  FilterMenu,
  MenuHeading,
  MenuRow,
} from "../../shared/components/FilterMenu";

/** Tag rows rendered in the menu — the rest is reachable via the search box. */
const TAG_MENU_LIMIT = 25;

export type DueFilter = "all" | "overdue" | "today" | "week" | "none";

export interface BoardFilters {
  search: string;
  priorities: Priority[];
  tagIds: string[];
  due: DueFilter;
}

export const EMPTY_FILTERS: BoardFilters = {
  search: "",
  priorities: [],
  tagIds: [],
  due: "all",
};

export function hasActiveFilters(f: BoardFilters): boolean {
  return f.priorities.length > 0 || f.tagIds.length > 0 || f.due !== "all";
}

const DUE_LABELS: Record<Exclude<DueFilter, "all">, string> = {
  overdue: "Overdue",
  today: "Due today",
  week: "Due this week",
  none: "No due date",
};

interface FilterBarProps {
  filters: BoardFilters;
  onChange: (filters: BoardFilters) => void;
}

/** Search input plus the single Filter menu button. */
export const FilterBar = forwardRef<HTMLInputElement, FilterBarProps>(function FilterBar(
  { filters, onChange },
  searchRef,
) {
  const activeCount =
    filters.priorities.length + filters.tagIds.length + (filters.due !== "all" ? 1 : 0);

  const togglePriority = (p: Priority) =>
    onChange({
      ...filters,
      priorities: filters.priorities.includes(p)
        ? filters.priorities.filter((x) => x !== p)
        : [...filters.priorities, p],
    });

  const toggleTag = (id: string) =>
    onChange({
      ...filters,
      tagIds: filters.tagIds.includes(id)
        ? filters.tagIds.filter((x) => x !== id)
        : [...filters.tagIds, id],
    });

  const setDue = (due: DueFilter) =>
    onChange({ ...filters, due: filters.due === due ? "all" : due });

  return (
    <div className="flex items-center gap-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-zinc-400"
          aria-hidden
        />
        <input
          ref={searchRef}
          type="search"
          value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          placeholder="Search tasks..."
          aria-label="Search tasks"
          className="w-36 rounded-lg border border-edge py-1.5 pl-8 pr-2 text-sm outline-none focus:border-emerald-500/60 sm:w-56 sm:pr-8"
        />
        <kbd
          className="pointer-events-none absolute right-2 top-1.5 hidden rounded border border-edge bg-well px-1.5 text-xs text-zinc-500 sm:block"
          aria-hidden
        >
          /
        </kbd>
      </div>

      <FilterMenu activeCount={activeCount}>
        <MenuHeading>Priority</MenuHeading>
        {[...PRIORITIES].reverse().map((p) => (
          <MenuRow key={p} active={filters.priorities.includes(p)} onSelect={() => togglePriority(p)}>
            <ColorDot className={PRIORITY_META[p].dot} />
            {p === "none" ? "No priority" : PRIORITY_META[p].label}
          </MenuRow>
        ))}

        <MenuHeading>Due date</MenuHeading>
        {(Object.keys(DUE_LABELS) as Exclude<DueFilter, "all">[]).map((d) => (
          <MenuRow key={d} active={filters.due === d} onSelect={() => setDue(d)}>
            {DUE_LABELS[d]}
          </MenuRow>
        ))}

        <TagFilterSection selectedIds={filters.tagIds} onToggle={toggleTag} />
      </FilterMenu>
    </div>
  );
});

/**
 * Tag rows for the filter menu. Selected tags are pinned on top (fetched by
 * id), the rest come from an indexed, limited prefix query — the menu never
 * renders more than a screenful no matter how many tags exist.
 */
export function TagFilterSection({
  selectedIds,
  onToggle,
}: {
  selectedIds: string[];
  onToggle: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim();

  const totalCount = useLiveQuery(() => db.tags.count(), []);
  const selected = useLiveQuery(
    async () => (await db.tags.bulkGet(selectedIds)).filter((t): t is Tag => t !== undefined),
    [selectedIds.join(",")],
  );
  const options = useLiveQuery(async () => {
    const collection = q ? db.tags.where("name").startsWithIgnoreCase(q) : db.tags.orderBy("name");
    return collection.limit(TAG_MENU_LIMIT + selectedIds.length).toArray();
  }, [q, selectedIds.join(",")]);

  if (!totalCount) return null;

  const rest = (options ?? [])
    .filter((t) => !selectedIds.includes(t.id))
    .slice(0, TAG_MENU_LIMIT);
  const shown = (selected?.length ?? 0) + rest.length;
  const truncated = totalCount > shown && rest.length >= TAG_MENU_LIMIT;

  const row = (tag: Tag, active: boolean) => (
    <MenuRow key={tag.id} active={active} onSelect={() => onToggle(tag.id)}>
      <ColorDot color={tag.color} />
      <span className="truncate">{tag.name}</span>
    </MenuRow>
  );

  return (
    <>
      <MenuHeading>Tags</MenuHeading>
      {totalCount > TAG_MENU_LIMIT && (
        <div className="px-3 pb-1.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tags..."
            aria-label="Search tags"
            className="w-full rounded-lg border border-edge bg-well px-2 py-1 text-sm outline-none focus:border-emerald-500/60"
          />
        </div>
      )}
      {(selected ?? []).map((tag) => row(tag, true))}
      {rest.map((tag) => row(tag, false))}
      {q && rest.length === 0 && (
        <p className="px-3 py-1 text-sm text-zinc-600">No tags match "{q}"</p>
      )}
      {truncated && (
        <p className="px-3 pt-1 text-xs text-zinc-600">
          Showing {shown} of {totalCount} — type to narrow
        </p>
      )}
    </>
  );
}

/** Removable chips for every active filter, shown under the board header. */
export function ActiveFilterChips({
  filters,
  tags,
  matchCount,
  totalCount,
  onChange,
}: {
  filters: BoardFilters;
  tags: Tag[];
  matchCount: number;
  totalCount: number;
  onChange: (filters: BoardFilters) => void;
}) {
  if (!hasActiveFilters(filters)) return null;
  const tagById = new Map(tags.map((t) => [t.id, t]));

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-edge-soft bg-card px-5 py-2">
      {filters.priorities.map((p) => (
        <FilterChip
          key={p}
          onRemove={() =>
            onChange({ ...filters, priorities: filters.priorities.filter((x) => x !== p) })
          }
        >
          <ColorDot className={PRIORITY_META[p].dot} />
          {p === "none" ? "No priority" : PRIORITY_META[p].label}
        </FilterChip>
      ))}
      {filters.due !== "all" && (
        <FilterChip onRemove={() => onChange({ ...filters, due: "all" })}>
          {DUE_LABELS[filters.due]}
        </FilterChip>
      )}
      {filters.tagIds.map((id) => {
        const tag = tagById.get(id);
        if (!tag) return null;
        return (
          <FilterChip
            key={id}
            onRemove={() => onChange({ ...filters, tagIds: filters.tagIds.filter((x) => x !== id) })}
          >
            <ColorDot color={tag.color} />
            {tag.name}
          </FilterChip>
        );
      })}
      <span className="ml-1 text-xs text-zinc-500">
        {matchCount} of {totalCount} tasks
      </span>
      <button
        type="button"
        onClick={() => onChange({ ...EMPTY_FILTERS, search: filters.search })}
        className="ml-auto text-xs text-zinc-500 hover:text-zinc-200"
      >
        Clear all
      </button>
    </div>
  );
}
