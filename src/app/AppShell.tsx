import { useLiveQuery } from "dexie-react-hooks";
import { BarChart3, FolderKanban, LogOut, Menu, Plus, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import { db } from "../db/database";
import { getCurrentUser } from "../services/sync";
import { Confetti } from "../shared/components/Confetti";
import { dragHasFiles } from "../shared/hooks/useFileDrop";
import { useUiStore } from "../store/uiStore";
import { BackupReminderBanner } from "../features/settings/BackupReminderBanner";
import { ProjectDialog } from "../features/projects/ProjectMenu";
import { TaskDetailPanel } from "../features/tasks/TaskDetailPanel";
import { ErrorToast } from "./ErrorToast";

const NAV_ITEMS = [
  { to: "/", label: "Projects", icon: FolderKanban },
  { to: "/insights", label: "Insights", icon: BarChart3 },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function AppShell() {
  const projects = useLiveQuery(
    () =>
      db.projects
        .filter((p) => p.archivedAt === undefined)
        .toArray()
        .then((ps) => ps.sort((a, b) => a.name.localeCompare(b.name))),
    [],
  );
  const [creating, setCreating] = useState(false);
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
            <div className="min-h-0 flex-1 overflow-y-auto">
              {projects?.map((p) => (
                <NavLink
                  key={p.id}
                  to={`/project/${p.id}`}
                  className={({ isActive }) =>
                    `flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm ${
                      isActive
                        ? "bg-white/5 font-medium text-zinc-100"
                        : "text-zinc-400 hover:bg-white/5"
                    }`
                  }
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: p.color ?? "#a1a1aa" }}
                    aria-hidden
                  />
                  <span className="truncate">
                    {p.icon ? `${p.icon} ` : ""}
                    {p.name}
                  </span>
                </NavLink>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="mt-1 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
            >
              <Plus className="h-4 w-4" aria-hidden />
              New project
            </button>
            {user && (
              <div className="mb-3 mt-1 flex items-center gap-2 border-t border-edge-soft px-3 pt-2 text-sm text-zinc-500">
                <span className="truncate" title={user.username}>
                  {user.username}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void fetch("/api/auth/logout", { method: "POST" }).finally(() =>
                      location.reload(),
                    )
                  }
                  aria-label="Sign out"
                  title="Sign out"
                  className="ml-auto rounded-lg p-1.5 text-zinc-500 hover:bg-white/5 hover:text-zinc-200"
                >
                  <LogOut className="h-4 w-4" />
                </button>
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
            <TaskDetailPanel taskId={selectedTaskId} />
          </>
        )}
      </div>
      <Confetti />
      <ErrorToast />
      {creating && <NewProjectFromSidebar onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewProjectFromSidebar({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  return (
    <ProjectDialog onClose={onClose} onSaved={(project) => navigate(`/project/${project.id}`)} />
  );
}
