import { canStart } from "./batches/gate.ts";
import { read, unpack, type StudioDb } from "./database.ts";
import type { Handoff, RelatedRun, Run, RunDetail, RunSummary } from "./types.ts";
import { id, integer, object, requireThat, stamp, str } from "./validation.ts";

export function parseHandoff(value: unknown): Handoff {
  const input = object(value);
  return { runId: id(input.runId), revision: integer(input.revision), field: str(input.field,40) };
}

/** Link two receipts in the child's admission transaction. The child only
 * receives the confirmed form inputs, never the parent's runtime or bindings. */
export function connectRuns(db: StudioDb, handoff: Handoff, child: Run) {
  const prior = read<Run>(db,"runs",id(handoff.runId));
  stamp(handoff.revision,prior.revision);
  const output = prior.attempts.findLast(attempt => attempt.state === "done")?.output;
  requireThat(prior.state === "completed" && output, "resultUnavailable", 409);
  const field = child.app.spec.fields.find(f => f.name === handoff.field);
  const automatic = child.origin === "trigger" && child.relay?.field === handoff.field &&
    child.relay.sourceRevision === prior.app.revision && output === child.inputs[handoff.field];
  requireThat(field && (child.origin === "manual" || automatic) && child.inputs[field.name]?.trim(), "handoffFieldInvalid");
  db.prepare("INSERT INTO run_links(parent,child,field,verbatim) VALUES(?,?,?,?)")
    .run(prior.id,child.id,field.name,Number(output === child.inputs[field.name]));
}

function project(row: Record<string, unknown>): RelatedRun {
  const run = unpack<RunSummary>(row);
  return { id: run.id, state: run.state, title: run.title, started: run.started,
    field: String(row.field), verbatim: Boolean(row.verbatim) };
}

/** A read projection only. Links vanish when either receipt is removed. */
export function runDetail(db: StudioDb, key: string): RunDetail {
  const run = read<Run>(db,"runs",id(key));
  const parent = db.prepare("SELECT runs.brief AS data, field, verbatim FROM run_links JOIN runs ON runs.id=parent WHERE child=?")
    .get(key);
  const next = db.prepare("SELECT runs.brief AS data, field, verbatim FROM run_links JOIN runs ON runs.id=child WHERE parent=? " +
    "ORDER BY runs.updated DESC,runs.id DESC LIMIT 6").all(key);
  return {
    ...run, ...(run.batch && run.state==="queued" && !canStart(db,key) ? {batchBlocked:true} : {}),
    ...(parent ? { parent: project(parent) } : {}),
    ...(next.length ? { children: next.slice(0,5).map(project), moreChildren: next.length > 5 } : {}),
  };
}
