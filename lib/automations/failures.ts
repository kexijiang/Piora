import type { AutomationDefinition, AutomationNotification, AutomationRun } from "../automation-types";

const MISSING_SESSION_THRESHOLD = 3;

/** Scheduler history is newest first. Never pause a rebound or edited task for an old run. */
export function settleAutomationFailure(
  job: AutomationDefinition,
  run: AutomationRun,
  history: AutomationRun[],
  notice?: AutomationNotification,
) {
  if (run.status !== "failed" || history[0]?.id !== run.id ||
      job.updatedAt !== run.definitionRevision || job.status !== "ACTIVE" || job.target.type !== "session") return notice;
  const sessionId = job.target.sessionId;
  const missing = (item: AutomationRun) => item.definitionRevision === job.updatedAt && item.sessionId === sessionId &&
    !item.commandId && item.status === "failed" && /^Session not found\.?$/i.test(item.error?.trim() ?? "");
  if (!missing(run)) return notice;
  // A brief gap during session migration shouldn't generate a notification storm.
  const recent = history.slice(0, MISSING_SESSION_THRESHOLD);
  if (recent.length < MISSING_SESSION_THRESHOLD || !recent.every(missing)) return undefined;
  job.status = "PAUSED";
  job.nextRunAt = null;
  job.pauseReason = "missing-session";
  job.updatedAt = Math.max(job.updatedAt + 1, run.completedAt ?? Date.now());
  return notice && { ...notice, pauseReason: job.pauseReason, failureCount: recent.length };
}

/** Also collapse legacy queues before the first poll, including after a restart. */
export function mergeFailureNotifications(notices: AutomationNotification[]) {
  const failures = new Map<string, AutomationNotification>();
  const merged: AutomationNotification[] = [];
  for (const item of notices) {
    if (item.status !== "failed") {
      merged.push(item);
      continue;
    }
    const newest = failures.get(item.automationId);
    if (!newest) {
      const head = { ...item };
      failures.set(item.automationId, head);
      merged.push(head);
    } else if (!newest.pauseReason) {
      newest.failureCount = (newest.failureCount ?? 1) + (item.failureCount ?? 1);
    }
  }
  return merged;
}
