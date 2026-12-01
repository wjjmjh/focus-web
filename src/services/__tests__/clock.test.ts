import { afterEach, describe, expect, it, vi } from "vitest";
import { hlcNow, observeClock, serverNow, setServerTime, syncServerClock } from "../clock";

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

describe("syncServerClock burst sampling", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    const t = Date.now();
    setServerTime(t, t, t); // reset offset for other tests
  });

  /**
   * Scripts a burst: mocks performance.now / Date.now to advance through
   * the given per-sample instants and fetch to return the server stamps.
   * In sampleServerTime the call order is p1, t1, [fetch], p4, t4.
   */
  function scriptBurst(
    samples: { p1: number; p4: number; t1: number; t4: number; recv: number; send: number }[],
  ): void {
    const perfVals = samples.flatMap((s) => [s.p1, s.p4]);
    const dateVals = samples.flatMap((s) => [s.t1, s.t4]);
    vi.spyOn(performance, "now").mockImplementation(() => perfVals.shift() ?? 0);
    vi.spyOn(Date, "now").mockImplementation(() => dateVals.shift() ?? 0);
    let call = 0;
    vi.stubGlobal("fetch", () => {
      const s = samples[call++];
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ recv: s.recv, send: s.send }),
      });
    });
  }

  it("adopts the offset from the tightest round trip in the burst", async () => {
    const base = 1_000_000;
    const skew = 5_000; // server is 5s ahead
    scriptBurst([
      // 100ms trip, asymmetric - its midpoint guess is off by 40ms.
      { p1: base, t1: base, p4: base + 100, t4: base + 100, recv: base + 90 + skew, send: base + 90 + skew },
      // 10ms trip, symmetric - near-exact offset. Must win despite coming second.
      { p1: base + 200, t1: base + 200, p4: base + 210, t4: base + 210, recv: base + 205 + skew, send: base + 205 + skew },
    ]);
    await syncServerClock(2);
    vi.restoreAllMocks();
    expect(serverNow() - Date.now()).toBeGreaterThan(skew - 5);
    expect(serverNow() - Date.now()).toBeLessThan(skew + 5);
  });

  it("subtracts server processing time from the delay ranking", async () => {
    const base = 1_000_000;
    scriptBurst([
      // 100ms trip but the server sat on it for 96ms → true network 4ms.
      { p1: base, t1: base, p4: base + 100, t4: base + 100, recv: base + 2 + 7_000, send: base + 98 + 7_000 },
      // 20ms trip, no processing → network 20ms. Worse than 4ms, must lose.
      { p1: base + 200, t1: base + 200, p4: base + 220, t4: base + 220, recv: base + 210 + 9_999, send: base + 210 + 9_999 },
    ]);
    await syncServerClock(2);
    vi.restoreAllMocks();
    const offset = serverNow() - Date.now();
    expect(offset).toBeGreaterThan(6_500);
    expect(offset).toBeLessThan(7_500);
  });

  it("discards a sample when the wall clock stepped mid-measurement", async () => {
    const t0 = Date.now();
    setServerTime(t0 + 1_234, t0, t0); // known prior offset ≈ 1234ms
    const base = 1_000_000;
    scriptBurst([
      // Stopwatch says 5ms elapsed, wall clock says 500ms: clock was
      // adjusted during the sample. Its huge claimed skew must be ignored.
      { p1: base, t1: base, p4: base + 5, t4: base + 500, recv: base + 90_000, send: base + 90_000 },
    ]);
    await syncServerClock(1);
    vi.restoreAllMocks();
    const offset = serverNow() - Date.now();
    expect(offset).toBeGreaterThan(1_000);
    expect(offset).toBeLessThan(1_500);
  });

  it("keeps the current offset when every sample fails", async () => {
    const t0 = Date.now();
    setServerTime(t0 + 777, t0, t0);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    await syncServerClock(3);
    const offset = serverNow() - Date.now();
    expect(offset).toBeGreaterThan(500);
    expect(offset).toBeLessThan(1_000);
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
