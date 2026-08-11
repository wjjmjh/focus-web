/**
 * Time for a multi-device world, two mechanisms:
 *
 * 1. Server-anchored wall clock. The client measures its clock offset
 *    against the server NTP-style and `serverNow()` is local time
 *    corrected by it, so every device stamps timestamps from effectively
 *    one clock even when system clocks are wrong. Accuracy measures
 *    (mirroring real NTP):
 *      - burst sampling: /api/time is asked several times and only the
 *        sample with the smallest round trip is trusted (smallest bound
 *        on where in the trip the server spoke);
 *      - the round trip is timed with performance.now(), a monotonic
 *        stopwatch, so a wall-clock adjustment mid-sample can't corrupt
 *        the measurement — a sample where stopwatch and wall clock
 *        disagree is discarded outright;
 *      - the server reports both receive and send instants (NTP t2/t3),
 *        so its own processing time is subtracted from the trip;
 *      - the offset is re-measured periodically (startClockSync) and on
 *        SSE reconnect, tracking drift and post-sleep clock jumps.
 *    The offset persists so an offline boot reuses the last one.
 *
 * 2. Hybrid logical clock for LWW/OR-Set ordering. `hlcNow()` is strictly
 *    monotonic within this window AND never goes below any clock this
 *    device has observed in remote data (`observeClock`) — so an edit
 *    made after seeing another edit always outranks it, regardless of
 *    either machine's clock.
 */

const OFFSET_KEY = "focus:clock-offset";

let offsetMs = 0;
try {
  offsetMs = Number(localStorage.getItem(OFFSET_KEY) ?? 0) || 0;
} catch {
  // No storage: uncorrected local clock until the first time sample.
}

function applyOffset(ms: number): void {
  offsetMs = ms;
  try {
    localStorage.setItem(OFFSET_KEY, String(Math.round(ms)));
  } catch {
    // In-memory offset still applies for this session.
  }
}

/**
 * Records the server's reported time against a request's local send /
 * receive instants. Assumes the server spoke at the round-trip midpoint,
 * which cancels the travel time. Coarse two-timestamp fallback used by the
 * boot health check; syncServerClock() refines it.
 */
export function setServerTime(serverNowMs: number, sentAt: number, receivedAt: number): void {
  applyOffset(serverNowMs - (sentAt + receivedAt) / 2);
}

interface TimeSample {
  /** Server clock minus local clock, per the NTP four-timestamp formula. */
  offset: number;
  /** Pure network round trip (server processing subtracted) — the error bound. */
  delay: number;
}

async function sampleServerTime(): Promise<TimeSample | undefined> {
  const p1 = performance.now();
  const t1 = Date.now();
  const res = await fetch("/api/time", { signal: AbortSignal.timeout(4000) });
  const p4 = performance.now();
  const t4 = Date.now();
  if (!res.ok) return undefined;
  const body = (await res.json()) as { recv?: number; send?: number };
  if (typeof body.recv !== "number" || typeof body.send !== "number") return undefined;
  // Wall clock and stopwatch disagree on how long the trip took: the wall
  // clock was adjusted mid-sample, so its endpoints are unusable.
  if (Math.abs(t4 - t1 - (p4 - p1)) > 10) return undefined;
  const delay = Math.max(0, p4 - p1 - (body.send - body.recv));
  const offset = (body.recv - t1 + (body.send - t4)) / 2;
  return { offset, delay };
}

/**
 * Measures the clock offset against the server: a burst of samples, of
 * which only the one with the tightest round trip is adopted. Never
 * throws — an unreachable server just keeps the current offset.
 */
export async function syncServerClock(samples = 5): Promise<void> {
  let best: TimeSample | undefined;
  for (let i = 0; i < samples; i++) {
    try {
      const s = await sampleServerTime();
      if (s && (best === undefined || s.delay < best.delay)) best = s;
    } catch {
      // Offline or timed out — the remaining samples may still land.
    }
  }
  if (best) applyOffset(best.offset);
}

let clockTimer: ReturnType<typeof setInterval> | undefined;

/** Re-measures the offset every few minutes so it tracks drift all day. */
export function startClockSync(intervalMs = 5 * 60_000): void {
  if (clockTimer !== undefined) return;
  clockTimer = setInterval(() => {
    void syncServerClock();
  }, intervalMs);
}

/** Local wall time corrected to the server's clock. */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

let last = 0;
let observedFloor = 0;

/** Raises the logical floor to a clock seen in remote data. */
export function observeClock(ts: number): void {
  if (Number.isFinite(ts) && ts > observedFloor) observedFloor = ts;
}

export function hlcNow(): number {
  last = Math.max(serverNow(), observedFloor + 1, last + 1);
  return last;
}
