import { useLiveQuery } from "dexie-react-hooks";
import { CalendarClock } from "lucide-react";
import { Link } from "react-router-dom";
import { db } from "../../db/database";
import { ProjectIcon } from "../projects/ProjectIcon";
import { PriorityBadge } from "../../shared/components/PriorityBadge";
import { useNow } from "../../shared/hooks/useNow";
import type { Project, Task } from "../../shared/types";
import { dueState } from "../../shared/utils/time";
import { useUiStore } from "../../store/uiStore";

/**
 * Cross-project "what needs attention now" view (Stage D): overdue, due
 * today, and due this week, using the existing due model. Clicking a row
 * opens the task panel in place.
 */
export function TodayPage() {
  const now = useNow(60_000);
  const tasks = useLiveQuery(
    () =>
      db.tasks
        .filter(
          (t) =>
            t.archivedAt === undefined &&
            t.dueDate !== undefined &&
            t.status !== "done" &&
            // Series templates are hidden infrastructure, not due work.
            t.recurrence === undefined,
        )
        .toArray(),
    [],
  );
  const projects = useLiveQuery(() => db.projects.toArray(), []);
  const projectById = new Map((projects ?? []).map((p) => [p.id, p]));

  const overdue: Task[] = [];
  const today: Task[] = [];
  const week: Task[] = [];
  for (const t of tasks ?? []) {
    const due = dueState(t.dueDate!, now);
    if (due.overdue) overdue.push(t);
    else if (due.label.startsWith("Today")) today.push(t);
    else {
      const diffDays = (Date.parse(t.dueDate!) - now.getTime()) / 86_400_000;
      if (diffDays <= 7) week.push(t);
    }
  }
  const byDue = (a: Task, b: Task) => (a.dueDate! < b.dueDate! ? -1 : 1);
  overdue.sort(byDue);
  today.sort(byDue);
  week.sort(byDue);

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="flex items-center gap-2 text-2xl font-semibold text-zinc-100">
        <CalendarClock className="h-6 w-6 text-emerald-400" aria-hidden />
        Today
      </h1>
      {tasks !== undefined && overdue.length + today.length + week.length === 0 && (
        <p className="mt-6 text-sm text-zinc-500">
          Nothing due. Tasks with due dates across all projects show up here.
        </p>
      )}
      <TodaySection title="Overdue" tasks={overdue} projectById={projectById} tone="text-red-400" />
      <TodaySection title="Due today" tasks={today} projectById={projectById} tone="text-emerald-300" />
      <TodaySection title="Next 7 days" tasks={week} projectById={projectById} tone="text-zinc-300" />
    </div>
  );
}

function TodaySection({
  title,
  tasks,
  projectById,
  tone,
}: {
  title: string;
  tasks: Task[];
  projectById: Map<string, Project>;
  tone: string;
}) {
  const openTask = useUiStore((s) => s.openTask);
  const now = useNow(60_000);
  if (tasks.length === 0) return null;
  return (
    <section className="mt-8">
      <h2 className={`text-xs font-semibold uppercase tracking-wide ${tone}`}>
        {title} <span className="font-normal text-zinc-600">{tasks.length}</span>
      </h2>
      <div className="mt-2.5 space-y-2">
        {tasks.map((t) => {
          const project = projectById.get(t.projectId);
          const due = dueState(t.dueDate!, now);
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => openTask(t.id)}
              className="flex w-full items-center gap-3 rounded-lg border border-edge bg-card px-4 py-2.5 text-left hover:border-zinc-600"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-zinc-200">{t.title}</p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                  <span className={due.overdue ? "font-semibold text-red-400" : ""}>
                    {due.label}
                  </span>
                  <PriorityBadge priority={t.priority} />
                  {project && (
                    <Link
                      to={`/project/${project.id}`}
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 hover:text-zinc-300"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: project.color ?? "#a1a1aa" }}
                        aria-hidden
                      />
                      <ProjectIcon icon={project.icon} />
                      {project.name}
                    </Link>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
