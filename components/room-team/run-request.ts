import type { TeamRunState } from "@/lib/team-types";
import type { TeamRunDecision } from "@/lib/team/run-decisions";

export async function requestRoomRunMutation(
  roomId: string, sessionId: string, runId: string, action: "resume" | "cancel" | TeamRunDecision,
): Promise<TeamRunState> {
  const operation = typeof action === "string" ? action : "decision";
  const payload = typeof action === "object" ? action : action === "cancel" ? { reason: "用户停止本次团队任务。" } : {};
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/runs/${encodeURIComponent(runId)}/${operation}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, sessionId }),
  });
  const result = await response.json() as { run?: TeamRunState; error?: string | { message?: string } };
  if (!response.ok || !result.run) {
    throw new Error(typeof result.error === "string" ? result.error : result.error?.message ?? `HTTP ${response.status}`);
  }
  return result.run;
}
