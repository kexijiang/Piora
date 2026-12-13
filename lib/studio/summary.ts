import type { Run, RunSummary } from "./types.ts";

export function summary(run: Run, includeSession = true): RunSummary {
  const { app, attempts, id, started, updated, cursor, origin, state, ruleId, revision, reason } = run;
  const last = attempts.findLast(a => a.state !== "skipped");
  // A receiver often produces the same fixed label for many distinct inputs.
  // Show the approved incoming text in history, never on Today or the phone.
  const excerpt = run.relay ? run.inputs[run.relay.field] : last?.output;
  const skipped = attempts.filter(a => a.state === "skipped").map(a => a.index);
  const agentSession = includeSession && attempts.findLast(a => a.sessionId)?.sessionId;
  const costs = attempts.flatMap(a => a.usage?.cost == null ? [] : [a.usage.cost]);
  return {
    id, started, updated, cursor, origin, state, ruleId, revision, reason, appId: app.id,
    ...(agentSession ? { agentSession } : {}),
    ...(run.batch ? {batch:run.batch} : {}),
    ...(run.relay ? {relay:true} : {}),
    ...(skipped.length ? {skipped} : {}),
    title: app.spec.title, icon: app.spec.icon, step: app.spec.steps[cursor]?.title ?? "",
    total: app.spec.steps.length, preview: (last?.error ?? excerpt ?? "").replace(/\s+/g, " ").slice(0, 160),
    tokens: attempts.reduce((total, a) => total + (a.usage?.tokens ?? 0), 0),
    ...(costs.length && costs.length === attempts.filter(a => a.usage).length ? { cost: costs.reduce((a,b) => a + b, 0) } : {}),
  };
}
