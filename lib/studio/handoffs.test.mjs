import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(),"piora-handoff-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { transact,write } = await jiti.import("./database.ts");
const { upsertApp,setFlag } = await jiti.import("./catalog.ts");
const { admit,claim,finish,recentRuns,control } = await jiti.import("./runs.ts");
const { parseHandoff,runDetail } = await jiti.import("./handoffs.ts");
const { removeRun,removeApp,removalImpact } = await jiti.import("./retention.ts");
test.beforeEach(()=>{ process.env.PI_CODING_AGENT_DIR=join(root,randomUUID()); });
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));

const app = (title,project) => write(db=>upsertApp(db,{spec:{
  title,fields:[{kind:"multiline",name:"text"}],steps:[{kind:"text",title:"Process",text:"Do not index hidden template {{text}}"}],
},binding:{project}}));
const submission = (a,text,prior) => ({
  key:randomUUID(),revision:1,appId:a.id,inputs:{text},
  ...(prior ? {handoff:{runId:prior.id,revision:prior.revision,field:"text"}} : {}),
});
const start = (payload,origin) => write(db=>admit(db,payload,origin));
function end(task,output="章末有一行题记") {
  return write(db=>{
    claim(db,task.id,"worker");
    return finish(db,task.id,"worker",{output,proofs:[]});
  });
}
const detail=({id})=>transact(db=>runDetail(db,id));
const find=(options,filter="all",scope,offset=0)=>transact(db=>recentRuns(db,60,scope,offset,filter,undefined,options));
const clear=run=>write(db=>removeRun(db,run.id,run.revision));
const cancel=run=>write(db=>control(db,run.id,run.revision,"cancel"));

test("a manual handoff links verified receipts, never inherits access and tolerates a lost response",()=>{
  const original=app("Draft","/private/local-project");
  const next=app("Review");
  const p=end(start(submission(original,"original private input")));
  const request=submission(next,p.attempts[0].output,p);
  const child=start(request);
  assert.equal(child.app.binding.project,undefined);
  assert.doesNotMatch(JSON.stringify(child),/original private input|private\/local-project/);
  assert.equal(start(request).id,child.id);
  assert.throws(()=>start({...request,handoff:undefined}),{status:409});
  assert.deepEqual(detail(p).children.map(c=>c.id),[child.id]);
  assert.deepEqual(detail(child).parent,{id:p.id,field:"text",state:"completed",title:"Draft",started:p.started,verbatim:true});
  const edited=start(submission(next,"Shorter",p));
  assert.equal(detail(edited).parent.verbatim,false);
  assert.equal(find({parent:p.id}).length,2);
  assert.equal(find({parent:p.id,origin:"trigger"}).length,0);
  clear(cancel(edited));
  assert.deepEqual(detail(p).children.map(c=>c.id),[child.id]);
  clear(p);
  assert.equal(detail(child).parent,undefined);
  assert.equal(detail(child).inputs.text,"章末有一行题记");
  assert.equal(start(request).id,child.id);
  assert.equal(find({parent:p.id}).length,0);
  assert.equal(transact(db=>db.prepare("SELECT count(*) AS n FROM run_links").get().n),0);
});

test("invalid, stale, unconfirmed and non-manual handoffs roll back the entire new request",()=>{
  const a=app("Draft");
  const p=start(submission(a,"text"));
  assert.throws(()=>start(submission(a,"text",p)),/resultUnavailable/);
  const ready=end(p);
  const ok=submission(a,"text",ready);
  assert.throws(()=>start(submission(a,"text",p)),{status:409});
  assert.throws(()=>start(ok,"mobile"),/handoffFieldInvalid/);
  assert.throws(()=>start(ok,"trigger"),/handoffFieldInvalid/);
  assert.throws(()=>start({...ok,handoff:{...ok.handoff,field:"missing"}}),/handoffFieldInvalid/);
  assert.throws(()=>start(submission(a,"",ready)),/handoffFieldInvalid/);
  assert.throws(()=>parseHandoff({...ok.handoff,runId:"../secret"}));
  assert.deepEqual(parseHandoff({...ok.handoff,unknown:"secret"}),ok.handoff);
  assert.equal(find({}).length,1);
  clear(ready);
  assert.throws(()=>start(ok),{status:404});
  assert.equal(find({}).length,0);
});

test("links and follow-up pagination stay local to the chosen parent and disappear on app purge",()=>{
  const a=app("Draft"),b=app("Review");
  const p=end(start(submission(a,"text")));
  for (let i=0;i<8;i++) start(submission(b,"text "+i,p));
  start(submission(b,"independent"));
  assert.equal(detail(p).children.length,5);
  assert.equal(detail(p).moreChildren,true);
  assert.equal(find({parent:p.id},"active",b.id,5).length,3);
  write(db=>setFlag(db,{id:a.id,revision:1,flag:"archived",value:true}));
  write(db=>removeApp(db,a.id,a.spec.title,removalImpact(db,a.id).token));
  assert.equal(find({parent:p.id}).length,0);
  assert.equal(find({}).length,9);
  assert.ok(find({}).every(r=>!detail(r).parent));
});

test("literal history search covers inputs and step output without searching project paths or hidden templates",()=>{
  const a=app("写作进度","/hidden/draft"),b=app("Review");
  const p=end(start(submission(a,"100% done_test"),"mobile"));
  const child=start(submission(b,"note",p));
  assert.deepEqual(find({query:"写作进度"}).map(r=>r.id),[p.id]);
  assert.equal(find({query:"章末有一行",origin:"mobile"})[0].id,p.id);
  assert.equal(find({query:"100% DONE_test"})[0].id,p.id);
  assert.equal(find({query:"note",parent:p.id,origin:"manual"},"active")[0].id,child.id);
  for (const query of ["/hidden/draft","Do not index","%' OR 1=1","DONEA","model","manual"])
    assert.equal(find({query}).length,0);
  assert.equal(find({query:"note"},"completed").length,0);
  assert.equal(find({query:"100% DONE_test"},"all",b.id).length,0);
  clear(p);
  assert.equal(find({query:"章末"}).length,0);
});
