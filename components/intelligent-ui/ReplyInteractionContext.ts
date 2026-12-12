"use client";

import { createContext, useEffect, useMemo, useRef } from "react";
import type { AgentMessage } from "@/lib/types";
import type { CardValues } from "@/lib/intelligent-ui/card";

export interface CardConnection {
  sessionId?: string | null;
  leaf?: string | null;
  branched?: boolean;
  connect?: (id: string) => Promise<() => void>;
}

interface ReplyInteraction extends CardConnection {
  enabled: boolean;
  branch?: string;
  insertFollowUp?: (text: string) => void;
  remember?: (id: string, values?: CardValues) => void;
  followUpData?: (messages: AgentMessage[]) => CardValues[] | undefined;
}

export const ReplyInteractionContext = createContext<ReplyInteraction | null>(null);

export function useReplyInteraction(enabled: boolean | undefined, busy: boolean, insertFollowUp?: ReplyInteraction["insertFollowUp"],
  { sessionId, leaf, branched, connect }: CardConnection = {}): ReplyInteraction {
  const idleValue = useRef(enabled);
  useEffect(() => {
    // A restored stream can be busy before the preferences request resolves.
    // Adopt its first known setting, then keep it for the rest of this turn.
    if (!busy || idleValue.current === undefined) idleValue.current = enabled;
  }, [busy, enabled]);
  const active = (busy ? idleValue.current ?? enabled : enabled) === true;
  const edits = useMemo(() => {
    if (!active || !sessionId || (branched && !leaf)) return;
    // Keep only validated numeric/boolean data, never model-supplied prose or instructions.
    const saved = new Map<string, CardValues>();
    return {
      remember(id: string, values?: CardValues) {
        saved.delete(id);
        if (values) saved.set(id, values);
        if (saved.size > 12) saved.delete(saved.keys().next().value!);
      },
      followUpData(messages: AgentMessage[]) {
        const last = messages.findLast(message => message.role === "assistant" || message.role === "user");
        if (last?.role !== "assistant") return;
        const prefix = sessionId + ":" + last.timestamp + ":";
        const data = [...saved].filter(([id]) => id.startsWith(prefix)).slice(-4).map(([, values]) => values);
        return data.length ? data : undefined;
      },
    };
  }, [active, sessionId, leaf, branched]);
  return useMemo(() => ({ enabled: active, insertFollowUp, sessionId, leaf, branched, connect, ...edits }),
    [active, insertFollowUp, sessionId, leaf, branched, connect, edits]);
}
