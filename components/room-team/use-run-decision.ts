"use client";

import { useRef, useState } from "react";
import type { TeamRunState } from "@/lib/team-types";
import type { TeamRunDecision } from "@/lib/team/run-decisions";
import { requestRoomRunMutation } from "./run-request";

export function useRunDecision({ roomId, runId, sessionId, locked, onRunChange, onRefresh }: {
  roomId: string;
  runId?: string;
  sessionId: string;
  locked: boolean;
  onRunChange: (run: TeamRunState) => void;
  onRefresh: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const requestInFlight = useRef(false);
  const act = async (action: "cancel" | TeamRunDecision) => {
    if (!runId || locked || requestInFlight.current) return;
    requestInFlight.current = true;
    setPending(true);
    setError(undefined);
    try {
      onRunChange(await requestRoomRunMutation(roomId, sessionId, runId, action));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      onRefresh();
    } finally {
      requestInFlight.current = false;
      setPending(false);
    }
  };
  return { pending, error, act };
}
