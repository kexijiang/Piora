"use client";

import { useEffect, type RefObject } from "react";
import type { IdentityModel } from "@/lib/identities/types";
import { forgetSessionHistory } from "@/lib/session-prefetch";

const eventName = "piora:direct-model-changed";
interface Selection { ids: string[]; model?: IdentityModel }

export function announceDirectModelChanges(ids: string[], model?: IdentityModel) {
  if (!ids?.length) return;
  // A pending selection changes the history projection without touching its file timestamp.
  for (const id of ids) forgetSessionHistory(id);
  window.dispatchEvent(new CustomEvent<Selection>(eventName, { detail: { ids, model } }));
}

interface DirectModelTarget {
  sessionIdRef: RefObject<string | null>;
  agentRunningRef: RefObject<boolean>;
  sessionLoadAbortRef: RefObject<AbortController | null>;
  setCurrentModelOverride: (model: IdentityModel) => void;
  loadSession: (id: string) => Promise<unknown>;
}

export function useDirectModelChanges({
  sessionIdRef, agentRunningRef, sessionLoadAbortRef, setCurrentModelOverride, loadSession,
}: DirectModelTarget) {
  useEffect(() => {
    function update(event: Event) {
      const id = sessionIdRef.current;
      const change = (event as CustomEvent<Selection>).detail;
      // Running turns keep their actual model. Settlement already reloads the next selection.
      if (!id || agentRunningRef.current || !change?.ids?.includes(id)) return;
      if (change.model) setCurrentModelOverride(change.model);
      // Cancelling a pending choice restores the recorded session model. A read
      // started before this edit must also be replaced before it can restore a stale label.
      if (!change.model || sessionLoadAbortRef.current) void loadSession(id);
    }
    window.addEventListener(eventName, update);
    return () => window.removeEventListener(eventName, update);
  }, [sessionIdRef, agentRunningRef, sessionLoadAbortRef, setCurrentModelOverride, loadSession]);
}
