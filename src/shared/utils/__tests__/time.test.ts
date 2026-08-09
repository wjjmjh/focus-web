import { describe, expect, it } from "vitest";
import { dueState, formatClock, formatDuration } from "../time";

const HOUR = 3600_000;
const MINUTE = 60_000;

describe("formatDuration", () => {
  it("is always second-granular", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(12_000)).toBe("12s");
    expect(formatDuration(38 * MINUTE + 12_000)).toBe("38m 12s");
    expect(formatDuration(HOUR + 42 * MINUTE + 18_000)).toBe("1h 42m 18s");
    expect(formatDuration(2 * HOUR + 2 * MINUTE + 5_000)).toBe("2h 02m 05s");
  });

  it("changes every second so a live display visibly ticks", () => {
    expect(formatDuration(48 * MINUTE)).not.toBe(formatDuration(48 * MINUTE + 1000));
    expect(formatDuration(3 * HOUR)).not.toBe(formatDuration(3 * HOUR + 1000));
  });

  it("clamps negatives to zero", () => {
    expect(formatDuration(-5000)).toBe("0s");
  });
});

describe("formatClock", () => {
  it("renders hh:mm:ss", () => {
    expect(formatClock(HOUR + 42 * MINUTE + 18_000)).toBe("01:42:18");
    expect(formatClock(0)).toBe("00:00:00");
  });
});

describe("dueState", () => {
  const now = new Date(2026, 7, 9, 12, 0, 0); // Sun 9 Aug 2026, 12:00:00 local

  it("keeps all-day semantics: due today is not overdue", () => {
    expect(dueState("2026-08-09", now)).toEqual({ label: "Today", overdue: false });
    expect(dueState("2026-08-08", now)).toEqual({ label: "Overdue by 1 day", overdue: true });
    expect(dueState("2026-08-10", now).label).toBe("Tomorrow");
  });

  it("shows the time for timed dues", () => {
    expect(dueState("2026-08-09T14:30:05", now)).toEqual({
      label: "Today 14:30:05",
      overdue: false,
    });
    expect(dueState("2026-08-10T09:00:00", now).label).toBe("Tomorrow 09:00:00");
  });

  it("marks a timed due overdue the second it passes, with second precision", () => {
    const passed = dueState("2026-08-09T11:59:30", now);
    expect(passed.overdue).toBe(true);
    expect(passed.label).toBe("Overdue by 30s");

    const exact = dueState("2026-08-09T12:00:00", now);
    expect(exact.overdue).toBe(true);
  });

  it("falls back to day-level overdue labels past midnight", () => {
    expect(dueState("2026-08-08T23:59:59", now)).toEqual({
      label: "Overdue by 1 day",
      overdue: true,
    });
  });
});
