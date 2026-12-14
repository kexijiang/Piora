import { createHash, randomUUID } from "node:crypto";
import { canStart, dispatchable } from "./batches/gate.ts";
import { requireSources } from "./library.ts";
import { verified } from "./verification/checks.ts";
import { appVersion, recordStep } from "./catalog.ts";
import { matches } from "./conditions.ts";
import { enqueueResults, reviewResult } from "./relay.ts";
import { connectRuns } from "./handoffs.ts";
import { render } from "./template.ts";
import { requireNewRequest } from "./retention.ts";
import { summary } from "./summary.ts";
export { summary } from "./summary.ts";
import { all, read, unpack, type StudioDb } from "./database.ts";
import { id, integer, parseInputs, requireThat, stamp, str } from "./validation.ts";
import { modelStep, terminal, type Attempt, type Control, type Origin, type Relay, type Run, type RunRequest, type RunSummary, type StudioApp } from "./types.ts";

export const LEASE_MS = 90_000;
const MAX_ATTEMPTS = 80;

export const runFilters = {
  all: "1", open: "state NOT IN ('completed','cancelled')", active: "state IN ('queued','running')",
  running:"state='running'",queued:"state='queued'",review:"state IN ('paused','waiting','failed','interrupted')",
  attention: "state IN ('paused','waiting','failed','interrupted')", completed: "state='completed'", cancelled: "state='cancelled'",
};
export function recentRuns(db: StudioDb, limit = 60, appId?: string, offset = 0, filter: keyof typeof runFilters = "all", ruleId?: string,
  options: { parent?: string; origin?: Origin; query?: string } = {}): RunSummary[] {
  const args = [...appId ? [id(appId)] : [], ...ruleId ? [id(ruleId)] : []];
  let where = runFilters[filter] + (appId ? " AND app=?" : "") + (ruleId ? " AND rule=?" : "");
  if (filter==="queued") where += " AND "+dispatchable;
  if (options.parent) {
    where += " AND id IN (SELECT child FROM run_links WHERE parent=?)";
    args.push(id(options.parent));
  }
  if (options.origin) {
    where += " AND json_extract(brief,'$.origin')=?";
    args.push(options.origin);
  }
  const term = options.query?.trim();
  if (term) {
    // Search the visible task content. Never match configuration, source paths,
    // command metadata, hidden prompts or an unrelated saved application version.
    where += " AND (instr(lower(json_extract(brief,'$.title')),lower(?))>0" +
      " OR EXISTS (SELECT 1 FROM json_each(runs.data,'$.inputs') AS i WHERE instr(lower(i.value),lower(?))>0)" +
      " OR EXISTS (SELECT 1 FROM json_each(runs.data,'$.attempts') AS a WHERE " +
      "instr(lower(json_extract(a.value,'$.output')),lower(?))>0 OR instr(lower(json_extract(a.value,'$.error')),lower(?))>0))";
    args.push(term,term,term,term);
  }
  const order = filter==="review"
    ? "CASE state WHEN 'waiting' THEN 1 WHEN 'interrupted' THEN 2 WHEN 'paused' THEN 3 ELSE 4 END, updated ASC,id ASC"
    : filter==="queued" ? "updated ASC,id ASC" : "updated DESC,id DESC";
  const brief = "CASE WHEN state='queued' AND NOT "+dispatchable+
    " THEN json_set(brief,'$.batchBlocked',json('true')) ELSE brief END";
  return all<RunSummary>(db, "SELECT "+brief+" AS data FROM runs WHERE " + where + " ORDER BY " + order + " LIMIT ? OFFSET ?",
    ...args, integer(limit, 1, 100), integer(offset, 0));
}
export function getRun(db: StudioDb, key: string): Run {
  return read<Run>(db, "runs", id(key));
}
export function admit(db: StudioDb, request: RunRequest, origin: Origin = "manual", event?: { id: string; text: string; relay?: Relay },
  now = Date.now(), batch?: Run["batch"]): Run {
  const reqKey = origin + ":" + id(request.key);
  requireNewRequest(db,reqKey);
  const fingerprint = createHash("sha256").update(JSON.stringify([request.appId, request.revision, request.inputs,
    ...(request.handoff ? [request.handoff] : []), ...(batch ? [batch] : [])])).digest("hex");
  const existing = db.prepare("SELECT fingerprint,data FROM runs WHERE request=?").get(reqKey);
  if (existing) {
    requireThat(existing.fingerprint === fingerprint, "This action was already submitted with different inputs", 409);
    return unpack<Run>(existing);
  }
  const app = read<StudioApp>(db, "apps", id(request.appId));
  stamp(request.revision, app.revision);
  requireThat(!app.archived, "This app has been archived", 409);
  if (app.spec.steps.some(s => s.kind === "search")) requireSources(db, app.binding.sources);
  const inputs = parseInputs(app.spec.fields, request.inputs);
  if (event?.relay) requireThat(origin === "trigger" && request.handoff,"handoffFieldInvalid");
  const run: Run = {
    id: randomUUID(), app: appVersion(app), inputs, origin,
    ...(batch ? {batch} : {}),
    ...(event ? { ruleId: event.id, event: event.text } : {}),
    state: event?.relay?.mode === "review" ? "paused" : "queued", cursor: 0, attempts: [], started: now, updated: now, revision: 1,
    ...(event?.relay ? {relay:event.relay, ...(event.relay.mode === "review" ? {reason:"relayReview"} : {})} : {}),
  };
  db.prepare("INSERT INTO runs (id,app,request,fingerprint,rule,state,updated,data,brief) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(run.id, app.id, reqKey, fingerprint, event?.id ?? null, run.state, now, JSON.stringify(run), JSON.stringify(summary(run)));
  if (request.handoff) connectRuns(db,request.handoff,run);
  return run;
}

function persist(db: StudioDb, run: Run, now: number, owner?: string, lease = now + LEASE_MS) {
  run.updated = now;
  run.revision++;
  db.prepare("UPDATE runs SET data=?, brief=?, state=?, updated=?, owner=?, lease=? WHERE id=?")
    .run(JSON.stringify(run), JSON.stringify(summary(run)), run.state, now, owner ?? null, owner ? lease : null, run.id);
  if (run.state === "completed") enqueueResults(db,run);
  return run;
}
export function renew(db: StudioDb, key: string, owner: string, now = Date.now()) {
  return db.prepare("UPDATE runs SET lease=? WHERE id=? AND owner=? AND state='running' AND lease>?")
    .run(now + LEASE_MS, key, owner, now).changes === 1;
}
export function usedBudget(run: Run) {
  return run.attempts.filter(a => a.state !== "skipped" && modelStep(run.app.spec.steps[a.index].kind)).length;
}
export function claim(db: StudioDb, key: string, owner: string, now = Date.now()): Run | undefined {
  const run = getRun(db, key);
  if (run.state !== "queued" || (run.batch && !canStart(db,key))) return;
  let step = run.app.spec.steps[run.cursor];
  // Resolve branches on the frozen inputs and previous checkpoints inside the
  // claim transaction. A skipped action gets no lease, side effect or budget.
  while (step?.when && run.attempts.length < MAX_ATTEMPTS &&
    !matches(step.when,render("{{" + step.when.slot + "}}",run,() => []))) {
    run.attempts.push({index:run.cursor,state:"skipped",started:now,ended:now,output:"",proofs:[]});
    advance(run);
    if (run.cursor >= run.app.spec.steps.length) {
      persist(db,run,now);
      return;
    }
    step = run.app.spec.steps[run.cursor];
  }
  if (!step || run.attempts.length >= MAX_ATTEMPTS) {
    run.state = "failed";
    run.reason = "attemptLimit";
    persist(db, run, now);
    return;
  }
  if (modelStep(step.kind) && usedBudget(run) >= run.app.binding.budget + (run.extraBudget ?? 0)) {
    run.state = "paused";
    run.reason = "budget";
    persist(db, run, now);
    return;
  }
  run.state = "running";
  run.attempts.push({ index: run.cursor, state: "running", started: now, output: "", proofs: [] });
  return persist(db, run, now, owner);
}
export function linkSession(db: StudioDb, key: string, owner: string, session: { sessionId: string; commandId?: string }, now = Date.now()) {
  requireThat(renew(db, key, owner, now), "This step is no longer active", 409);
  const run = getRun(db, key);
  Object.assign(run.attempts.at(-1)!, session);
  persist(db, run, now, owner);
}

export interface StepResult extends Pick<Attempt, "output" | "proofs" | "usage" | "error" | "citations" | "verification"> {
  wait?: boolean;
  unknown?: boolean;
}
function advance(run: Run) {
  run.cursor++;
  run.state = run.cursor === run.app.spec.steps.length ? "completed" : run.pauseRequested ? "paused" : "queued";
  delete run.pauseRequested;
}
/** The owner token fences late tool responses. Checkpoint and row insertion are indivisible. */
export function finish(db: StudioDb, key: string, owner: string, result: StepResult, now = Date.now()) {
  if (!renew(db, key, owner, now)) return;
  const run = getRun(db, key);
  const attempt = run.attempts.at(-1)!;
  attempt.output = result.output.slice(0, 24000);
  attempt.proofs = result.proofs.slice(0, 40);
  if (result.citations) attempt.citations = result.citations;
  if (result.usage) attempt.usage = result.usage;
  const step=run.app.spec.steps[run.cursor];
  if (step.kind==="agent" && step.checks?.length) {
    if (result.verification) attempt.verification=result.verification;
    // Fail closed at the durable checkpoint, even for a worker that never
    // reported verification. Do not lose an underlying error or interruption.
    if (!result.error && !result.unknown && (result.wait || !verified(step.checks,result.verification))) {
      result={...result,error:"verificationRequired"};
    }
  }
  if (result.error || result.unknown) {
    run.state = attempt.state = result.unknown ? "interrupted" : "failed";
    attempt.error = result.error?.slice(0, 2000) || "interrupted";
    attempt.ended = now;
    delete run.pauseRequested;
  } else if (result.wait) {
    run.state = attempt.state = "waiting";
    delete run.pauseRequested;
  } else {
    if (run.app.spec.steps[run.cursor].kind === "record") {
      const entry = recordStep(db, run, attempt.output, now);
      attempt.proofs.push({ kind: "local", label: "entry", detail: entry.id, at: now });
    }
    attempt.state = "done";
    attempt.ended = now;
    advance(run);
  }
  return persist(db, run, now);
}

/** This is the only recovery path for an already-issued operation without a live worker.
 * User review is mandatory before running the step again. Never replay an external action. */
export function recover(db: StudioDb, now = Date.now()) {
  const stale = all<Run>(db, "SELECT data FROM runs WHERE state='running' AND lease<=?", now);
  for (const run of stale) {
    const attempt = run.attempts.at(-1)!;
    attempt.state = "interrupted";
    attempt.error = "leaseExpired";
    attempt.ended = now;
    run.state = "interrupted";
    delete run.pauseRequested;
    persist(db, run, now);
  }
  return stale.length;
}
export function queue(db: StudioDb) {
  return db.prepare("SELECT id FROM runs WHERE state='queued' AND "+dispatchable+" ORDER BY updated ASC LIMIT 10").all().map(r => String(r.id));
}

/** Full profile imports move between hosts. Local restarts continue to use the lease recovery path. */
export function stopForRestore(db: StudioDb) {
  const now = Date.now();
  for (const row of db.prepare("SELECT id FROM runs WHERE state NOT IN ('completed','cancelled')").all()) {
    const run = getRun(db,String(row.id));
    const last = run.attempts.at(-1);
    if (last && (last.state === "running" || last.state === "waiting")) {
      last.state = "cancelled";
      last.ended = now;
    }
    run.state = "cancelled";
    run.reason = "restored";
    delete run.pauseRequested;
    persist(db,run,now);
  }
}

export function control(db: StudioDb, key: string, revision: number, action: Control, answer = "", now = Date.now(), viaPhone = false) {
  const run = getRun(db, key);
  stamp(revision, run.revision);
  requireThat(!terminal(run.state), "This task has finished", 409);
  requireThat(!viaPhone || !run.batch && !run.relay && action !== "approve","relayReviewRequired",403);
  if (action === "approve") {
    reviewResult(db,run,answer,now);
  } else if (action === "cancel") {
    if (run.state === "running" || run.state === "waiting") {
      const last = run.attempts.at(-1)!;
      last.state = "cancelled";
      last.ended = now;
    }
    run.state = "cancelled";
    delete run.pauseRequested;
  } else if (action === "pause" && (run.state === "running" || run.state === "queued")) {
    if (run.batch && run.state==="queued") requireThat(canStart(db,key),"batchHeld",409);
    if (run.state === "running") {
      // Pin the existing expiry. A late UI request must never renew a lost worker's lease.
      const worker = db.prepare("SELECT owner,lease FROM runs WHERE id=? AND lease>?").get(key,now);
      requireThat(worker && typeof worker.owner === "string", "leaseExpired", 409);
      run.pauseRequested = true;
      return persist(db, run, now, worker.owner, Number(worker.lease));
    }
    run.state = "paused";
  } else if (action === "resume" && run.state === "paused" && !run.reason) {
    run.state = "queued";
  } else if (action === "extend" && run.state === "paused" && run.reason === "budget") {
    run.extraBudget = (run.extraBudget ?? 0) + 1;
    run.state = "queued";
  } else if (action === "retry" && (run.state === "failed" || run.state === "interrupted") && run.reason !== "attemptLimit") {
    run.state = "queued";
  } else if (action === "answer" && run.state === "waiting") {
    const last = run.attempts.at(-1)!;
    last.state = "done";
    last.ended = now;
    last.proofs.push({ kind: "human", label: "confirmed", detail: last.output, at: now });
    last.output = str(answer, 4000);
    if (viaPhone) run.mobileInput = true;
    advance(run);
  } else {
    requireThat(false, "This action is no longer available", 409);
  }
  delete run.reason;
  return persist(db, run, now);
}
