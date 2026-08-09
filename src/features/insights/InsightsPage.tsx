import { useLiveQuery } from "dexie-react-hooks";
import { useMemo } from "react";
import { db } from "../../db/database";
import { computeWeeklyInsights } from "../../services/insights";
import { PRIORITY_META } from "../../shared/components/PriorityBadge";
import type { Priority } from "../../shared/types";
import { useNow } from "../../shared/hooks/useNow";
import { formatDuration } from "../../shared/utils/time";

const PRIORITY_ORDER: Priority[] = ["critical", "high", "medium", "low"];

export function InsightsPage() {
  // Second-granular so running focus time visibly ticks in the totals.
  const now = useNow(1000);
  const data = useLiveQuery(async () => {
    const [sessions, tasks, projects] = await Promise.all([
      db.focusSessions.toArray(),
      db.tasks.toArray(),
      db.projects.toArray(),
    ]);
    return { sessions, tasks, projects };
  }, []);

  const insights = useMemo(
    () => (data ? computeWeeklyInsights(data, now) : undefined),
    [data, now],
  );

  if (!insights) return null;

  const { totalFocusMs, focusByPriority } = insights;
  const maxProjectMs = insights.focusByProject[0]?.ms ?? 0;

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-zinc-100">Insights</h1>
      <p className="mt-1 text-sm text-zinc-500">This week</p>

      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label="Total focus" value={formatDuration(totalFocusMs)} />
        <StatCard label="Completed" value={`${insights.completedCount} tasks`} />
        <StatCard label="Projects" value={String(insights.projectsWithFocus)} />
      </div>

      <section className="mt-10">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">
          Focus by project
        </h2>
        {insights.focusByProject.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">No focus time recorded this week yet.</p>
        ) : (
          <div className="mt-3 space-y-2">
            {insights.focusByProject.map(({ project, ms }) => (
              <div key={project.id} className="flex items-center gap-3">
                <span className="w-44 truncate text-sm text-zinc-300">{project.name}</span>
                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/5">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${maxProjectMs > 0 ? (ms / maxProjectMs) * 100 : 0}%`,
                      backgroundColor: project.color ?? "#34d399",
                    }}
                  />
                </div>
                <span className="w-20 text-right text-sm tabular-nums text-zinc-400">
                  {formatDuration(ms)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">
          Priority versus attention
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-medium text-zinc-400">Actual attention</h3>
            {totalFocusMs === 0 ? (
              <p className="text-sm text-zinc-500">No focus time this week.</p>
            ) : (
              <div className="space-y-2">
                {PRIORITY_ORDER.concat("none").map((p) => {
                  const ms = focusByPriority[p];
                  if (ms === 0 && p === "none") return null;
                  const pctValue = totalFocusMs > 0 ? Math.round((ms / totalFocusMs) * 100) : 0;
                  return (
                    <div key={p} className="flex items-center gap-2">
                      <span className={`w-20 text-sm ${PRIORITY_META[p].text}`}>
                        {PRIORITY_META[p].label}
                      </span>
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/5">
                        <div
                          className={`h-full rounded-full ${PRIORITY_META[p].dot}`}
                          style={{ width: `${pctValue}%` }}
                        />
                      </div>
                      <span className="w-10 text-right text-sm tabular-nums text-zinc-400">
                        {pctValue}%
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium text-zinc-400">Remaining tasks</h3>
            <div className="space-y-2">
              {PRIORITY_ORDER.map((p) => (
                <div key={p} className="flex items-center gap-2 text-sm">
                  <span className={`w-20 ${PRIORITY_META[p].text}`}>{PRIORITY_META[p].label}</span>
                  <span className="tabular-nums text-zinc-300">
                    {insights.remainingByPriority[p]}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {insights.observations.length > 0 && (
        <section className="mt-10">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-400">
            Observations
          </h2>
          <ul className="mt-3 space-y-2">
            {insights.observations.map((o) => (
              <li key={o} className="rounded-lg bg-white/5 px-4 py-3 text-sm text-zinc-300">
                {o}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-edge bg-card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">{label}</p>
      <p className="mt-1 text-xl font-semibold text-zinc-100">{value}</p>
    </div>
  );
}
