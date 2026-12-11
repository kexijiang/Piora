"use client";

import { createContext, useEffect, useMemo, useRef } from "react";

interface ReplyInteraction {
  enabled: boolean;
  insertFollowUp?: (text: string) => void;
}

export const ReplyInteractionContext = createContext<ReplyInteraction | null>(null);

export function useReplyInteraction(enabled: boolean | undefined, busy: boolean, insertFollowUp?: ReplyInteraction["insertFollowUp"]): ReplyInteraction {
  const idleValue = useRef(enabled);
  useEffect(() => {
    // A restored stream can be busy before the preferences request resolves.
    // Adopt its first known setting, then keep it for the rest of this turn.
    if (!busy || idleValue.current === undefined) idleValue.current = enabled;
  }, [busy, enabled]);
  const active = (busy ? idleValue.current ?? enabled : enabled) === true;
  return useMemo(() => ({ enabled: active, insertFollowUp }), [active, insertFollowUp]);
}
