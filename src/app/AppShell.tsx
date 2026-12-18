import { closestCenter, DndContext, DragOverlay } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLiveQuery } from "dexie-react-hooks";
import { BarChart3, CalendarClock, FolderKanban, LogOut, Menu, Plus, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate, useSearchParams } from "react-router-dom";
import { db } from "../db/database";
import { getCurrentUser } from "../services/sync";
import { Confetti } from "../shared/components/Confetti";
import { dragHasFiles } from "../shared/hooks/useFileDrop";
import { useUiStore } from "../store/uiStore";
import { BackupReminderBanner } from "../features/settings/BackupReminderBanner";
import { ProjectDialog } from "../features/projects/ProjectMenu";
import { ProjectIcon } from "../features/projects/ProjectIcon";
import { useProjectReorder } from "../features/projects/useProjectReorder";
import type { Project } from "../shared/types";
import { Dialog } from "../shared/components/Dialog";
import { TaskDetailPanel } from "../features/tasks/TaskDetailPanel";
import { ErrorToast } from "./ErrorToast";
import { SyncStatusChip } from "./SyncStatusChip";
import { SignOutDialog } from "./SignOutDialog";
import { CommandPalette } from "./CommandPalette";

const NAV_ITEMS = [
  { to: "/", label: "Projects", icon: FolderKanban },
  { to: "/today", label: "Today", icon: CalendarClock },
  { to: "/insights", label: "Insights", icon: BarChart3 },
  { to: "/settings", label: "Settings", icon: Settings },
];

/** A sidebar project row: a nav link that is also a sortable drag item. */
function SidebarProjectLink({
  project,
  justDropped,
}: {
  project: Project;
  justDropped: () => boolean;
}) {
  // Pointer-only drag: spreading dnd-kit's aria attributes would nest a
  // focusable "button" wrapper around the link (double tab stops, wrong
  // semantics). The link inside stays the row's one interactive element.
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: project.id,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={isDragging ? "opacity-30" : undefined}
      {...listeners}
    >
      <NavLink
        to={`/project/${project.id}`}
        draggable={false}
        onClick={(e) => {
          // A drag's trailing click event must not navigate.
          if (justDropped()) e.preventDefault();
        }}
        className={({ isActive }) =>
          `flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm ${
            isActive ? "bg-white/5 font-medium text-zinc-100" : "text-zinc-400 hover:bg-white/5"
          }`
        }
      >
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: project.color ?? "#a1a1aa" }}
          aria-hidden
        />
        <span className="truncate">
          <ProjectIcon icon={project.icon} />
          {project.name}
        </span>
      </NavLink>
    </div>
  );
}

export function AppShell() {
  const projects = useLiveQuery(
    () => db.projects.filter((p) => p.archivedAt === undefined).toArray(),
    [],
  );
  const reorder = useProjectReorder(projects);
  const [creating, setCreating] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  // The open task rides in the URL (U08): reload and shared links restore it.
  const openTask = useUiStore((s) => s.openTask);
  useEffect(() => {
    const fromUrl = searchParams.get("task");
    if (fromUrl) openTask(fromUrl);
    // Only on mount: afterwards the store drives the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const storeTask = useUiStore((s) => s.selectedTaskId);
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (storeTask) params.set("task", storeTask);
        else params.delete("task");
        return params;
      },
      { replace: true },
    );
  }, [storeTask, setSearchParams]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
        return;
      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      }
    };
    // Ctrl/Cmd-K opens the palette even from inside inputs, like editors do.
    const onPaletteKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault();
        setShowPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onPaletteKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onPaletteKey);
    };
  }, []);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const selectedTaskId = useUiStore((s) => s.selectedTaskId);
  const closeTask = useUiStore((s) => s.closeTask);
  const user = getCurrentUser();

  // A file dropped outside a drop zone must not make the browser (or the
  // desktop window) navigate to the file and unload the app.
  useEffect(() => {
    const swallow = (e: globalThis.DragEvent) => {
      if (dragHasFiles(e)) e.preventDefault();
    };
    window.addEventListener("dragover", swallow);
    window.addEventListener("drop", swallow);
    return () => {
      window.removeEventListener("dragover", swallow);
      window.removeEventListener("drop", swallow);
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <BackupReminderBanner />
      {/* Mobile top bar: the sidebar becomes a drawer below md. */}
      <header className="flex items-center gap-1 border-b border-edge bg-card px-2 py-2 md:hidden">
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open navigation"
          className="rounded-lg p-2 text-zinc-400 hover:bg-white/5"
        >
          <Menu className="h-5 w-5" />
        </button>
        <Link to="/" className="flex items-center gap-2 font-semibold text-zinc-100">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-400">
            <span className="h-2 w-2 rounded-full bg-card" />
          </span>
          Focus
        </Link>
      </header>
      <div className="flex min-h-0 flex-1">
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/60 md:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-hidden
          />
        )}
        {sidebarOpen && (
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
            className="fixed right-3 top-3 z-50 rounded-lg bg-card p-2 text-zinc-300 ring-1 ring-edge md:hidden"
          >
            ✕
          </button>
        )}
        <aside
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a")) setSidebarOpen(false);
          }}
          className={`${
            sidebarOpen ? "fixed inset-y-0 left-0 z-50 flex w-64" : "hidden"
          } shrink-0 flex-col border-r border-edge bg-card md:static md:z-auto md:flex md:w-56`}
        >
          <div className="px-4 py-4">
            <Link to="/" className="flex items-center gap-2 font-semibold text-zinc-100">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-400">
                <span className="h-2 w-2 rounded-full bg-card" />
              </span>
              Focus
            </Link>
          </div>
          <nav className="px-2" aria-label="Primary">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === "/"}
                className={({ isActive }) =>
                  `flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium ${
                    isActive ? "bg-card/10 text-white" : "text-zinc-400 hover:bg-white/5"
                  }`
                }
              >
                <Icon className="h-4 w-4" aria-hidden />
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="mt-4 flex min-h-0 flex-1 flex-col px-2">
            <div className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">
              Projects
            </div>
            <DndContext
              sensors={reorder.sensors}
              collisionDetection={closestCenter}
              onDragStart={reorder.onDragStart}
              onDragEnd={reorder.onDragEnd}
              onDragCancel={reorder.onDragCancel}
            >
              <SortableContext
                items={reorder.ordered.map((p) => p.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {reorder.ordered.map((p) => (
                    <SidebarProjectLink
                      key={p.id}
                      project={p}
                      justDropped={reorder.justDropped}
                    />
                  ))}
                </div>
              </SortableContext>
              <DragOverlay>
                {reorder.activeProject && (
                  <div
                    data-testid="drag-overlay"
                    className="flex cursor-grabbing items-center gap-2 rounded-lg bg-card px-3 py-1.5 text-sm text-zinc-200 shadow-xl ring-1 ring-edge"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: reorder.activeProject.color ?? "#a1a1aa" }}
                      aria-hidden
                    />
                    <span className="truncate">
                      <ProjectIcon icon={reorder.activeProject.icon} />
                      {reorder.activeProject.name}
                    </span>
                  </div>
                )}
              </DragOverlay>
            </DndContext>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="mt-1 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            >
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </button>
            {user && (
              <div className="mb-3 mt-1 border-t border-edge-soft pt-1">
                <SyncStatusChip />
                <div className="flex items-center gap-2 px-3 pt-1 text-sm text-zinc-500">
                  <span className="truncate" title={user.username}>
                    {user.username}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSigningOut(true)}
                    aria-label="Sign out"
                    title="Sign out"
                    className="ml-auto rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
        {selectedTaskId && (
          <>
            {/* Below lg the panel overlays the board. */}
            <div
              className="fixed inset-0 z-30 bg-black/50 lg:hidden"
              onClick={closeTask}
              aria-hidden
            />
            {/* Keyed by task: drafts, debounce timers and flush refs are
                born and die with one task and can never leak into the next
                one during a switch (C04). */}
            <TaskDetailPanel key={selectedTaskId} taskId={selectedTaskId} />
          </>
        )}
      </div>
      <Confetti />
      <ErrorToast />
      {creating && <NewProjectFromSidebar onClose={() => setCreating(false)} />}
      {signingOut && <SignOutDialog onClose={() => setSigningOut(false)} />}
      {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)} />}
      {showPalette && <CommandPalette onClose={() => setShowPalette(false)} />}
    </div>
  );
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ["Ctrl+K", "Search everywhere / quick capture"],
    ["N", "New task in the hovered column"],
    ["/", "Focus the board or archive search"],
    ["Enter", "Open the focused card"],
    ["Space", "Lift the focused drag handle, arrows move, space drops"],
    ["Esc", "Close the panel or dialog"],
    ["?", "Show or hide this help"],
  ];
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <dl className="space-y-2">
        {rows.map(([key, what]) => (
          <div key={key} className="flex items-center gap-3 text-sm">
            <dt className="w-16 shrink-0">
              <kbd className="rounded bg-well px-2 py-0.5 font-mono text-xs text-zinc-200 ring-1 ring-edge">
                {key}
              </kbd>
            </dt>
            <dd className="text-zinc-400">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function NewProjectFromSidebar({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <ProjectDialog onClose={onClose} onSaved={(project) => navigate(`/project/${project.id}`)} />
  );
}
