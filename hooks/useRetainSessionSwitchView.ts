"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { retainSessionSwitchView, trackMountedSessionHistory, type SessionSwitchView } from "@/lib/session-prefetch";

export function useRetainSessionSwitchView(sessionId: RefObject<string | null>, view: SessionSwitchView, mountedSessionId?: string) {
  const committedView = useRef(view);
  useLayoutEffect(() => { committedView.current = view; });
  useLayoutEffect(() => mountedSessionId ? trackMountedSessionHistory(mountedSessionId) : undefined, [mountedSessionId]);
  useLayoutEffect(() => () => {
    if (sessionId.current) retainSessionSwitchView(sessionId.current, committedView.current);
  }, [sessionId]);
}
