import {
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { useEffect, useMemo, useRef, useState } from "react";
import { compareProjects, reorderProjects } from "../../services/projectService";
import type { Project } from "../../shared/types";
import { reportError } from "../../store/uiStore";

/**
 * Shared drag-to-reorder behaviour for project lists (sidebar and the
 * projects page). Renders optimistically: the dropped order is pinned
 * locally until the database write flows back through the live query, so
 * the list never snaps back for a frame after a drop.
 */
export function useProjectReorder(projects: Project[] | undefined) {
  const base = useMemo(
    () => (projects ? [...projects].sort(compareProjects) : []),
    [projects],
  );
  const [pending, setPending] = useState<string[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Guards the drag's trailing click from navigating (same as the board). */
  const lastDragEndedAt = useRef(0);

  useEffect(() => setPending(null), [projects]);

  const ordered = useMemo(() => {
    if (!pending) return base;
    const byId = new Map(base.map((p) => [p.id, p]));
    const out: Project[] = [];
    for (const id of pending) {
      const p = byId.get(id);
      if (p) {
        out.push(p);
        byId.delete(id);
      }
    }
    for (const p of base) if (byId.has(p.id)) out.push(p);
    return out;
  }, [base, pending]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const onDragCancel = () => setActiveId(null);
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    lastDragEndedAt.current = Date.now();
    const over = e.over;
    if (!over || e.active.id === over.id) return;
    const ids = ordered.map((p) => p.id);
    const next = arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(over.id)));
    setPending(next);
    void reorderProjects(next, String(e.active.id)).catch((err) =>
      reportError(err, "The projects could not be reordered."),
    );
  };

  const activeProject = activeId ? (ordered.find((p) => p.id === activeId) ?? null) : null;

  return {
    ordered,
    activeProject,
    sensors,
    onDragStart,
    onDragEnd,
    onDragCancel,
    /** True right after a drop: the trailing click should be swallowed. */
    justDropped: () => Date.now() - lastDragEndedAt.current < 250,
  };
}
