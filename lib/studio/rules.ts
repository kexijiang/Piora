import { holdBatches } from "./batches/gate.ts";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { nextAutomationOccurrence, validateTimezone } from "../automation-schedule.ts";
import { all, read, transact, write, type StudioDb } from "./database.ts";
import { allowedProject, observePath, pathParts, readChild } from "./files.ts";
import { putSource, requireSources } from "./library.ts";
import { firstResult, prepareRelay, validateRelay } from "./relay.ts";
import { admit } from "./runs.ts";
import { errorText } from "./runner.ts";
import { loadDocuments, loadScenarios } from "./lazy.ts";
import type { Rule, Source, StudioApp, Trigger } from "./types.ts";
import { id, integer, object, option, parseInputs, requireThat, stamp, str } from "./validation.ts";

export function parseTrigger(value: unknown): Trigger {
  const t = object(value);
  const kind = option(t.kind, ["time","file","entries","completed","source","git","harmony"] as const);
  switch (kind) {
    case "time": {
      const time = str(t.time, 5);
      requireThat(/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), "Invalid time");
      return { kind, time, timezone: validateTimezone(str(t.timezone, 100)),
        frequency: option(t.frequency, ["hourly", "daily", "weekdays", "weekly"] as const) };
    }
    case "source": return { kind, sourceId: id(t.sourceId) };
    case "file": {
      const path = str(t.path, 1024);
      pathParts(path);
      return { kind, path };
    }
    case "entries": return { kind, appId: id(t.appId) };
    case "completed": return {
      kind, appId:id(t.appId), sourceRevision:integer(t.sourceRevision), field:str(t.field,40),
      mode:option(t.mode,["review","local"] as const),
    };
    default: return { kind };
  }
}
export function nextTick(t: Trigger, now: number) {
  if (t.kind !== "time") return undefined;
  const [hour, minute] = t.time.split(":").map(Number);
  const rule = t.frequency === "daily" ? "DAILY" : t.frequency === "hourly" ? "HOURLY" :
    t.frequency === "weekly" ? "WEEKLY;BYDAY=MO" : "WEEKLY;BYDAY=MO,TU,WE,TH,FR";
  const schedule = "RRULE:FREQ=" + rule + (t.frequency === "hourly" ? "" : ";BYHOUR=" + hour) + ";BYMINUTE=" + minute + ";BYSECOND=0";
  const next = nextAutomationOccurrence(schedule, now, Math.floor(now / 60000) * 60000, t.timezone);
  requireThat(next && next > now, "No next occurrence");
  return next;
}
export function listRules(db: StudioDb, activeOnly = false) {
  return all<Rule>(db, "SELECT data FROM rules " + (activeOnly ? "WHERE active=1" : "") + " ORDER BY rowid DESC");
}
function save(db: StudioDb, item: Rule) {
  db.prepare("INSERT INTO rules VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=excluded.active,data=excluded.data")
    .run(item.id, item.appId, Number(item.enabled), JSON.stringify(item));
  return item;
}
export function disableRule(db: StudioDb, key: string, revision: number, remove = false) {
  const rule = read<Rule>(db, "rules", id(key));
  stamp(revision, rule.revision);
  if (remove) db.prepare("DELETE FROM rules WHERE id=?").run(key);
  else return save(db, { ...rule, revision: rule.revision + 1, enabled: false, next: undefined, issue: undefined });
}

interface Observation { stamp: string; event: string }
export type Observe = (t: Trigger, app: StudioApp) => Promise<Observation>;
export const observe: Observe = async (trigger, app) => {
  switch (trigger.kind) {
    case "file":
      return { stamp: await observePath(app.binding.project, trigger.path), event: trigger.path };
    case "git": {
      const cwd = await allowedProject(app.binding.project);
      const { stdout } = await promisify(execFile)("git", ["rev-parse", "--verify", "HEAD"], {
        cwd, windowsHide: true, maxBuffer: 1024, encoding: "utf8", timeout: 5000,
      });
      const hash = stdout.trim();
      requireThat(/^[0-9a-f]{40,64}$/i.test(hash), "No current project commit");
      return { stamp: hash, event: hash };
    }
    case "source": {
      let source = transact(db => read<Source>(db, "sources", trigger.sourceId));
      if (source.kind === "file" && source.path && source.project) {
        const file = await readChild(await allowedProject(source.project), source.path);
        if (file.digest !== source.fileDigest) {
          const { extractDocument } = await loadDocuments();
          const body = await extractDocument(file.name, file.body);
          source = write(db => putSource(db, { ...source, body, fileDigest: file.digest }));
        }
      }
      return { stamp: String(source.revision), event: source.title };
    }
    case "entries": {
      requireThat(trigger.appId !== app.id, "Choose another app to avoid a loop");
      return transact(db => {
        const source = read<StudioApp>(db, "apps", trigger.appId);
        requireThat(!source.archived, "Source application has been archived");
        const row = db.prepare("SELECT revision FROM entry_sets WHERE app=?").get(trigger.appId);
        return { stamp: String(row?.revision ?? 0), event: source.spec.title };
      });
    }
    case "harmony": {
      const { recentScenarios } = await loadScenarios();
      const entry = (await recentScenarios()).find(item => item.status !== "running");
      return { stamp: entry?.id ?? "-", event: entry?.id ?? "" };
    }
    default: return { stamp: "", event: "" };
  }
};

// Record changes and results flow from the watched app to the app being run. Recheck while
// holding the write transaction so two simultaneous grants cannot form a cycle.
function checkChain(draft: Rule, active: Rule[]) {
  if (draft.trigger.kind !== "entries" && draft.trigger.kind !== "completed") return;
  const reachable = new Set([draft.appId]);
  for (const app of reachable) {
    requireThat(app !== draft.trigger.appId, "This trigger would form a loop", 409);
    for (const existing of active) {
      if ((existing.trigger.kind === "entries" || existing.trigger.kind === "completed") && existing.trigger.appId === app) reachable.add(existing.appId);
    }
  }
}

export async function enableRule(raw: unknown, now = Date.now(), inspect: Observe = observe) {
  const data = object(raw);
  const target = transact(db => read<StudioApp>(db, "apps", id(data.appId)));
  stamp(data.appRevision, target.revision);
  requireThat(!target.archived, "This application is archived", 409);
  requireThat(data.authorize === true, "Review the steps before enabling background execution");
  const trigger = parseTrigger(data.trigger);
  requireThat(trigger.kind !== "source" || target.binding.sources.includes(trigger.sourceId), "Select a source bound to this app");
  const fields = trigger.kind === "completed" ? target.spec.fields.filter(f => f.name !== trigger.field) : target.spec.fields;
  const draft: Rule = {
    id: data.id ? id(data.id) : randomUUID(), appId: target.id, appRevision: target.revision,
    revision: 1, name: str(data.name, 100), enabled: true,
    inputs: parseInputs(fields, data.inputs), trigger, created: now,
    dayLimit: integer(data.dayLimit ?? 10, 1, 48), next: nextTick(trigger, now),
    observed: trigger.kind !== "time" && trigger.kind !== "completed" ? (await inspect(trigger, target)).stamp : undefined,
  };
  return write(db => {
    const latest = read<StudioApp>(db, "apps", target.id);
    stamp(latest.revision, target.revision);
    requireThat(!latest.archived, "This application is archived", 409);
    if (data.id) {
      const old = read<Rule>(db, "rules", draft.id);
      stamp(data.revision, old.revision);
      requireThat(old.appId === draft.appId, "Invalid application");
      draft.revision = old.revision + 1;
      draft.created = old.created;
      draft.last = old.last;
      // A new grant never consumes content that was queued under old terms.
      db.prepare("DELETE FROM relay_queue WHERE rule=?").run(draft.id);
    }
    if (latest.spec.steps.some(s => s.kind === "search") || trigger.kind === "source") requireSources(db, latest.binding.sources);
    const active = listRules(db, true).filter(r => r.id !== draft.id);
    requireThat(active.length < 50, "Up to 50 active rules");
    checkChain(draft, active);
    if (trigger.kind === "completed") validateRelay(db,latest,trigger);
    if (trigger.kind === "completed" || trigger.kind === "entries") holdBatches(db,trigger.appId);
    return save(db, draft);
  });
}

/** Claim the observed change, reserve the run and store the next occurrence in a single transaction. */
function commitObservation(db: StudioDb, snapshot: Rule, change: Observation, now: number) {
  const found = db.prepare("SELECT data FROM rules WHERE id=? AND active=1").get(snapshot.id);
  if (!found) return;
  const rule = JSON.parse(String(found.data)) as Rule;
  if (rule.revision !== snapshot.revision) return;
  const app = read<StudioApp>(db, "apps", rule.appId);
  if (app.revision !== rule.appRevision || app.archived) {
    return save(db, { ...rule, enabled: false, issue: "appChanged", revision: rule.revision + 1 });
  }
  const head = rule.trigger.kind === "completed" ? firstResult(db,rule.id) : undefined;
  const due = rule.trigger.kind === "completed" ? !!head && !head.problem :
    rule.trigger.kind === "time" ? !!rule.next && now >= rule.next : change.stamp !== rule.observed;
  if (!due) {
    if (rule.issue) save(db, { ...rule, issue: undefined, revision: rule.revision + 1 });
    return;
  }
  if (db.prepare("SELECT 1 FROM runs WHERE rule=? AND state NOT IN ('cancelled','completed') LIMIT 1").get(rule.id)) {
    const issue = head ? "relayWaiting" : "unfinished";
    if (rule.issue !== issue) save(db, { ...rule, issue, revision: rule.revision + 1 });
    return;
  }
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  // Use creation time, not the last response, to count runs.
  const count = db.prepare("SELECT (SELECT count(*) FROM runs WHERE rule=? AND updated>=? AND json_extract(brief,'$.started')>=?)" +
    " + (SELECT count(*) FROM removed_requests WHERE rule=? AND started>=?) AS n")
    .get(rule.id, dayStart.getTime(), dayStart.getTime(), rule.id, dayStart.getTime());
  if (Number(count?.n ?? 0) >= rule.dayLimit) {
    if (rule.issue !== "dailyLimit") save(db, { ...rule, issue: "dailyLimit", revision: rule.revision + 1 });
    return;
  }
  if (rule.trigger.kind === "completed") {
    if (!head) return;
    const relay = prepareRelay(db,app,rule,rule.trigger,head.runId);
    if (relay) {
      admit(db, { appId:app.id,revision:app.revision,key:rule.id+":"+rule.revision,
        inputs:relay.inputs, handoff:relay.handoff }, "trigger",relay.event,now);
      db.prepare("DELETE FROM relay_queue WHERE rule=? AND run=?").run(rule.id,head.runId);
    }
    return save(db,{...rule,revision:rule.revision+1,issue:undefined,...(relay ? {last:now} : {})});
  }
  if (rule.trigger.kind !== "time" && rule.last && now < rule.last + 60_000) return;
  const event = rule.trigger.kind === "time" ? new Date(rule.next!).toISOString() : change.event;
  admit(db, { appId: app.id, revision: app.revision, inputs: rule.inputs, key: rule.id + ":" + rule.revision },
    "trigger", { id: rule.id, text: event }, now);
  return save(db, { ...rule, revision: rule.revision + 1, last: now, next: nextTick(rule.trigger, now),
    observed: change.stamp, issue: undefined });
}
export async function tickRules(now = Date.now(), inspect: Observe = observe, pendingOnly = false) {
  const rows = transact(db => pendingOnly ? all<Rule>(db,"SELECT data FROM rules WHERE active=1 " +
    "AND json_extract(data,'$.trigger.kind')='completed' AND EXISTS(SELECT 1 FROM relay_queue WHERE rule=rules.id)") :
    listRules(db,true));
  for (const snapshot of rows) {
    if (snapshot.trigger.kind === "time" && snapshot.next && now < snapshot.next) continue;
    try {
      if (snapshot.trigger.kind === "completed") {
        // Queue inspection and claiming are synchronous. Do not observe external
        // files or depend on wall-clock ordering for sequential completions.
        write(db => commitObservation(db,snapshot,{stamp:"",event:""},now));
        continue;
      }
      const app = transact(db => read<StudioApp>(db, "apps", snapshot.appId));
      const change = await inspect(snapshot.trigger, app);
      write(db => commitObservation(db, snapshot, change, now));
    } catch (error) {
      write(db => {
        const current = listRules(db, true).find(item => item.id === snapshot.id && item.revision === snapshot.revision);
        const issue = errorText(error).slice(0, 300);
        if (current && current.issue !== issue) save(db, { ...current, revision: current.revision + 1, issue });
      });
    }
  }
}
