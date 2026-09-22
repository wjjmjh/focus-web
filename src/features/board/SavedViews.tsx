import { useLiveQuery } from "dexie-react-hooks";
import { Bookmark, X } from "lucide-react";
import { useState } from "react";
import { db } from "../../db/database";
import { Dialog } from "../../shared/components/Dialog";
import { reportError } from "../../store/uiStore";
import { hasActiveFilters, type BoardFilters } from "./filters";

interface SavedView {
  name: string;
  filters: BoardFilters;
}

const viewsKey = (projectId: string) => `views:${projectId}`;

/**
 * Named filter presets per project (Stage D). Stored as a synced settings
 * row, so a saved view follows the account across devices.
 */
export function SavedViews({
  projectId,
  filters,
  onApply,
}: {
  projectId: string;
  filters: BoardFilters;
  onApply: (filters: BoardFilters) => void;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const views = useLiveQuery(
    async () =>
      ((await db.settings.get(viewsKey(projectId)))?.value as SavedView[] | undefined) ?? [],
    [projectId],
  );

  const persist = (next: SavedView[]) =>
    db.settings
      .put({ key: viewsKey(projectId), value: next })
      .catch((err) => reportError(err, "The view could not be saved."));

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const next = [
      ...(views ?? []).filter((v) => v.name.toLowerCase() !== trimmed.toLowerCase()),
      { name: trimmed, filters },
    ];
    void persist(next);
    setNaming(false);
    setName("");
  };

  if ((views ?? []).length === 0 && !hasActiveFilters(filters) && !filters.search) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-edge-soft bg-card px-5 py-1.5">
      <Bookmark className="h-3.5 w-3.5 text-zinc-600" aria-hidden />
      {(views ?? []).map((v) => (
        <span
          key={v.name}
          className="group inline-flex items-center gap-1 rounded-full bg-white/5 pl-3 text-xs text-zinc-300"
        >
          <button
            type="button"
            onClick={() => onApply(v.filters)}
            className="py-1 hover:text-zinc-100"
            title={`Apply view "${v.name}"`}
          >
            {v.name}
          </button>
          <button
            type="button"
            aria-label={`Delete view ${v.name}`}
            onClick={() => void persist((views ?? []).filter((x) => x.name !== v.name))}
            className="invisible rounded-full p-1 pr-2 text-zinc-500 hover:text-red-400 group-hover:visible group-focus-within:visible pointer-coarse:visible"
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      {(hasActiveFilters(filters) || filters.search) && (
        <button
          type="button"
          onClick={() => setNaming(true)}
          className="rounded-full px-2 py-1 text-xs text-emerald-400 hover:underline"
        >
          + Save current view
        </button>
      )}
      {naming && (
        <Dialog title="Save view" onClose={() => setNaming(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            className="space-y-4"
          >
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="View name (e.g. Urgent bugs)"
              aria-label="View name"
              className="w-full rounded-lg border border-edge bg-well px-3 py-2 text-sm outline-none focus:border-emerald-500/60"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNaming(false)}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-400 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!name.trim()}
                className="rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-zinc-900 hover:bg-zinc-300 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
