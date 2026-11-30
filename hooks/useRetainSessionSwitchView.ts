"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { retainSessionSwitchView, type SessionSwitchView } from "@/lib/session-prefetch";

export function useRetainSessionSwitchView(sessionId: RefObject<string | null>, view: SessionSwitchView) {
  const committedView = useRef(view);
  useLayoutEffect(() => { committedView.current = view; });
  useLayoutEffect(() => () => {
    if (sessionId.current) retainSessionSwitchView(sessionId.current, committedView.current);
  }, [sessionId]);
}
