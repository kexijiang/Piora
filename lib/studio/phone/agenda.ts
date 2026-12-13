import { createHmac, timingSafeEqual } from "node:crypto";
import { agendaDetail, agendaPage } from "../agenda.ts";
import { shiftDay } from "../calendar.ts";
import { changeEntry, undoChange, undoInfo } from "../changes.ts";
import type { StudioDb } from "../database.ts";
import { localDate } from "../template.ts";
import type { StudioApp } from "../types.ts";
import { id, integer, object, option, requireThat, stamp } from "../validation.ts";
import type { PhoneOptions, SharedApp } from "./types.ts";

type Request = Record<string,unknown>;
const changed = "Changed elsewhere. Refresh and try again.";

/** An agenda connection must never double as a run/agent connection. The
 * desktop's date, title and status projection is part of the specific grant.
 * Check these constraints again in the write transaction. */
export function checkAgendaAccess(db:StudioDb,grant:PhoneOptions,app:StudioApp,ref:SharedApp) {
  requireThat(!grant.control && !grant.launch && !grant.tools && app.agenda && app.agendaRevision &&
    ref.agendaRevision===app.agendaRevision,"Agenda sharing changed",403);
  if (grant.agenda==="view") return;
  const {status,done,title}=app.agenda;
  requireThat(grant.agenda==="complete" && grant.agendaSecret && title && status && done && title!==status,
    "Choose a title, progress column and completed value",403);
  // A simple check-off cannot double as permission to start an automation.
  const linked=db.prepare("SELECT 1 FROM rules WHERE active=1 AND json_extract(data,'$.trigger.kind')='entries' " +
    "AND json_extract(data,'$.trigger.appId')=? LIMIT 1").get(app.id);
  requireThat(!linked,"Entry rule active. Share in view-only mode.",403);
}

// A phone can only mark the particular revision it was shown during this
// pairing and computer date. The user cannot submit arbitrary fields, target
// values or stale undo identifiers. No tokens are persisted to the database.
function signature(grant:PhoneOptions,parts:(string|number)[]) {
  requireThat(grant.agenda==="complete" && grant.agendaSecret,"Read only",403);
  return createHmac("sha256",grant.agendaSecret).update(JSON.stringify(parts)).digest("base64url");
}

function verify(actual:unknown,expected:string) {
  requireThat(typeof actual==="string" && /^[a-zA-Z0-9_-]{43}$/.test(actual) &&
    actual.length===expected.length && timingSafeEqual(Buffer.from(actual),Buffer.from(expected)),changed,409);
}

function list(db:StudioDb,grant:PhoneOptions,apps:StudioApp[],raw:unknown,now:number) {
  const pages=object(raw ?? {});
  const period=pages.period===undefined ? undefined : option(pages.period,["late","today","week"] as const);
  const {today,counts,active,offset,limit,rows}=agendaPage(db,now,period,integer(pages.offset ?? 0,0),apps.map(app=>app.id));
  return {
    agenda:grant.agenda,today,counts,active,offset,limit,
    rows:rows.map(row=>{
      const app=apps.find(a=>a.id===row.appId)!;
      const sign=grant.agenda==="complete" && row.title && !row.clipped;
      // Never spread an Entry, agenda configuration or task onto this response.
      return {
        app:app.spec.title, title:row.title, day:row.day, status:row.status, clipped:row.clipped,
        ...(sign && {appId:app.id,id:row.id,revision:row.entryRevision,done:app.agenda!.done,
          permit:signature(grant,["mark",today,app.id,row.id,row.entryRevision])}),
      };
    }),
  };
}

export function agendaCommand(db:StudioDb,grant:PhoneOptions,apps:StudioApp[],data:Request,now=Date.now()) {
  if (data.action==="overview") return list(db,grant,apps,data.pages,now);
  requireThat(grant.agenda==="complete" && (data.action==="complete" || data.action==="undo"),"Access denied",403);
  const app=apps.find(item=>item.id===data.appId);
  requireThat(app && app.agenda && app.agendaRevision && app.agenda.status && app.agenda.done,"Access denied",403);
  if (data.action==="undo") {
    const info=undoInfo(db,app.id);
    requireThat(info?.type==="phone",changed,409);
    verify(data.permit,signature(grant,["undo",app.id,info.key]));
    undoChange(db,{appId:app.id,appRevision:app.revision,key:info.key});
    return {ok:true};
  }
  const today=localDate(now);
  const key=id(data.id);
  const revision=integer(data.revision);
  verify(data.permit,signature(grant,["mark",today,app.id,key,revision]));
  const entry=agendaDetail(db,key,app.id,app.agendaRevision,app.revision);
  stamp(revision,entry.revision);
  const name=app.agenda.title && entry.values[app.agenda.title]?.replace(/\s+/g," ").trim();
  requireThat(name && name.length<=140 && entry.values[app.agenda.date]<=shiftDay(today,7),changed,409);
  changeEntry(db,"entry.move",{id:key,revision,appId:app.id,appRevision:app.revision,
    field:app.agenda.status,value:app.agenda.done},"phone");
  const info=undoInfo(db,app.id);
  requireThat(info?.type==="phone",changed,409);
  return {ok:true,undo:signature(grant,["undo",app.id,info.key])};
}
