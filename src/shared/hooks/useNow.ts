import { useEffect, useState } from "react";
import { serverNow } from "../../services/clock";

/**
 * A Date that refreshes every `intervalMs` — in-memory only, never
 * persisted. Server-corrected, so live timers agree across devices even
 * when their system clocks don't.
 */
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date(serverNow()));
  useEffect(() => {
    const id = setInterval(() => setNow(new Date(serverNow())), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
