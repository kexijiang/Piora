import { randomBytes } from "node:crypto";
import { agendaCommand, checkAgendaAccess } from "./agenda.ts";
import { hasPendingApplicationRestore } from "../../app-backup-state.ts";
import { all, read, transact, write, type StudioDb } from "../database.ts";
import { admit, control, getRun } from "../runs.ts";
import type { RunSummary, StudioApp } from "../types.ts";
import { id, integer, object, option, requireThat, str } from "../validation.ts";
import type { PhoneOptions } from "./types.ts";

export interface Wake {
  wake(): void;
  cancel(key: string): void;
}

const usesTools = (app: StudioApp) => app.spec.steps.some(s => s.kind === "agent");
const PAGE = 8;
const EXCERPT = 2000;
const sections = {
  review: "'waiting','paused','failed','interrupted'",
  active: "'running','queued'",
  recent: "'completed','cancelled'",
};

function selected(db: StudioDb, grant: PhoneOptions, key: string) {
  const ref = grant.apps.find(a => a.id === key);
  requireThat(ref, "This application is not shared", 403);
  const app = read<StudioApp>(db, "apps", key);
  requireThat(!app.archived && ref.revision === app.revision && (ref.epoch ?? 0) === (app.shareEpoch ?? 0),
    "This application has changed", 403);
  if (grant.agenda) checkAgendaAccess(db,grant,app,ref);
  if ((grant.control || grant.launch) && usesTools(app)) {
    requireThat(grant.tools === true, "Confirm access to apps with project tools on the desktop", 403);
  }
  return app;
}

/** Capture the archive generation from the computer. No client can supply it. */
export function bindPhone(grant: PhoneOptions) {
  return transact(db => {
    const apps = grant.apps.map(ref => ({ ...ref, epoch: read<StudioApp>(db,"apps",ref.id).shareEpoch ?? 0 }));
    const bound = { ...grant, apps, agendaSecret: grant.agenda === "complete" ? randomBytes(32).toString("hex") : undefined };
    for (const ref of apps) selected(db,bound,ref.id);
    return bound;
  });
}
export function checkGrant(grant: PhoneOptions) {
  requireThat(!hasPendingApplicationRestore(), "Restart the desktop after the pending restore", 503);
  transact(db => { for (const ref of grant.apps) selected(db,grant,ref.id); });
}

/** Explicit projection. Never spread desktop receipts, error messages, command
 * details, session IDs or intermediate results onto the remote connection. */
function card(db: StudioDb, app: StudioApp, run: RunSummary, grant: PhoneOptions) {
  const { id, state, cursor, revision, updated } = run;
  const steps = app.spec.steps.map(s => s.title);
  const skipped = run.skipped ?? [];
  let result = steps.length-1;
  if (state === "completed") while (result >= 0 && skipped.includes(result)) result--;
  const finalKind = app.spec.steps[result]?.kind;
  const show = state === "waiting" ? grant.control :
    state === "completed" && ["text","report","calculate","record","prompt","agent"].includes(finalKind ?? "");
  const value = show && db.prepare("SELECT substr(json_extract(data,?),1,?) AS output FROM runs WHERE id=?")
    .get("$.attempts[#-" + (steps.length-result) + "].output",EXCERPT+1,id)?.output;
  const text = typeof value === "string" ? value : "";
  return {
    id, state, cursor, revision, updated, title: app.spec.title, steps, skipped,
    step: steps[cursor] ?? "", total: steps.length, tools: usesTools(app),
    preview: text.slice(0, EXCERPT), truncated: text.length > EXCERPT,
    ...(state === "completed" && finalKind === "report" && text && text.length <= EXCERPT ? { report: true } : {}),
    canResume: state === "paused" && run.reason !== "budget",
    ...(run.reason === "budget" ? {reason: "budget"} : {}),
  };
}

function overview(db: StudioDb, grant: PhoneOptions, pages: Record<string, unknown>) {
  const apps = grant.apps.map(ref => selected(db, grant, ref.id));
  const byId = new Map(apps.map(app => [app.id,app]));
  const filter = apps.map(() => "(app=? AND json_extract(data,'$.app.revision')=?)").join(" OR ");
  const args = apps.flatMap(app => [app.id,app.revision]);
  const paging: Record<string,{page:number;count:number;more:boolean}> = {};
  const runs = Object.entries(sections).flatMap(([key,states]) => {
    // A grant for the destination app never shares another app's automated
    // handoff. Filter before counting and paginating, including old receipts.
    const where = " FROM runs WHERE (" + filter + ") AND state IN (" + states + ") AND json_extract(brief,'$.relay') IS NULL AND json_extract(brief,'$.batch') IS NULL";
    const count = Number(db.prepare("SELECT count(*) AS n" + where).get(...args)?.n);
    const page = Math.min(integer(pages[key] ?? 0,0), Math.max(0, Math.ceil(count / PAGE)-1));
    paging[key] = {page,count,more:(page+1)*PAGE<count};
    const order = key === "review" ? "(state='waiting') DESC," : "";
    return all<RunSummary>(db, "SELECT brief AS data" + where + " ORDER BY " + order + "updated DESC,id DESC LIMIT ? OFFSET ?",
      ...args,PAGE,page*PAGE).map(run => card(db,byId.get(run.appId)!,run,grant));
  });
  return {
    control: grant.control, launch: grant.launch, paging,
    apps: apps.map(app => ({ id: app.id, revision: app.revision, title: app.spec.title,
      fields: grant.launch ? app.spec.fields : [], ai: app.spec.steps.some(s => s.kind === "agent" || s.kind === "prompt"),
      tools: usesTools(app) })),
    runs,
  };
}

export function phoneCommand(grant: PhoneOptions, raw: unknown, runner: Wake) {
  requireThat(!hasPendingApplicationRestore(), "Restart the desktop after the pending restore", 503);
  const data = object(raw);
  if (grant.agenda) return transact(db => {
    const apps = grant.apps.map(ref=>selected(db,grant,ref.id));
    return agendaCommand(db,grant,apps,data);
  }, data.action !== "overview");
  if (data.action === "overview") return transact(db => overview(db,grant,object(data.pages ?? {})));
  if (data.action === "run") {
    requireThat(grant.launch, "Starting tasks is disabled", 403);
    const run = write(db => {
      const app = selected(db, grant, id(data.appId));
      requireThat(!usesTools(app) || data.allowTools === true, "Confirm agent tools", 409);
      return admit(db, { appId: app.id, revision: integer(data.revision), key: id(data.key), inputs: object(data.inputs) as Record<string, string> }, "mobile");
    });
    runner.wake();
    return { id: run.id };
  }
  requireThat(grant.control, "Read only", 403);
  const action = option(data.action, ["answer", "pause", "resume", "cancel"] as const);
  const key = id(data.id);
  write(db => {
    const run = getRun(db, key);
    const app = selected(db, grant, run.app.id);
    requireThat(!run.batch,"Review this batch on the computer",403);
    requireThat(!run.relay,"Review this handoff on the computer",403);
    requireThat(run.app.revision === app.revision, "This task belongs to another app version", 403);
    if (action === "answer") requireThat((run.attempts.at(-1)?.output.length ?? 0) <= EXCERPT, "Reply on the desktop", 409);
    if (action === "answer" || action === "resume") requireThat(!usesTools(app) || data.allowTools === true, "Confirm agent tools", 409);
    control(db, key, integer(data.revision), action, str(data.answer, 4000, false), Date.now(), true);
  });
  if (action === "cancel") runner.cancel(key);
  runner.wake();
  return { id: key };
}
