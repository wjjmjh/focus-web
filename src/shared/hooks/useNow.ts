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
    let id: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (id === undefined) id = setInterval(() => setNow(new Date(serverNow())), intervalMs);
    };
    const stop = () => {
      if (id !== undefined) {
        clearInterval(id);
        id = undefined;
      }
    };
    // Hidden tabs don't need ticking timers; refresh immediately on return
    // so displays never show the pre-sleep value (P08).
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        setNow(new Date(serverNow()));
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [intervalMs]);
  return now;
}
