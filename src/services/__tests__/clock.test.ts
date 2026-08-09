import { describe, expect, it } from "vitest";
import { hlcNow, observeClock, serverNow, setServerTime } from "../clock";

describe("server-anchored clock", () => {
  it("corrects local time by the measured offset", () => {
    const t = Date.now();
    // Server reports being 5 minutes ahead of us, zero round-trip.
    setServerTime(t + 300_000, t, t);
    expect(serverNow() - Date.now()).toBeGreaterThan(299_000);
    expect(serverNow() - Date.now()).toBeLessThan(301_000);
    setServerTime(t, t, t); // reset to no skew for other tests
  });

  it("assumes the server spoke at the round-trip midpoint", () => {
    const t = Date.now();
    // 200ms round-trip; server time equals our midpoint → offset ≈ 0.
    setServerTime(t + 100, t, t + 200);
    expect(Math.abs(serverNow() - Date.now())).toBeLessThan(50);
  });

  it("persists the offset for offline boots", () => {
    const t = Date.now();
    setServerTime(t + 60_000, t, t);
    expect(Number(localStorage.getItem("focus:clock-offset"))).toBeGreaterThan(59_000);
    setServerTime(t, t, t);
  });
});

describe("hybrid logical clock", () => {
  it("is strictly monotonic", () => {
    const a = hlcNow();
    const b = hlcNow();
    const c = hlcNow();
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it("ratchets past observed remote clocks so replies outrank what they saw", () => {
    // A device with a fast clock stamped an edit an hour in the future.
    const fastRemote = Date.now() + 3_600_000;
    observeClock(fastRemote);
    // Our next local edit must still win the LWW comparison against it.
    expect(hlcNow()).toBeGreaterThan(fastRemote);
  });

  it("ignores garbage observations", () => {
    const before = hlcNow();
    observeClock(Number.NaN);
    observeClock(-5);
    const after = hlcNow();
    expect(after).toBeGreaterThan(before);
    expect(after).toBeLessThan(Date.now() + 7_200_000_000);
  });
});
