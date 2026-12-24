import { addDays, addMonths } from "date-fns";
import { Pause, Play, X } from "lucide-react";
import { useState } from "react";
import { localDateOnly } from "../../services/recurrence";
import { isSeriesPaused } from "../../services/seriesModel";
import { pauseSeries, unpauseSeries } from "../../services/seriesService";
import { DateTimePicker } from "../../shared/components/DueDatePicker";
import type { Task } from "../../shared/types";
import { dueState } from "../../shared/utils/time";
import { reportError } from "../../store/uiStore";

const PRESETS: { label: string; resumeOn: (now: Date) => Date }[] = [
  { label: "1 week", resumeOn: (now) => addDays(now, 7) },
  { label: "2 weeks", resumeOn: (now) => addDays(now, 14) },
  { label: "1 month", resumeOn: (now) => addMonths(now, 1) },
];

/**
 * Pause a series for a chosen period. The skipped days never pile up as
 * overdue copies, and the grid keeps its anchor, so resuming - automatic
 * on the chosen day, or early via the button - lands back on the original
 * cadence. Used by both series surfaces (panel card and ghost dialog).
 */
/** "Tomorrow" reads as "tomorrow" mid-sentence; "7 Jan" stays as is. */
function midSentence(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

export function SeriesPauseControl({ template }: { template: Task }) {
  const [choosing, setChoosing] = useState(false);
  const paused = isSeriesPaused(template);

  const pauseUntil = (resumeOn: string) => {
    setChoosing(false);
    if (resumeOn <= localDateOnly(new Date())) {
      reportError(new Error("past resume day"), "Pick a day after today for the series to resume.");
      return;
    }
    void pauseSeries(template.id, resumeOn).catch((err) =>
      reportError(err, "The series could not be paused."),
    );
  };

  if (!paused && !choosing) {
    return (
      <button
        type="button"
        onClick={() => setChoosing(true)}
        title="Pause the series for a period. Skipped dates never pile up; it resumes by itself."
        className="-mx-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
      >
        <Pause className="h-3.5 w-3.5" aria-hidden />
        Pause series...
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-amber-400/20 bg-amber-400/5 px-2.5 py-2">
      {paused && (
        <>
          <div className="flex items-center gap-2">
            <Pause className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden />
            <span className="min-w-0 flex-1 text-sm text-amber-200">
              Paused · resumes {midSentence(dueState(template.recurrencePausedUntil!).label)}
            </span>
          </div>
          <div className="mt-1.5 flex items-center justify-end gap-1.5">
            {!choosing && (
              <button
                type="button"
                onClick={() => setChoosing(true)}
                className="rounded-md px-1.5 py-1 text-xs text-amber-200/70 hover:bg-white/10 hover:text-amber-100"
              >
                Change
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setChoosing(false);
                void unpauseSeries(template.id).catch((err) =>
                  reportError(err, "The series could not be resumed."),
                );
              }}
              className="flex items-center gap-1 rounded-md bg-amber-400/15 px-2 py-1 text-xs font-medium text-amber-200 hover:bg-amber-400/25"
            >
              <Play className="h-3 w-3" aria-hidden />
              Resume now
            </button>
          </div>
        </>
      )}
      {choosing && (
        <div className={paused ? "mt-2 border-t border-amber-400/10 pt-2" : ""}>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-zinc-400">Pause for</span>
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => pauseUntil(localDateOnly(p.resumeOn(new Date())))}
                className="rounded-md bg-black/30 px-2 py-1 text-xs text-zinc-300 hover:bg-white/10 hover:text-zinc-100"
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              aria-label="Cancel pausing"
              onClick={() => setChoosing(false)}
              className="ml-auto rounded-md p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="text-xs text-zinc-500">or until</span>
            <DateTimePicker
              value={paused ? template.recurrencePausedUntil : undefined}
              onChange={(v) => {
                if (v) pauseUntil(v.slice(0, 10));
              }}
              allowAllDay
              placeholder="Pick a day"
              ariaLabel="Resume date"
            />
          </div>
          <p className="mt-1.5 text-xs text-zinc-500">
            Skipped dates don't pile up; the series resumes on its own.
          </p>
        </div>
      )}
    </div>
  );
}
