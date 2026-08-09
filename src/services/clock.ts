/**
 * Time for a multi-device world, two mechanisms:
 *
 * 1. Server-anchored wall clock. The server reports its time in
 *    /api/health; the client measures the request round-trip and derives
 *    this device's clock offset (NTP-style midpoint). `serverNow()` is
 *    local time corrected by that offset, so every device stamps
 *    timestamps from effectively one clock even when system clocks are
 *    wrong. The offset persists so an offline boot reuses the last one.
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
  // No storage: uncorrected local clock until the first health check.
}

/**
 * Records the server's reported time against a request's local send /
 * receive instants. Assumes the server spoke at the round-trip midpoint,
 * which cancels the travel time.
 */
export function setServerTime(serverNowMs: number, sentAt: number, receivedAt: number): void {
  offsetMs = serverNowMs - (sentAt + receivedAt) / 2;
  try {
    localStorage.setItem(OFFSET_KEY, String(Math.round(offsetMs)));
  } catch {
    // In-memory offset still applies for this session.
  }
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
