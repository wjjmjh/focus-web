import { useLiveQuery } from "dexie-react-hooks";
import { useState } from "react";
import { db } from "../../db/database";
import { createTag, updateTag } from "../../services/tagService";
import { setTaskTags } from "../../services/taskService";
import { ColorDot } from "../../shared/components/FilterMenu";
import { TagChip } from "../../shared/components/TagChip";
import { TagColorMenu } from "../../shared/components/TagColorMenu";
import { defaultTagColor } from "../../shared/tagPalette";
import type { Tag, Task } from "../../shared/types";
import { reportError } from "../../store/uiStore";

/** How many suggestions to show - everything else is reachable by typing. */
const SUGGESTION_LIMIT = 8;

/**
 * Controlled tag editor: renders the current tags as chips plus a search /
 * create input. With `projectId`, suggestions are scoped to tags already
 * used in that project; otherwise they are indexed prefix queries over the
 * whole tag table, capped at a small limit either way.
 */
export function TagListEditor({
  tagIds,
  onChange,
  projectId,
}: {
  tagIds: string[];
  onChange: (next: string[]) => void;
  projectId?: string;
}) {
  const [input, setInput] = useState("");
  const query = input.trim();
  /** Which tag's color swatches are open, and the chip rect anchoring them. */
  const [colorMenu, setColorMenu] = useState<{ tagId: string; anchor: DOMRect }>();

  const tags = useLiveQuery(
    async () => (await db.tags.bulkGet(tagIds)).filter((t): t is Tag => t !== undefined),
    [tagIds.join(",")],
  );
  const suggestions = useLiveQuery(async () => {
    if (projectId === undefined) {
      const collection = query
        ? db.tags.where("name").startsWithIgnoreCase(query)
        : db.tags.orderBy("name");
      return collection.limit(SUGGESTION_LIMIT + tagIds.length).toArray();
    }
    const projectTasks = await db.tasks.where("projectId").equals(projectId).toArray();
    const ids = new Set<string>();
    for (const t of projectTasks) for (const id of t.tagIds) ids.add(id);
    const found = (await db.tags.bulkGet([...ids])).filter((t): t is Tag => t !== undefined);
    const q = query.toLowerCase();
    return found
      .filter((t) => !q || t.name.toLowerCase().startsWith(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [query, tagIds.join(","), projectId]);
  const exact = useLiveQuery(
    () => (query ? db.tags.where("name").equalsIgnoreCase(query).first() : undefined),
    [query],
  );

  const available = (suggestions ?? [])
    .filter((t) => !tagIds.includes(t.id))
    .slice(0, SUGGESTION_LIMIT);

  const add = (tagId: string) => {
    onChange([...tagIds, tagId]);
    setInput("");
  };

  const createAndAdd = async () => {
    const name = query;
    if (!name) return;
    // Clear synchronously so rapid typing goes into the next tag's name
    // instead of concatenating while the write is in flight.
    setInput("");
    try {
      // The reactive `exact` lookup may not have resolved yet when Enter is
      // pressed - re-check directly so an existing tag is never duplicated.
      const existing = await db.tags.where("name").equalsIgnoreCase(name).first();
      const tag = existing ?? (await createTag(name, defaultTagColor(name)));
      if (!tagIds.includes(tag.id)) onChange([...tagIds, tag.id]);
    } catch (err) {
      setInput(name);
      reportError(err, "The tag could not be created.");
    }
  };

  return (
    <div>
      <div className="flex flex-wrap gap-1.5">
        {(tags ?? []).map((t) => (
          <TagChip
            key={t.id}
            tag={t}
            onPick={(anchor) => setColorMenu({ tagId: t.id, anchor })}
            onRemove={() => onChange(tagIds.filter((id) => id !== t.id))}
          />
        ))}
      </div>
      {colorMenu && (
        <TagColorMenu
          anchor={colorMenu.anchor}
          value={(tags ?? []).find((t) => t.id === colorMenu.tagId)?.color}
          onPick={(color) => {
            void updateTag(colorMenu.tagId, { color }).catch((err) =>
              reportError(err, "The tag color could not be saved."),
            );
            setColorMenu(undefined);
          }}
          onClose={() => setColorMenu(undefined)}
        />
      )}
      <input
        value={input}
        onChange={(e) => setInput(e.target.value)}
        maxLength={200}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (exact && !tagIds.includes(exact.id)) {
              add(exact.id);
            } else if (!exact) {
              void createAndAdd();
            }
          }
        }}
        placeholder="Add tag..."
        aria-label="Add tag"
        className="mt-2 w-full rounded-lg border border-edge px-2 py-1 text-sm outline-none focus:border-emerald-500/60"
      />
      {input && (
        <div className="mt-1 space-y-0.5">
          {available.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => add(t.id)}
              className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-white/5"
            >
              <ColorDot color={t.color} />
              <span className="truncate">{t.name}</span>
            </button>
          ))}
          {!exact && query && (
            <button
              type="button"
              onClick={() => void createAndAdd()}
              className="block w-full rounded px-2 py-1 text-left text-sm text-emerald-400 hover:bg-card/5"
            >
              Create "{query}"
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function TagPicker({ task }: { task: Task }) {
  return (
    <TagListEditor
      tagIds={task.tagIds}
      projectId={task.projectId}
      onChange={(next) =>
        void setTaskTags(task.id, next).catch((err) =>
          reportError(err, "The tags could not be updated."),
        )
      }
    />
  );
}
