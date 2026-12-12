import { useEffect, useState } from "react";

/** One clock for the whole project section, regardless of how many folders are open. */
export function useSidebarClock(active: boolean, relativeTimes = false) {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(now);
      const midnight = new Date(now).setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, relativeTimes ? Math.min(30_000, midnight - +now) : midnight - +now);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, [active, relativeTimes]);
  return today;
}
