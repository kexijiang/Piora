import type { Run, RunSummary } from "./types.ts";
import { runUsage } from "./usage-totals.ts";

export function summary(run: Run, includeSession = true): RunSummary {
  const { app, attempts, id, started, updated, cursor, origin, state, ruleId, revision, reason } = run;
  const last = attempts.findLast(a => a.state !== "skipped");
  // A receiver often produces the same fixed label for many distinct inputs.
  // Show the approved incoming text in history, never on Today or the phone.
  const excerpt = run.relay ? run.inputs[run.relay.field] : last?.output;
  const skipped = attempts.filter(a => a.state === "skipped").map(a => a.index);
  const agentSession = includeSession && attempts.findLast(a => a.sessionId)?.sessionId;
  const usage = runUsage(run);
  return {
    id, started, updated, cursor, origin, state, ruleId, revision, reason, appId: app.id,
    ...(agentSession ? { agentSession } : {}),
    ...(run.batch ? {batch:run.batch} : {}),
    ...(run.relay ? {relay:true} : {}),
    ...(skipped.length ? {skipped} : {}),
    title: app.spec.title, icon: app.spec.icon, step: app.spec.steps[cursor]?.title ?? "",
    total: app.spec.steps.length, preview: (last?.error ?? excerpt ?? "").replace(/\s+/g, " ").slice(0, 160),
    tokens: usage.tokens,
    ...(!usage.unpriced && usage.estimated != null ? { cost: usage.estimated } : {}),
  };
}
