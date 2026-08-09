import { Check, ListFilter, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The single "Filter" button + themed popover shell used by filterable pages.
 * Sections inside are built from MenuHeading / MenuRow; active filters render
 * as FilterChip rows wherever the page puts them.
 */
export function FilterMenu({
  activeCount,
  children,
}: {
  activeCount: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Filter"
        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm ${
          activeCount > 0
            ? "border-emerald-500/40 text-emerald-300"
            : "border-edge text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
        } ${open ? "border-emerald-500/60" : ""}`}
      >
        <ListFilter className="h-4 w-4" aria-hidden />
        Filter
        {activeCount > 0 && (
          <span className="rounded-full bg-emerald-500/15 px-1.5 text-xs font-semibold text-emerald-300">
            {activeCount}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-60 overflow-y-auto rounded-xl border border-edge bg-card py-2 shadow-xl">
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return (
    <p className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 first:pt-0">
      {children}
    </p>
  );
}

export function MenuRow({
  active,
  onSelect,
  children,
}: {
  active: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${
        active ? "text-zinc-100" : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
      }`}
    >
      {children}
      {active && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden />}
    </button>
  );
}

export function FilterChip({
  onRemove,
  children,
}: {
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-white/5 py-0.5 pl-2.5 pr-1 text-xs font-medium text-zinc-200">
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label="Remove filter"
        className="rounded-full p-0.5 text-zinc-500 hover:bg-white/10 hover:text-red-400"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/** Tag rows rendered before the section requires a search to narrow. */
const TAG_MENU_LIMIT = 25;

export interface TagLike {
  id: string;
  name: string;
  color?: string;
}

/**
 * Tags section over an already-loaded (bounded) tag list: selected pinned on
 * top, rendering capped, with a search box once the list grows past the cap.
 */
export function TagMenuSection({
  tags,
  selectedIds,
  onToggle,
}: {
  tags: TagLike[];
  selectedIds: string[];
  onToggle: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  if (tags.length === 0) return null;

  const selected = tags.filter((t) => selectedIds.includes(t.id));
  const rest = tags
    .filter((t) => !selectedIds.includes(t.id) && (!q || t.name.toLowerCase().startsWith(q)))
    .slice(0, TAG_MENU_LIMIT);
  const shown = selected.length + rest.length;
  const truncated = tags.length > shown && rest.length >= TAG_MENU_LIMIT;

  const row = (tag: TagLike, active: boolean) => (
    <MenuRow key={tag.id} active={active} onSelect={() => onToggle(tag.id)}>
      <ColorDot color={tag.color} />
      <span className="truncate">{tag.name}</span>
    </MenuRow>
  );

  return (
    <>
      <MenuHeading>Tags</MenuHeading>
      {tags.length > TAG_MENU_LIMIT && (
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
      {selected.map((tag) => row(tag, true))}
      {rest.map((tag) => row(tag, false))}
      {q && rest.length === 0 && (
        <p className="px-3 py-1 text-sm text-zinc-600">No tags match "{query.trim()}"</p>
      )}
      {truncated && (
        <p className="px-3 pt-1 text-xs text-zinc-600">
          Showing {shown} of {tags.length} — type to narrow
        </p>
      )}
    </>
  );
}

/** Small colored dot used in menu rows and chips. */
export function ColorDot({ color, className }: { color?: string; className?: string }) {
  return (
    <span
      className={`h-2 w-2 shrink-0 rounded-full ${className ?? ""}`}
      style={className ? undefined : { backgroundColor: color ?? "#a1a1aa" }}
      aria-hidden
    />
  );
}
