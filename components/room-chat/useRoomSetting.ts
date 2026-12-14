import { useEffect, useRef, useState } from "react";
import type { CollaborationRoom } from "@/lib/room-types";
import { defaultTeamBudget } from "@/lib/team/budget";

// Chat events and periodic reconciliation both deliver new room objects.
// Reset a draft only when this field's saved value or its room actually changes.
export function useRoomSetting<T>(roomId: string, saved: T, equal: (a: T, b: T) => boolean = Object.is) {
  const [value, setValue] = useState(saved);
  const previous = useRef({ roomId, saved });
  useEffect(() => {
    const before = previous.current;
    previous.current = { roomId, saved };
    if (before.roomId !== roomId || !equal(before.saved, saved)) setValue(saved);
  }, [roomId, saved, equal]);
  return [value, setValue] as const;
}

export function useCoordinationDraft({ id, coordination }: CollaborationRoom, actor: string | undefined) {
  const [coordinationMode, setCoordinationMode] = useRoomSetting(id, coordination.mode);
  const [coordinatorId, setCoordinatorId] = useRoomSetting(id, actor ?? "");
  const [maxConcurrency, setMaxConcurrency] = useRoomSetting(id, coordination.maxConcurrency);
  const [planApproval, setPlanApproval] = useRoomSetting(id, coordination.planApproval ?? "never");
  const [adaptiveReplan, setAdaptiveReplan] = useRoomSetting(id, coordination.adaptiveReplan !== false);
  const [budget, setBudget] = useRoomSetting(id, coordination.budget ?? defaultTeamBudget(),
    (a, b) => a.maxWallClockMs === b.maxWallClockMs && a.maxDispatches === b.maxDispatches);
  const [routerModel, setRouterModel] = useRoomSetting(id, coordination.routerModel ?? null,
    (a, b) => a?.provider === b?.provider && a?.modelId === b?.modelId);
  const [leaseMinutes, setLeaseMinutes] = useRoomSetting(id, Math.round(coordination.leaseDurationMs / 60_000));
  return {
    coordinationMode, setCoordinationMode, coordinatorId, setCoordinatorId, maxConcurrency, setMaxConcurrency,
    planApproval, setPlanApproval, adaptiveReplan, setAdaptiveReplan, budget, setBudget,
    routerModel, setRouterModel, leaseMinutes, setLeaseMinutes,
  };
}
