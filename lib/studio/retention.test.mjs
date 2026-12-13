import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-retention-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { write, transact } = await jiti.import("./database.ts");
const { saveApp, changeEntry } = await jiti.import("./changes.ts");
const { setFlag } = await jiti.import("./catalog.ts");
const { entryPage } = await jiti.import("./entries.ts");
const { putSource, sourceText } = await jiti.import("./library.ts");
const { claim, admit, finish, control, recentRuns } = await jiti.import("./runs.ts");
const { recordUsage, usageReport } = await jiti.import("./usage.ts");
const { enableRule, listRules, tickRules } = await jiti.import("./rules.ts");
const { removeApp, removalImpact, removeRun } = await jiti.import("./retention.ts");
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(root,randomUUID());});
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));

const draft = (title="Track", binding) => ({
  requestKey:randomUUID(),binding,
  spec:{title,fields:[{name:"note",kind:"text"}],steps:[{kind:"record",title:"Save",text:"{{note}}"}]},
});
const make = (input=draft()) => write(db=>saveApp(db,input));
const inputs = {note:"Private content"};
const request = app => ({key:randomUUID(),inputs,appId:app.id,revision:app.revision});
const schedule = (app,trigger) => enableRule({name:"Schedule",appId:app.id,appRevision:1,inputs:{},authorize:true,trigger});
const archive = (app,value=true) => write(db=>setFlag(db,{id:app.id,revision:1,flag:"archived",value}));
const impact = app => transact(db=>removalImpact(db,app.id));
const purge = (app,token) => write(db=>removeApp(db,app.id,app.spec.title,token));
const page = app => transact(db=>entryPage(db,app.id,0));
const usage = () => transact(db=>usageReport(db,7));
const clear = run => write(db=>removeRun(db,run.id,run.revision));
function runRecord(payload) {
  const queued = write(db=>admit(db,payload));
  const run = write(db=>claim(db,queued.id,"worker"));
  write(db=>recordUsage(db,{kind:"agent",run},{model:"x",tokens:90}));
  return write(db=>finish(db,run.id,"worker",{output:"recorded",proofs:[]}));
}

test("deleting a finished receipt retains the row, usage and idempotency without triggering a table change",()=>{
  const app=make(),payload=request(app);
  const end=runRecord(payload);
  const first=page(app);
  assert.equal(first.rows[0].runId,end.id);
  assert.throws(()=>clear({...end,revision:1}),{status:409});
  clear(end);
  assert.equal(transact(db=>recentRuns(db)).length,0);
  const after=page(app);
  assert.equal(after.snapshot,first.snapshot);
  assert.deepEqual(after.rows[0].values,inputs);
  assert.ok(!after.rows[0].runId);
  assert.equal(usage().totals.tokens,90);
  assert.equal(usage().latest[0].appId,app.id);
  assert.equal(usage().latest[0].runId,undefined);
  assert.throws(()=>write(db=>admit(db,payload)),/requestRemoved/);
  const removed=transact(db=>db.prepare("SELECT * FROM removed_requests").get());
  assert.deepEqual(Object.keys(removed),["token","rule","started"]);
  assert.equal(removed.rule,null);
  assert.doesNotMatch(JSON.stringify(removed),new RegExp(payload.key+"|Private content"));
});

test("late usage after cancellation does not restore removed task and app links",()=>{
  const app=make();
  const queued=write(db=>admit(db,request(app)));
  const run=write(db=>claim(db,queued.id,"worker"));
  clear(write(db=>control(db,run.id,run.revision,"cancel")));
  const receipt=ordinal=>write(db=>recordUsage(db,{kind:"agent",run,ordinal},{model:"test",tokens:31}));
  assert.equal(receipt(0),1);
  const item=usage().latest[0];
  assert.equal(item.appId,app.id);
  assert.equal(item.runId,undefined);
  assert.equal(item.index,undefined);
  archive(app);
  purge(app,impact(app).token);
  assert.equal(receipt(1),1);
  assert.equal(receipt(0),0);
  const report=usage();
  assert.equal(report.totals.tokens,62);
  assert.ok(report.latest.every(e=>!e.runId && !e.appId && e.index===undefined));
});

test("archived content removal requires the preview, name, stable archive and no pending runs",()=>{
  const app=make();
  assert.throws(()=>impact(app),/archiveBeforeDeleting/);
  const waiting=write(db=>admit(db,request(app)));
  assert.throws(()=>clear(waiting),/finishBeforeDeleting/);
  archive(app);
  const old=impact(app);
  assert.equal(old.unfinished,1);
  assert.throws(()=>purge(app,old.token),/finishBeforeDeleting/);
  write(db=>control(db,waiting.id,waiting.revision,"cancel"));
  assert.throws(()=>purge(app,old.token),/removalChanged/);
  const newer=impact(app);
  archive(app,false);archive(app);
  assert.throws(()=>purge(app,newer.token),/removalChanged/);
  const token=impact(app).token;
  assert.throws(()=>write(db=>removeApp(db,app.id,"wrong",token)),/nameMismatch/);
  assert.equal(impact(app).tasks,1);
  assert.ok(purge(app,token).ok);
});

test("purging one app leaves separate sources and other apps untouched, disables observers and prevents duplicate submissions",async()=>{
  const source=write(db=>putSource(db,{title:"Private note",kind:"note",body:"Preserve me"}));
  const input=draft("Archived",{sources:[source.id]}),app=make(input),other=make(draft("Other"));
  const otherRun=runRecord(request(other));
  const oldRequest=request(app);
  runRecord(oldRequest);
  const row={requestKey:randomUUID(),appId:app.id,appRevision:1,values:inputs};
  write(db=>changeEntry(db,"entry.save",row));
  await schedule(other,{kind:"entries",appId:app.id});
  await schedule(app,{kind:"time",timezone:"UTC",time:"12:23",frequency:"daily"});
  archive(app);
  const {token,...counts}=impact(app);
  assert.deepEqual(counts,{versions:1,entries:2,tasks:1,rules:1,watchers:1,unfinished:0});
  purge(app,token);
  for (const table of ["versions","entries","entry_sets","entry_undo","runs","rules","submissions"]) {
    assert.equal(transact(db=>db.prepare("SELECT count(*) AS n FROM "+table+" WHERE app=?").get(app.id)).n,0,table);
  }
  assert.equal(transact(db=>sourceText(db,source.id)).body,"Preserve me");
  assert.equal(page(other).rows[0].runId,otherRun.id);
  assert.equal(usage().totals.tokens,180);
  assert.equal(usage().latest.filter(row=>row.appId).length,1);
  assert.equal(usage().latest.filter(row=>row.runId).length,1);
  const [watcher]=transact(db=>listRules(db));
  assert.equal(watcher.enabled,false);
  assert.equal(watcher.issue,"watchedAppRemoved");
  assert.throws(()=>make(input),/requestRemoved/);
  assert.throws(()=>write(db=>admit(db,oldRequest)),/requestRemoved/);
  assert.throws(()=>write(db=>changeEntry(db,"entry.save",row)),/requestRemoved/);
});

test("clearing triggered history cannot reset a rule's daily allowance",async()=>{
  const app=make(),time=new Date(2026,8,9,9,0,0).getTime();
  let stamp="0";
  const observe=async()=>({event:"changed",stamp});
  await enableRule({name:"Watch",appId:app.id,appRevision:1,inputs:{},authorize:true,dayLimit:1,trigger:{kind:"git"}},time,observe);
  stamp="1";await tickRules(time+1000,observe);
  const [run]=transact(db=>recentRuns(db));
  clear(write(db=>control(db,run.id,run.revision,"cancel","",time+2000)));
  stamp="2";await tickRules(time+90000,observe);
  assert.equal(transact(db=>recentRuns(db)).length,0);
  assert.equal(transact(db=>listRules(db))[0].issue,"dailyLimit");
  await tickRules(time+86401000,observe);
  assert.equal(transact(db=>recentRuns(db)).length,1);
});
