"use client";

import { createContext, useEffect, useMemo, useRef } from "react";

interface ReplyInteraction {
  enabled: boolean;
  insertFollowUp?: (text: string) => void;
}

export const ReplyInteractionContext = createContext<ReplyInteraction | null>(null);

export function useReplyInteraction(enabled: boolean, busy: boolean, insertFollowUp?: ReplyInteraction["insertFollowUp"]): ReplyInteraction {
  const idleValue = useRef(enabled);
  useEffect(() => {
    if (!busy) idleValue.current = enabled;
  }, [busy, enabled]);
  const active = busy ? idleValue.current : enabled;
  return useMemo(() => ({ enabled: active, insertFollowUp }), [active, insertFollowUp]);
}
