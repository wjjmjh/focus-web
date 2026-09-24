import { Minus, Plus } from "lucide-react";
import type { TaskRecurrence } from "../types";

const FREQS: { key: TaskRecurrence["freq"] | "none"; label: string }[] = [
  { key: "none", label: "None" },
  { key: "daily", label: "Daily" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
];

const NOUN: Record<TaskRecurrence["freq"], string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};

interface RecurrencePickerProps {
  value?: TaskRecurrence;
  onChange: (next: TaskRecurrence | undefined) => void;
}

/**
 * Repeat rule editor: frequency pills (the same idiom as the status
 * buttons) and a stepper for the "every N" interval — no native controls,
 * which never match the theme.
 */
export function RecurrencePicker({ value, onChange }: RecurrencePickerProps) {
  const active = value?.freq ?? "none";
  const setInterval = (n: number) => {
    if (!value) return;
    onChange({ ...value, interval: Math.max(1, Math.min(365, n)) });
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex gap-1.5" role="group" aria-label="Repeat">
        {FREQS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-pressed={active === key}
            onClick={() =>
              onChange(key === "none" ? undefined : { freq: key, interval: value?.interval ?? 1 })
            }
            className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
              active === key
                ? "bg-white text-zinc-900"
                : "bg-white/5 text-zinc-400 hover:bg-white/10"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {value && (
        <div className="flex items-center gap-1.5 text-xs text-zinc-400">
          every
          <button
            type="button"
            aria-label="Repeat less often"
            disabled={value.interval <= 1}
            onClick={() => setInterval(value.interval - 1)}
            className="rounded-md bg-white/5 p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-40 disabled:hover:bg-white/5"
          >
            <Minus className="h-3 w-3" aria-hidden />
          </button>
          <span className="min-w-14 text-center font-medium text-zinc-300">
            {value.interval <= 1 ? NOUN[value.freq] : `${value.interval} ${NOUN[value.freq]}s`}
          </span>
          <button
            type="button"
            aria-label="Repeat more often"
            disabled={value.interval >= 365}
            onClick={() => setInterval(value.interval + 1)}
            className="rounded-md bg-white/5 p-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-200 disabled:opacity-40 disabled:hover:bg-white/5"
          >
            <Plus className="h-3 w-3" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
