import { existsSync } from "node:fs";
import { hasPendingApplicationRestore } from "../app-backup-state.ts";
import { getAgentRuntimeProfile } from "../agent-runtime-profile.ts";
import { readDirectory, requireIdentity } from "../identities/store.ts";
import { loadModel, loadScenarios } from "./lazy.ts";
import { PI_DESKTOP_TOKEN_HEADER, isValidDesktopToken } from "../web-auth.ts";
import { agendaDetail, agendaPage, setAgenda } from "./agenda.ts";
import { changeBatch, startBatch } from "./batches/actions.ts";
import { previewBatch } from "./batches/preview.ts";
import { batchList, batchPage, reviewCount } from "./batches/queries.ts";
import { appList, setFlag, versions } from "./catalog.ts";
import { changeEntry, saveApp, undoChange } from "./changes.ts";
import { importEntries } from "./import-entries.ts";
import { createTable, sheetAction } from "./table-create.ts";
import { goalProgress, insightReport, saveInsight } from "./insights.ts";
import { entryActivity, entryFilters, entryPage } from "./entries.ts";
import { databasePath, read, transact, write, type StudioDb } from "./database.ts";
import { allowedProject } from "./files.ts";
import { compareReceipt } from "./review/compare.ts";
import { workRecap } from "./recap/read.ts";
import { findPreview } from "./find/lookup.ts";
import { entryDetail } from "./find/entry.ts";
import { parseHandoff, runDetail } from "./handoffs.ts";
import { sources, sourceText } from "./library.ts";
import { phoneState, studioRuntime } from "./registry.ts";
import { removalImpact, removeApp, removeRun } from "./retention.ts";
import { describeQueue, skipResult } from "./relay.ts";
import { disableRule, enableRule, listRules } from "./rules.ts";
import { admit, control, getRun, recentRuns } from "./runs.ts";
import { sourceAction } from "./sources.ts";
import { todayUsage, usageReport } from "./usage.ts";
import { localDate } from "./template.ts";
import type { RunSummary, StudioApp, StudioState, Values } from "./types.ts";
import { inspectRecent } from "./recent/read.ts";
import { id, integer, object, option, parseBinding, parseSpec, requireThat, str, StudioError } from "./validation.ts";

function desktop(request: Request) {
  return isValidDesktopToken(request.headers.get(PI_DESKTOP_TOKEN_HEADER));
}
export function requireDesktop(request: Request) {
  requireThat(desktop(request), "Open Piora desktop to use this feature", 403);
}
function guardProfile() {
  requireThat(getAgentRuntimeProfile() === "normal", "Studio is only available in the normal workspace", 403);
}
// Task previews may quote notes or model output. Show only progress and
// explicitly chosen agenda columns on Today, keeping excerpts in task history.
const homeRun = (run: RunSummary) => ({...run,preview:""});
function overview(db: StudioDb, request: Request): StudioState {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const day = db.prepare("SELECT count(*) AS count, sum(state='completed') AS completed FROM runs WHERE updated>=?").get(now.getTime());
  const attention = db.prepare("SELECT count(*) AS count FROM runs WHERE state IN ('paused','waiting','failed','interrupted')").get();
  const held = reviewCount(db);
  const identities = readDirectory().identities.filter(p => !p.archived)
    .map(({ id, name, specialty }) => ({ id, name, specialty }));
  return {
    ...(held ? {batchReview:{count:held,recent:batchList(db,0,true,4)}} : {}),
    desktop: desktop(request), phone: desktop(request) ? phoneState() : undefined,
    apps: appList(db), identities, rules: listRules(db).map(rule => describeQueue(db,rule)), sources: sources(db), runs: recentRuns(db, 20).map(homeRun),
    // A backlog of failed or newly queued jobs must not hide a live approval.
    open: [
      ...recentRuns(db,16,undefined,0,"running"),
      ...recentRuns(db,4,undefined,0,"queued"),
      ...recentRuns(db,8,undefined,0,"review"),
    ].map(homeRun),
    today: {
      date: localDate(now.getTime()),
      count: Number(day?.count || 0), completed: Number(day?.completed || 0), attention: Number(attention?.count ?? 0)+held,
      ...todayUsage(db,now.getTime()),
    },
  };
}

function filteredView(params: URLSearchParams) {
  const key = () => id(params.get("id"));
  const offset = () => integer(Number(params.get("offset") || "0"), 0);
  if (params.get("view")==="insight") {
    return transact(db => insightReport(db,{appId:key(),appRevision:Number(params.get("revision")),insight:Object.fromEntries(params)}));
  }
  if (params.get("view")==="runs") {
    return transact(db => recentRuns(db, 60, params.get("id") || undefined, offset(),
      option(params.get("filter") ?? "all", ["all","open","active","attention","review","completed","cancelled"] as const), params.get("rule") || undefined, {
        parent: params.get("parent") || undefined, query: str(params.get("q"),250,false),
        origin: params.get("origin") ? option(params.get("origin"),["manual","mobile","trigger"] as const) : undefined,
      }));
  }
  requireThat(params.get("view")==="entries", "Unknown view", 404);
  const {filter,options}=entryFilters(params);
  return transact(db => entryPage(db, key(), offset(), filter,
    params.has("snapshot") ? integer(Number(params.get("snapshot")), 0) : undefined, options));
}

export async function studioView(request: Request) {
  guardProfile();
  const params = new URL(request.url).searchParams;
  const key = () => id(params.get("id"));
  switch (params.get("view")) {
    case "recent": return transact(db => inspectRecent(db,key(),integer(Number(params.get("revision")))));
    case "goal": return transact(db => goalProgress(db,key(),integer(Number(params.get("revision")))));
    case "activity":
      return transact(db => entryActivity(db,(params.get("apps") ?? "").split(",")));
    case "launcher":
      if (!existsSync(databasePath())) return [];
      return transact(db => db.prepare("SELECT id, json_extract(data, '$.spec.title') AS title FROM apps" +
        " WHERE json_extract(data, '$.pinned')=1 AND json_extract(data, '$.archived')=0 ORDER BY updated DESC,id").all());
    case "badge":
      if (!existsSync(databasePath())) return { waiting: 0 };
      return {
        waiting: transact(db=>reviewCount(db)+Number(db.prepare("SELECT count(*) AS n FROM runs WHERE state IN ('waiting','paused','interrupted','failed')").get()?.n)),
        phone: desktop(request) ? phoneState() : undefined,
      };
    case "batch": return transact(db => batchPage(db,key()));
    case "batches": return transact(db=>batchList(db,integer(Number(params.get("offset") || "0"),0),params.get("held")==="1"));
    case "agenda": return transact(db => agendaPage(db,Date.now(),params.get("period") || undefined,integer(Number(params.get("offset") || "0"),0)));
    case "agenda.entry": return transact(db => agendaDetail(db,key(),id(params.get("app")),
      integer(Number(params.get("revision"))),integer(Number(params.get("version")))));
    case "entry": return transact(db=>entryDetail(db,key(),id(params.get("app")),params.get("run") ?? undefined));
    case "entries":
    case "runs": return filteredView(params);
    case "versions": return transact(db => versions(db, key(), params.has("before") ? integer(Number(params.get("before"))) : undefined));
    case "run": return transact(db => runDetail(db, key()));
    case "removal": return transact(db => removalImpact(db,key()));
    case "recap": return transact(db=>workRecap(db,params));
    case "copies": {
      requireDesktop(request);
      const { inventory } = await import("./transfer/inventory");
      return transact(inventory);
    }
    case "usage": {
      const range = option(params.get("days") ?? "7",["1","7","30"] as const);
      return transact(db=>usageReport(db,range==="1" ? 1 : range==="7" ? 7 : 30,params.get("id") ? key() : undefined));
    }
    case "source": return transact(db => sourceText(db, key()));
    case "scenarios": {
      requireDesktop(request);
      const { recentScenarios } = await loadScenarios();
      return recentScenarios();
    }
    case null: return transact(db => overview(db, request));
    default: throw new StudioError("Unknown view", 404);
  }
}

function checkApp(db: StudioDb, appId: unknown, request: Request) {
  const app = read<StudioApp>(db, "apps", id(appId));
  if (app.spec.steps.some(s => s.kind === "harmony")) requireDesktop(request);
  return app;
}
export async function studioAction(request: Request, raw: unknown) {
  guardProfile();
  const input = object(raw), action = str(input.action, 40);
  if (action === "find.preview") return findPreview(input,request.signal);
  if (action === "view.filter") return filteredView(new URLSearchParams(str(input.params,16384)));
  if (action === "office.export") {
    const { publish } = await import("./publishing/publish");
    const { file, mime } = await publish(input,request.signal);
    return new Response(new Uint8Array(file),{headers:{
      "Cache-Control":"private, no-store","Content-Type":mime,"Content-Length":String(file.length),
      "X-Content-Type-Options":"nosniff","Content-Disposition":"attachment",
    }});
  }
  if (action !== "phone.stop" && action !== "phone.status") {
    requireThat(!hasPendingApplicationRestore(), "Restart Piora to complete the pending restore", 409);
  }
  if (action.startsWith("copy.")) {
    requireDesktop(request);
    const { transferAction } = await import("./transfer/actions");
    return transferAction(action,input,request.signal);
  }
  if (action.startsWith("phone.")) {
    requireDesktop(request);
    return studioRuntime().managePhone(action, input);
  }
  if (action==="run.compare") return compareReceipt(input,request.signal);
  if (action.startsWith("source.")) return sourceAction(action, input, request.signal);
  switch (action) {
    case "app.save": {
      const binding = parseBinding(input.binding);
      if (binding.project) await allowedProject(binding.project);
      if (binding.identity) requireIdentity(readDirectory(), binding.identity);
      for (const role of binding.roles ?? []) if (role.identity) requireIdentity(readDirectory(),role.identity);
      const app = write(db => saveApp(db, { ...input, binding }));
      if (input.id) await studioRuntime().revokeApp(app.id);
      return app;
    }
    case "app.design": {
      const { design } = await loadModel();
      return design(parseBinding(input.binding), str(input.request, 14000),
        input.prior ? parseSpec(input.prior) : undefined, request.signal);
    }
    case "app.flag": {
      const app = write(db => setFlag(db, input));
      if (app.archived) await studioRuntime().revokeApp(app.id);
      return app;
    }
    case "app.remove": {
      const key = id(input.id);
      const result = write(db => removeApp(db,key,str(input.title,80),str(input.token,64)));
      await studioRuntime().revokeApp(key);
      return result;
    }
    case "run.remove": return write(db => removeRun(db,id(input.id),integer(input.revision)));
    case "insight.set": return write(db => saveInsight(db,input));
    case "agenda.set": return write(db => setAgenda(db,input));
    case "entry.reschedule":
    case "entry.save":
    case "entry.move":
    case "entry.delete": return write(db => changeEntry(db, action, input));
    case "entry.undo":
    case "entry.forget": return write(db => undoChange(db,input,action === "entry.forget"));
    case "entry.extract": {
      const {captureProposals}=await import("./capture-session");
      return captureProposals(input,request.signal);
    }
    case "entry.preview": return transact(db => importEntries(db,input,false));
    case "entry.import": return write(db => importEntries(db,input,true));
    case "table.sheet": return sheetAction(input);
    case "table.preview": return createTable(input,false);
    case "table.create": return createTable(input,true);
    case "batch.preview": return transact(db=>previewBatch(db,input,desktop(request)));
    case "batch.start": {
      const page=write(db=>startBatch(db,input,desktop(request)));
      studioRuntime().wake();
      return page;
    }
    case "batch.control": {
      const {page,cancel}=write(db=>changeBatch(db,input,desktop(request)));
      const runtime=studioRuntime();
      for (const key of cancel) runtime.cancel(key);
      runtime.wake();
      return page;
    }
    case "run.start": {
      const run = write(db => {
        const app = checkApp(db, input.appId, request);
        if (app.spec.steps.some(s => s.kind === "agent")) {
          requireThat(input.allowTools === true, "Confirm using project tools before starting", 409);
        }
        return admit(db, { appId: app.id, revision: integer(input.revision), inputs: object(input.inputs) as Values,
          key: id(input.key), ...(input.handoff !== undefined ? {handoff:parseHandoff(input.handoff)} : {}) });
      });
      studioRuntime().wake();
      return run;
    }
    case "run.control": {
      const operation = option(input.operation, ["pause","resume","cancel","answer","retry","extend","approve"] as const);
      const run = write(db => {
        const key = id(input.id);
        const prior = getRun(db, key);
        if (prior.app.spec.steps.some(s => s.kind === "harmony")) requireDesktop(request);
        if (operation === "approve" && prior.app.spec.steps.some(s => s.kind === "agent")) {
          requireThat(input.allowTools === true, "Confirm using project tools before starting", 409);
        }
        return control(db, key, integer(input.revision), operation, str(input.answer, operation === "approve" ? 12000 : 4000, false));
      });
      const runtime = studioRuntime();
      if (operation === "cancel") runtime.cancel(run.id);
      runtime.wake();
      return run;
    }
    case "rule.enable": {
      transact(db => checkApp(db, input.appId, request));
      if (object(input.trigger).kind === "harmony") requireDesktop(request);
      const result = await enableRule(input);
      studioRuntime();
      return result;
    }
    case "rule.skip": {
      write(db => skipResult(db,id(input.id),integer(input.revision),id(input.runId)));
      studioRuntime().wake();
      return { ok:true };
    }
    case "rule.disable":
    case "rule.remove": {
      write(db => disableRule(db, id(input.id), integer(input.revision), action === "rule.remove"));
      return { ok: true };
    }
    default: throw new StudioError("Unknown operation", 404);
  }
}
