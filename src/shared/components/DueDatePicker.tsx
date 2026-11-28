import { format } from "date-fns";
import { CalendarDays } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DayPicker } from "react-day-picker";

/** "2026-08-15" → local Date (never via Date.parse, which would read it as UTC). */
function parseDateOnly(value: string): Date {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Splits "2026-08-15T14:30:05" into date and time parts; time is "" for all-day. */
function splitDue(value: string): { date: string; time: string } {
  const [date, time = ""] = value.split("T");
  return { date, time };
}

const pad = (n: number) => String(n).padStart(2, "0");

interface PopoverPos {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

interface DateTimePickerProps {
  /** Local value: "2026-08-15" (all-day) or "2026-08-15T14:30:05" (timed). */
  value?: string;
  onChange: (next: string | null) => void;
  /** Allow a date without a time ("All day"). Off = time always required. */
  allowAllDay?: boolean;
  /**
   * Offer a "Clear date" action inside the popover. Deliberately NOT an
   * inline × next to the trigger: in the task panel that × sat flush with
   * the drawer's close ×, and people clearing their due date by accident
   * while trying to close the drawer was a recurring misclick.
   */
  allowClear?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}

/**
 * Calendar + scrollable time-column picker, themed to the app palette.
 * The popover is fixed-positioned and flips/shrinks to stay inside the
 * viewport, so it also works from dialogs and the right-hand panel.
 */
export function DateTimePicker({
  value,
  onChange,
  allowAllDay = false,
  allowClear = false,
  placeholder = "Set date",
  ariaLabel,
}: DateTimePickerProps) {
  const [pos, setPos] = useState<PopoverPos>();
  const rootRef = useRef<HTMLDivElement>(null);
  const open = pos !== undefined;
  const parts = value ? splitDue(value) : undefined;
  const selected = parts ? parseDateOnly(parts.date) : undefined;
  const time = parts?.time ?? "";
  const [h, m, s] = time ? time.split(":").map(Number) : [undefined, undefined, undefined];

  const toggle = () => {
    if (open) {
      setPos(undefined);
      return;
    }
    const rect = rootRef.current!.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const up = below < 540 && above > below;
    setPos({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 320)),
      ...(up
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 }),
      maxHeight: Math.min(540, up ? above : below),
    });
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setPos(undefined);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPos(undefined);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const emitDate = (date: string | undefined) => {
    if (!date) {
      onChange(null);
      return;
    }
    if (time) {
      onChange(`${date}T${time}`);
    } else if (allowAllDay) {
      onChange(date);
    } else {
      onChange(`${date}T00:00:00`);
    }
  };

  const emitTime = (nh?: number, nm?: number, ns?: number) => {
    const date = parts?.date ?? format(new Date(), "yyyy-MM-dd");
    if (nh === undefined) {
      onChange(date);
      return;
    }
    onChange(`${date}T${pad(nh)}:${pad(nm ?? 0)}:${pad(ns ?? 0)}`);
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={ariaLabel ?? (value ? `${placeholder}: ${value.replace("T", " ")}` : placeholder)}
        className={`flex w-full items-center gap-2 rounded-lg border border-edge px-2 py-1.5 text-left text-sm hover:border-zinc-600 ${
          value ? "text-zinc-100" : "text-zinc-500"
        } ${open ? "border-emerald-500/60" : ""}`}
      >
        <CalendarDays className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />
        {selected
          ? format(selected, "EEE d MMM yyyy") + (time ? ` · ${time}` : "")
          : placeholder}
      </button>
      {open && (
        <div
          data-picker-open
          className="fixed z-50 overflow-y-auto rounded-xl border border-edge bg-card p-3 shadow-xl"
          style={{ left: pos.left, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
        >
          <DayPicker
            mode="single"
            selected={selected}
            defaultMonth={selected}
            weekStartsOn={1}
            onSelect={(day) => {
              emitDate(day ? format(day, "yyyy-MM-dd") : undefined);
              if (allowAllDay && !time) setPos(undefined);
            }}
          />
          <div className="mt-2 border-t border-edge-soft pt-2">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                Time
              </span>
              {allowAllDay &&
                (time ? (
                  <button
                    type="button"
                    onClick={() => emitTime(undefined)}
                    className="text-xs text-zinc-500 hover:text-zinc-200"
                  >
                    All day
                  </button>
                ) : (
                  <span className="text-xs text-zinc-600">All day</span>
                ))}
            </div>
            <div className="flex gap-1">
              <TimeColumn label="hours" count={24} value={h} onSelect={(v) => emitTime(v, m, s)} />
              <TimeColumn
                label="minutes"
                count={60}
                value={m}
                disabled={h === undefined}
                onSelect={(v) => emitTime(h ?? 0, v, s)}
              />
              <TimeColumn
                label="seconds"
                count={60}
                value={s}
                disabled={h === undefined}
                onSelect={(v) => emitTime(h ?? 0, m ?? 0, v)}
              />
            </div>
          </div>
          {allowClear && value && (
            <div className="mt-2 border-t border-edge-soft pt-2">
              <button
                type="button"
                onClick={() => {
                  onChange(null);
                  setPos(undefined);
                }}
                aria-label="Clear date"
                className="w-full rounded-lg px-2 py-1 text-center text-xs font-medium text-zinc-500 hover:bg-white/5 hover:text-red-300"
              >
                Clear date
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DueDatePicker({
  value,
  onChange,
}: {
  value?: string;
  onChange: (next: string | null) => void;
}) {
  return (
    <DateTimePicker
      value={value}
      onChange={onChange}
      allowAllDay
      allowClear
      placeholder="Set due date"
    />
  );
}

/** One scrollable unit column (hours/minutes/seconds), shadcn-datetime style. */
function TimeColumn({
  label,
  count,
  value,
  disabled,
  onSelect,
}: {
  label: string;
  count: number;
  value?: number;
  disabled?: boolean;
  onSelect: (v: number) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the selected value centered whenever the column (re)opens or changes.
  useEffect(() => {
    if (value === undefined || !listRef.current) return;
    const el = listRef.current.children[value] as HTMLElement | undefined;
    if (!el) return;
    listRef.current.scrollTop = el.offsetTop - listRef.current.clientHeight / 2 + el.clientHeight / 2;
  }, [value]);

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={`Due ${label}`}
      className={`relative h-36 flex-1 overflow-y-auto rounded-lg bg-well py-1 ${
        disabled ? "pointer-events-none opacity-40" : ""
      }`}
    >
      {Array.from({ length: count }, (_, i) => (
        <button
          key={i}
          type="button"
          role="option"
          aria-selected={i === value}
          onClick={() => onSelect(i)}
          className={`block w-full rounded-md py-1 text-center text-sm tabular-nums ${
            i === value
              ? "bg-emerald-500/15 font-semibold text-emerald-300"
              : "text-zinc-400 hover:bg-white/5 hover:text-zinc-100"
          }`}
        >
          {pad(i)}
        </button>
      ))}
    </div>
  );
}
