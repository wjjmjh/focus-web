import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { db } from "../../db/database";
import { buildInsightsCsv, computeRangeInsights } from "../../services/insights";
import { PRIORITY_META } from "../../shared/components/PriorityBadge";
import type { Priority } from "../../shared/types";
import { useNow } from "../../shared/hooks/useNow";
import { serverNow } from "../../services/clock";
import { addWeeks, startOfDay, startOfWeek, subDays } from "date-fns";
import { formatDuration } from "../../shared/utils/time";
import { downloadBlob } from "../../shared/utils/download";

const PRIORITY_ORDER: Priority[] = ["critical", "high", "medium", "low"];

type RangeKey = "week" | "lastWeek" | "days30";
const RANGE_LABEL: Record<RangeKey, string> = {
  week: "This week",
  lastWeek: "Last week",
  days30: "Last 30 days",
};

function rangeFor(key: RangeKey, nowMs: number): { start: Date; end: Date } {
  const now = new Date(nowMs);
  if (key === "week") {
    return {
      start: startOfWeek(now, { weekStartsOn: 1 }),
      end: startOfWeek(addWeeks(now, 1), { weekStartsOn: 1 }),
    };
  }
  if (key === "lastWeek") {
    return {
      start: startOfWeek(addWeeks(now, -1), { weekStartsOn: 1 }),
      end: startOfWeek(now, { weekStartsOn: 1 }),
    };
  }
  return { start: startOfDay(subDays(now, 29)), end: startOfDay(addWeeks(now, 1)) };
}

export function InsightsPage() {
  // Second-granular so running focus time visibly ticks in the totals.
  const now = useNow(1000);
  const [rangeKey, setRangeKey] = useState<RangeKey>("week");
  // The comparison window is the equal-length period directly before the
  // selected one, so the load covers both (P02: still range-limited).
  const { start, end } = useMemo(() => rangeFor(rangeKey, serverNow()), [rangeKey]);
  const prevStart = useMemo(
    () => new Date(start.getTime() - (end.getTime() - start.getTime())),
    [start, end],
  );
  const loadFromISO = prevStart.toISOString();
  const data = useLiveQuery(async () => {
    const [startedIn, endedIn, open, tasks, projects, activities] = await Promise.all([
      db.focusSessions.where("startedAt").aboveOrEqual(loadFromISO).toArray(),
      db.focusSessions.where("endedAt").aboveOrEqual(loadFromISO).toArray(),
      db.focusSessions.filter((s) => s.endedAt === undefined).toArray(),
      db.tasks.toArray(),
      db.projects.toArray(),
      db.taskActivities.filter((a) => a.type === "completed" && a.createdAt >= loadFromISO).toArray(),
    ]);
    const byId = new Map([...startedIn, ...endedIn, ...open].map((s) => [s.id, s]));
    return { sessions: [...byId.values()], tasks, projects, activities };
  }, [loadFromISO]);

  const insights = useMemo(
    () => (data ? computeRangeInsights(data, start, end, now) : undefined),
    [data, start, end, now],
  );
  const previous = useMemo(
    () => (data ? computeRangeInsights(data, prevStart, start, now) : undefined),
    [data, prevStart, start, now],
  );

  const exportCsv = () => {
    if (!data) return;
    const csv = buildInsightsCsv(data, start, end, now);
    downloadBlob(
      new Blob([csv], { type: "text/csv" }),
      `focus-insights-${start.toISOString().slice(0, 10)}.csv`,
    );
  };

  if (!insights) return null;

  const { totalFocusMs, focusByPriority } = insights;
  const maxProjectMs = insights.focusByProject[0]?.ms ?? 0;

  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold text-zinc-100">Insights</h1>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {(Object.keys(RANGE_LABEL) as RangeKey[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setRangeKey(key)}
            className={`rounded-full px-3 py-1 text-xs ${
              rangeKey === key
                ? "bg-white text-zinc-900"
                : "bg-white/5 text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {RANGE_LABEL[key]}
          </button>
        ))}
        <button
          type="button"
          onClick={exportCsv}
          className="ml-auto rounded-full px-3 py-1 text-xs text-emerald-400 hover:underline"
        >
          Export CSV
        </button>
      </div>
      {previous && (
        <p className="mt-2 text-sm text-zinc-500">
          {insights.totalFocusMs === 0 && previous.totalFocusMs === 0
            ? "No focus time in this or the previous period."
            : previous.totalFocusMs === 0
              ? "No focus time in the previous period to compare against."
              : `${insights.totalFocusMs >= previous.totalFocusMs ? "+" : "−"}${Math.abs(
                  Math.round(
                    ((insights.totalFocusMs - previous.totalFocusMs) / previous.totalFocusMs) * 100,
                  ),
                )}% focus time vs the previous ${RANGE_LABEL[rangeKey].toLowerCase().replace("this ", "").replace("last ", "")}`}
        </p>
      )}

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
