import { read, type StudioDb } from "./database.ts";
import { localReceiver, relayFields, shareableResult } from "./relay-policy.ts";
import { id, parseInputs, requireThat, stamp, StudioError } from "./validation.ts";
import type { CompletionTrigger, Relay, Rule, RuleView, Run, StudioApp, Values } from "./types.ts";

export function validateRelay(db:StudioDb, app:StudioApp, trigger:CompletionTrigger) {
  requireThat(app.id !== trigger.appId,"This trigger would form a loop",409);
  const source = read<StudioApp>(db,"apps",trigger.appId);
  requireThat(!source.archived && source.revision === trigger.sourceRevision,"relaySourceChanged",409);
  requireThat(shareableResult(source.spec),"relayOutputRequired");
  requireThat(relayFields(app.spec).some(f => f.name === trigger.field),"relayFieldRequired");
  requireThat(trigger.mode === "review" || localReceiver(app.spec),"relayReviewRequired");
}

/** Enqueue once in the transaction that records the final step. Old history
 * is never scanned, even on re-enable or after a machine change. */
export function enqueueResults(db:StudioDb, run:Run) {
  const last = run.attempts.at(-1);
  if (run.state !== "completed" || last?.state !== "done" || last.index !== run.app.spec.steps.length-1 ||
    !shareableResult(run.app.spec) || !last.output.trim()) return;
  db.prepare("INSERT INTO relay_queue(rule,run) SELECT id,? FROM rules WHERE active=1 " +
    "AND json_extract(data,'$.trigger.kind')='completed' AND json_extract(data,'$.trigger.appId')=? " +
    "AND json_extract(data,'$.trigger.sourceRevision')=?").run(run.id,run.app.id,run.app.revision);
}

export function firstResult(db:StudioDb, key:string) {
  const row = db.prepare("SELECT run,problem FROM relay_queue WHERE rule=? ORDER BY seq LIMIT 1").get(key);
  if (row) return { runId:String(row.run), ...(row.problem ? {problem:String(row.problem)} : {}) };
}

export function describeQueue(db:StudioDb, rule:Rule): RuleView {
  if (rule.trigger.kind !== "completed" || !rule.enabled) return rule;
  const head = firstResult(db,rule.id);
  const pending = head ? { ...head, count:Number(db.prepare("SELECT count(*) AS n FROM relay_queue WHERE rule=?").get(rule.id)?.n) } : null;
  const inFlight = db.prepare("SELECT id FROM runs WHERE rule=? AND state NOT IN ('completed','cancelled') LIMIT 1").get(rule.id);
  return { ...rule, ...(pending ? {pending} : {}), ...(inFlight ? {inFlight:String(inFlight.id)} : {}) };
}

export function skipResult(db:StudioDb, key:string, revision:number, runId:string) {
  const rule = read<Rule>(db,"rules",id(key));
  stamp(revision,rule.revision);
  const head = firstResult(db,rule.id);
  requireThat(head && head.runId === id(runId) && rule.enabled && rule.trigger.kind === "completed","relayQueueChanged",409);
  db.prepare("DELETE FROM relay_queue WHERE rule=? AND run=?").run(key,runId);
}

/** Re-read both the rule and the referenced receipt in the same transaction
 * as admission. The only dynamic value is assigned to one named text input. */
export function prepareRelay(db:StudioDb, app:StudioApp, rule:Rule, trigger:CompletionTrigger, runId:string) {
  validateRelay(db,app,trigger);
  const source = read<Run>(db,"runs",runId);
  const last = source.attempts.at(-1);
  requireThat(source.state === "completed" && source.app.id === trigger.appId && source.app.revision === trigger.sourceRevision &&
    last?.state === "done" && last.index === source.app.spec.steps.length-1 && last.output.trim(),"resultUnavailable",409);
  let inputs: Values;
  try {
    inputs = parseInputs(app.spec.fields,{...rule.inputs,[trigger.field]:last.output});
  } catch (error) {
    if (!(error instanceof StudioError)) throw error;
    // A long result must not be truncated or accidentally replaced by a
    // default. Leave the item at the head for a deliberate manual handoff.
    db.prepare("UPDATE relay_queue SET problem='relayTooLong' WHERE rule=? AND run=?").run(rule.id,runId);
    return;
  }
  const mobileInput = source.origin === "mobile" || source.mobileInput;
  const relay:Relay = { field:trigger.field, sourceRevision:trigger.sourceRevision,
    mode: mobileInput ? "review" : trigger.mode, ...(mobileInput ? {mobileInput:true} : {}) };
  return {
    inputs, handoff:{runId,revision:source.revision,field:relay.field},
    event:{id:rule.id,text:source.app.spec.title,relay},
  };
}

/** Only the normal workspace can approve. Revalidate after edits and preserve
 * whether the final text still matches the source on both receipts. */
export function reviewResult(db:StudioDb, run:Run, answer:string, now:number) {
  const relay = run.relay;
  requireThat(run.origin === "trigger" && relay?.mode === "review" && relay.reviewedAt === undefined &&
    run.reason === "relayReview" && run.state === "paused" && !run.attempts.length && !run.cursor,"relayQueueChanged",409);
  requireThat(answer.trim(),"handoffFieldInvalid");
  const inputs = parseInputs(run.app.spec.fields,{...run.inputs,[relay.field]:answer});
  if (inputs[relay.field] !== run.inputs[relay.field]) {
    db.prepare("UPDATE run_links SET verbatim=0 WHERE child=?").run(run.id);
    relay.edited=true;
  }
  relay.reviewedAt=now;
  run.inputs=inputs;
  run.state="queued";
}
