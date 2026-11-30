import { useEffect, useState } from "react";

export function useCommandStreamLease(
  sessionId: string | null, allowed: boolean, needed: boolean, intent?: { sessionId: string } | null,
) {
  const [leased, setLeased] = useState<string | null>(null);
  useEffect(() => {
    if (!sessionId || !allowed) { setLeased(null); return; }
    if (needed || intent?.sessionId === sessionId) setLeased(sessionId);
    if (needed) return;
    const timer = setTimeout(() => setLeased(current => current === sessionId ? null : current), 10_000);
    return () => clearTimeout(timer);
  }, [sessionId, allowed, needed, intent]);
  return Boolean(sessionId && allowed && (needed || leased === sessionId));
}
