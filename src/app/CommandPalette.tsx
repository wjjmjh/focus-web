import { useLiveQuery } from "dexie-react-hooks";
import { CornerDownLeft, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { db } from "../db/database";
import { compareProjects } from "../services/projectService";
import { createTask } from "../services/taskService";
import { iconText } from "../features/projects/projectIcon";
import { trapTab } from "../shared/components/focusTrap";
import type { Project, Task } from "../shared/types";
import { reportError, useUiStore } from "../store/uiStore";

const RESULT_LIMIT = 12;

interface CommandItem {
  key: string;
  label: string;
  detail?: string;
  run: () => void;
}

/**
 * Global search and quick capture (Stage D): Ctrl/Cmd-K searches task
 * titles and tag names across every project; typing something new offers
 * one-keystroke capture into a project's Backlog.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const openTask = useUiStore((s) => s.openTask);
  const navigate = useNavigate();
  const location = useLocation();

  const projects = useLiveQuery(
    () =>
      db.projects
        .filter((p) => p.archivedAt === undefined)
        .toArray()
        .then((ps) => ps.sort(compareProjects)),
    [],
  );
  const q = query.trim().toLowerCase();
  const tasks = useLiveQuery(async () => {
    if (!q) return [] as Task[];
    const tagIds = new Set(
      (await db.tags.filter((t) => t.name.toLowerCase().includes(q)).toArray()).map((t) => t.id),
    );
    return db.tasks
      .filter(
        (t) =>
          t.archivedAt === undefined &&
          t.recurrence === undefined &&
          (t.title.toLowerCase().includes(q) || t.tagIds.some((id) => tagIds.has(id))),
      )
      .limit(RESULT_LIMIT)
      .toArray();
  }, [q]);

  const projectById = useMemo(
    () => new Map((projects ?? []).map((p) => [p.id, p])),
    [projects],
  );

  const currentProjectId = location.pathname.match(/^\/project\/([^/]+)/)?.[1];

  const items = useMemo<CommandItem[]>(() => {
    const out: CommandItem[] = [];
    for (const t of tasks ?? []) {
      const project = projectById.get(t.projectId);
      out.push({
        key: `task-${t.id}`,
        label: t.title,
        detail: project ? `${iconText(project.icon)}${project.name}` : undefined,
        run: () => {
          if (t.projectId !== currentProjectId) navigate(`/project/${t.projectId}`);
          openTask(t.id);
          onClose();
        },
      });
    }
    if (q) {
      const capture = (project: Project) => ({
        key: `create-${project.id}`,
        label: `Create "${query.trim()}"`,
        detail: `new task in ${iconText(project.icon)}${project.name} · Backlog`,
        run: () => {
          void createTask(project.id, query.trim(), "backlog")
            .then((task) => {
              if (project.id !== currentProjectId) navigate(`/project/${project.id}`);
              openTask(task.id);
            })
            .catch((err) => reportError(err, "The task could not be created."));
          onClose();
        },
      });
      const current = currentProjectId ? projectById.get(currentProjectId) : undefined;
      if (current) out.push(capture(current));
      for (const p of projects ?? []) {
        if (p.id !== currentProjectId && out.length < RESULT_LIMIT + 4) out.push(capture(p));
      }
    }
    return out;
  }, [tasks, q, query, projects, projectById, currentProjectId, navigate, openTask, onClose]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (rootRef.current) trapTab(rootRef.current, e);
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 p-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search and quick capture"
        className="w-full max-w-lg overflow-hidden rounded-xl bg-card shadow-xl ring-1 ring-edge"
      >
        <div className="flex items-center gap-2 border-b border-edge-soft px-4">
          <Search className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, items.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && items[active]) {
                e.preventDefault();
                items[active].run();
              }
            }}
            placeholder="Search tasks, or type to capture a new one…"
            aria-label="Search tasks or capture"
            className="w-full bg-transparent py-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600"
          />
        </div>
        <div className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-zinc-500">
              {q ? "No matching tasks." : "Search across every project, or type a new task title."}
            </p>
          )}
          {items.map((item, i) => (
            <button
              key={item.key}
              type="button"
              onClick={item.run}
              onMouseEnter={() => setActive(i)}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${
                i === active ? "bg-white/10 text-zinc-100" : "text-zinc-300"
              }`}
            >
              {item.key.startsWith("create-") ? (
                <Plus className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
              ) : (
                <CornerDownLeft className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden />
              )}
              <span className="truncate">{item.label}</span>
              {item.detail && (
                <span className="ml-auto shrink-0 text-xs text-zinc-500">{item.detail}</span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
