import { describe, expect, it } from "vitest";
import {
  dayBefore,
  localDateOnly,
  nextSlotAfter,
  occurrencesBetween,
  recurrenceLabel,
  timeSuffix,
} from "../recurrence";

// Pure schedule math. The grid is anchored at the series' anchor date and
// INCLUDES it: anchor + k*interval for k >= 0. Callers exclude the anchor
// slot by setting the after-watermark to the anchor date (a visible first
// occurrence already covers it).
describe("recurrence math", () => {
  it("walks the anchored grid, exclusive-after to inclusive-through", () => {
    expect(
      occurrencesBetween({ freq: "daily", interval: 1 }, "2026-09-20", "2026-09-20", "2026-09-23"),
    ).toEqual(["2026-09-21", "2026-09-22", "2026-09-23"]);
    // The anchor itself is a slot when the watermark sits before it.
    expect(
      occurrencesBetween({ freq: "daily", interval: 1 }, "2026-09-20", "2026-09-19", "2026-09-21"),
    ).toEqual(["2026-09-20", "2026-09-21"]);
    // Weekly stays on the anchor's weekday.
    expect(
      occurrencesBetween({ freq: "weekly", interval: 1 }, "2026-09-03", "2026-09-03", "2026-09-24"),
    ).toEqual(["2026-09-10", "2026-09-17", "2026-09-24"]);
    // Nothing before the watermark, nothing after today.
    expect(
      occurrencesBetween({ freq: "weekly", interval: 2 }, "2026-09-03", "2026-09-17", "2026-09-30"),
    ).toEqual([]);
  });

  it("monthly clamps to the target month's length", () => {
    expect(
      occurrencesBetween({ freq: "monthly", interval: 1 }, "2026-01-31", "2026-01-31", "2026-03-31"),
    ).toEqual(["2026-02-28", "2026-03-28"]);
  });

  it("nextSlotAfter projects the ghost's date", () => {
    expect(nextSlotAfter({ freq: "weekly", interval: 1 }, "2026-09-03", "2026-09-10")).toBe(
      "2026-09-17",
    );
    // The anchor itself, when the watermark sits before it.
    expect(nextSlotAfter({ freq: "weekly", interval: 1 }, "2026-09-03", "2026-09-02")).toBe(
      "2026-09-03",
    );
    // A timed anchor still projects a date-only slot.
    expect(nextSlotAfter({ freq: "daily", interval: 2 }, "2026-09-03T09:30:00", "2026-09-03")).toBe(
      "2026-09-05",
    );
  });

  it("tolerates a nonsense interval by clamping to 1", () => {
    expect(
      occurrencesBetween({ freq: "daily", interval: 0 }, "2026-09-20", "2026-09-20", "2026-09-22"),
    ).toEqual(["2026-09-21", "2026-09-22"]);
  });

  it("labels rules for tooltips and the panel", () => {
    expect(recurrenceLabel({ freq: "daily", interval: 1 })).toBe("Repeats every day");
    expect(recurrenceLabel({ freq: "weekly", interval: 2 })).toBe("Repeats every 2 weeks");
    expect(recurrenceLabel({ freq: "monthly", interval: 3 })).toBe("Repeats every 3 months");
  });

  it("localDateOnly formats local dates", () => {
    expect(localDateOnly(new Date(2026, 8, 3))).toBe("2026-09-03");
  });

  it("dayBefore crosses month and year boundaries", () => {
    expect(dayBefore("2026-09-03")).toBe("2026-09-02");
    expect(dayBefore("2026-03-01")).toBe("2026-02-28");
    expect(dayBefore("2026-01-01")).toBe("2025-12-31");
  });

  it("timeSuffix extracts the timed part of a due value", () => {
    expect(timeSuffix("2026-09-03T09:30:00")).toBe("T09:30:00");
    expect(timeSuffix("2026-09-03")).toBe("");
    expect(timeSuffix(undefined)).toBe("");
  });
});
