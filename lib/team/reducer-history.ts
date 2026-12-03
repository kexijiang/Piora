import type { TeamDispatchState, TeamRunEvent, TeamRunEventEnvelope, TeamTask, TeamTaskAttemptRecord } from "../team-types";
import { truncateUtf8 } from "./utf8";

const HISTORY_EVENTS = new Set<TeamRunEvent["type"]>([
  "task.heartbeat", "task.submitted", "task.changes_requested", "task.failed", "task.blocked", "task.interrupted", "dispatch.failed",
]);

export function capturesTeamTaskHistory(event: TeamRunEvent): boolean {
  return HISTORY_EVENTS.has(event.type);
}

export function recordTaskProgress(task: TeamTask, progress: string, envelope: TeamRunEventEnvelope): void {
  if (envelope.captureTaskHistory) task.lastProgress = truncateUtf8(progress, 1024);
}

export function recordTaskAttempt(
  task: TeamTask,
  outcome: TeamTaskAttemptRecord["outcome"],
  reason: string,
  envelope: TeamRunEventEnvelope,
  dispatch?: TeamDispatchState,
): void {
  if (!envelope.captureTaskHistory) return;
  const memberId = dispatch?.memberId ?? task.assignedMemberId;
  if (!memberId) return;
  const attempt = dispatch?.attempt ?? task.attempt;
  const lastProgress = attempt === task.attempt ? task.lastProgress : undefined;
  const record: TeamTaskAttemptRecord = {
    attempt, memberId, outcome, reason: truncateUtf8(reason, 2 * 1024), at: envelope.at,
    ...(lastProgress === undefined ? {} : { lastProgress }),
  };
  task.history = [...(task.history ?? []).slice(-19), record];
  if (attempt === task.attempt) task.lastProgress = undefined;
}
