import { describe, expect, it } from "vitest";
import { localDateOnly, nextOccurrence, occurrencesBetween, recurrenceLabel } from "../recurrence";

// Pure schedule math: occurrencesBetween drives the spawn-model
// materializer; nextOccurrence remains the general "next slot" helper.
describe("recurrence math", () => {
  const today = new Date(2026, 8, 24); // 2026-09-24 local

  it("daily advances by the interval", () => {
    expect(nextOccurrence({ freq: "daily", interval: 1 }, "2026-09-24", today)).toBe("2026-09-25");
    expect(nextOccurrence({ freq: "daily", interval: 3 }, "2026-09-24", today)).toBe("2026-09-27");
  });

  it("weekly advances by weeks", () => {
    expect(nextOccurrence({ freq: "weekly", interval: 1 }, "2026-09-24", today)).toBe("2026-10-01");
    expect(nextOccurrence({ freq: "weekly", interval: 2 }, "2026-09-24", today)).toBe("2026-10-08");
  });

  it("monthly clamps to the target month's length", () => {
    expect(nextOccurrence({ freq: "monthly", interval: 1 }, "2026-01-31", new Date(2026, 0, 31))).toBe(
      "2026-02-28",
    );
    expect(nextOccurrence({ freq: "monthly", interval: 1 }, "2026-08-31", new Date(2026, 7, 31))).toBe(
      "2026-09-30",
    );
  });

  it("an overdue task catches up past today instead of landing in the past", () => {
    // Due three weeks ago, completed today: next is tomorrow, not last week.
    expect(nextOccurrence({ freq: "daily", interval: 1 }, "2026-09-03", today)).toBe("2026-09-25");
    expect(nextOccurrence({ freq: "weekly", interval: 1 }, "2026-09-03", today)).toBe("2026-10-01");
  });

  it("an early completion moves to the occurrence after the printed due", () => {
    // Due next week, completed today: one step from the due, not from today.
    expect(nextOccurrence({ freq: "weekly", interval: 1 }, "2026-10-01", today)).toBe("2026-10-08");
  });

  it("preserves a time-of-day suffix", () => {
    expect(nextOccurrence({ freq: "daily", interval: 1 }, "2026-09-24T09:30:00", today)).toBe(
      "2026-09-25T09:30:00",
    );
  });

  it("year boundaries roll over", () => {
    expect(
      nextOccurrence({ freq: "monthly", interval: 1 }, "2026-12-15", new Date(2026, 11, 15)),
    ).toBe("2027-01-15");
    expect(nextOccurrence({ freq: "daily", interval: 1 }, "2026-12-31", new Date(2026, 11, 31))).toBe(
      "2027-01-01",
    );
  });

  it("tolerates a nonsense interval by clamping to 1", () => {
    expect(nextOccurrence({ freq: "daily", interval: 0 }, "2026-09-24", today)).toBe("2026-09-25");
  });

  it("occurrencesBetween walks the anchored grid, exclusive-after to inclusive-through", () => {
    expect(
      occurrencesBetween({ freq: "daily", interval: 1 }, "2026-09-20", "2026-09-20", "2026-09-24"),
    ).toEqual(["2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24"]);
    // Watermark skips already-spawned slots.
    expect(
      occurrencesBetween({ freq: "daily", interval: 1 }, "2026-09-20", "2026-09-22", "2026-09-24"),
    ).toEqual(["2026-09-23", "2026-09-24"]);
    // Weekly keeps the anchor's weekday; nothing before it has arrived.
    expect(
      occurrencesBetween({ freq: "weekly", interval: 2 }, "2026-09-10", "2026-09-10", "2026-10-09"),
    ).toEqual(["2026-09-24", "2026-10-08"]);
    // Anchor in the future: no slots yet.
    expect(
      occurrencesBetween({ freq: "daily", interval: 1 }, "2026-10-01", "2026-10-01", "2026-09-24"),
    ).toEqual([]);
  });

  it("labels rules for the card tooltip", () => {
    expect(recurrenceLabel({ freq: "daily", interval: 1 })).toBe("Repeats every day");
    expect(recurrenceLabel({ freq: "weekly", interval: 2 })).toBe("Repeats every 2 weeks");
  });

  it("localDateOnly formats local dates", () => {
    expect(localDateOnly(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});
