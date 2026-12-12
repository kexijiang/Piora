import type { AutomationDefinition, AutomationRun } from "../automation-types";
import type { SessionCommandRecord, SessionCommandStatus } from "../session-message-types";

export const COMMAND_TIMEOUT_MS = 24 * 60 * 60 * 1_000;
export const TERMINAL = new Set<SessionCommandStatus>(["completed", "failed", "cancelled", "expired", "interrupted"]);
export const receiptKey = (run: AutomationRun) => "automation:" + run.automationId + ":" + run.id;
export function terminalState(status: SessionCommandStatus): AutomationRun["status"] {
  switch (status) {
    case "completed": return "succeeded";
    case "cancelled": return "cancelled";
    case "interrupted": return "interrupted";
    default: return "failed";
  }
}

/** Only an unchanged, recent job which has not reached a tool can be resumed.
 * Dispatching or running commands without a terminal receipt are ambiguous. */
export function recoveryAction(job: AutomationDefinition | undefined, run: AutomationRun, command: SessionCommandRecord | undefined, now: number) {
  const sessionId = run.sessionId ?? (job?.target.type === "session" ? job.target.sessionId : undefined);
  const current = job?.status === "ACTIVE" && job.updatedAt === run.definitionRevision &&
    run.createdAt <= now && now - run.createdAt < COMMAND_TIMEOUT_MS;
  if (!command) return current && run.status === "queued" && !run.commandId && !run.sessionId && run.startedAt === undefined
    ? "start" : "inspect";
  if (command.idempotencyKey !== receiptKey(run) || (run.commandId && run.commandId !== command.commandId) ||
      command.targetSessionId !== sessionId || command.source !== "system") return "inspect";
  if (TERMINAL.has(command.status)) return "settle";
  if (command.status !== "accepted" && command.status !== "queued") return "inspect";
  if (command.workflowAction || command.operation || command.teamExecution || command.queuePaused || command.delivery !== "next_turn" ||
      command.expiresAt !== undefined && command.expiresAt <= now || !current || command.content !== job?.prompt) return "cancel";
  return "resume";
}
