/** Lamport-ish clock: wall time, strictly monotonic within this window. */
let last = 0;

export function hlcNow(): number {
  last = Math.max(Date.now(), last + 1);
  return last;
}
