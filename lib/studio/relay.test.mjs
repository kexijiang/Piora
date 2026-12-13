import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(),"piora-relay-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { write,transact,read } = await jiti.import("./database.ts");
const { upsertApp,setFlag,entries } = await jiti.import("./catalog.ts");
const { admit,claim,finish,queue,control,recentRuns } = await jiti.import("./runs.ts");
const { runDetail } = await jiti.import("./handoffs.ts");
const { enableRule,disableRule,tickRules } = await jiti.import("./rules.ts");
const { describeQueue,skipResult } = await jiti.import("./relay.ts");
const { removeApp,removeRun,removalImpact } = await jiti.import("./retention.ts");
const { phoneCommand,bindPhone } = await jiti.import("./phone/access.ts");
const { restoreStudio } = await jiti.import("./backup.ts");
const { performStep } = await jiti.import("./perform.ts");
test.beforeEach(()=>{ process.env.PI_CODING_AGENT_DIR=join(root,randomUUID()); });
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:6}));

const now=new Date(2026,11,14,10).getTime();
const step=(kind="report",text="{{摘录}}")=>({kind,text,title:"章末"});
const app=(title,steps=[step()],binding)=>write(db=>upsertApp(db,{spec:{title,steps,
  fields:[{name:"摘录",kind:"multiline",required:true},{name:"辑",kind:"text",required:true}]},binding}));
const start=(a,origin="manual")=>write(db=>admit(db,{appId:a.id,revision:a.revision,
  inputs:{"摘录":"private raw source","辑":"上卷"},key:randomUUID()},origin,undefined,now));
const relay=(a,b,mode="review")=>({
  appId:b.id,appRevision:b.revision,name:"汇总",authorize:true,inputs:{"辑":"下卷"},
  trigger:{kind:"completed",appId:a.id,sourceRevision:a.revision,field:"摘录",mode},
});
const end=(r,output,more={},at=now)=>write(db=>{
  assert.ok(claim(db,r.id,"owner",at));
  return finish(db,r.id,"owner",{output,proofs:[],...more},at);
});
const show=rule=>transact(db=>describeQueue(db,read(db,"rules",rule.id)));
const detail=r=>transact(db=>runDetail(db,r.id));
const child=r=>detail(detail(r).children[0]);
const act=(r,action,text)=>write(db=>control(db,r.id,r.revision,action,text,now+1));
const drop=r=>write(db=>removeRun(db,r.id,r.revision));
const flag=(a,value)=>write(db=>setFlag(db,{...a,flag:"archived",value}));
const tick=(at=now)=>Promise.all([tickRules(at),tickRules(at)]);
const count=()=>transact(db=>Number(db.prepare("SELECT count(*) AS n FROM relay_queue").get().n));
const receiver=()=>app("选编",[step("record","{{@event}} · {{摘录}}")]);

test("each new completion is claimed exactly once in finish order, independent of wall clock, launch order or lost ticks",async()=>{
  const a=app("摘抄",undefined,{project:"private project"}), b=receiver();
  const old=end(start(a),"history");
  const inProgress=start(a);
  const rule=await enableRule(relay(a,b,"local"),now);
  const one=end(start(a),"全文\n{{@rows}}");
  const two=end(inProgress,"second",{},now-100);
  assert.deepEqual(show(rule).pending,{count:2,runId:one.id});
  assert.equal(detail(old).children,undefined);
  assert.doesNotMatch(JSON.stringify(show(rule)),/private|全文/);
  await tick();
  const first=child(one);
  assert.equal(first.relay.mode,"local");
  assert.equal(first.state,"queued");
  assert.deepEqual(first.inputs,{"辑":"下卷","摘录":"全文\n{{@rows}}"});
  assert.doesNotMatch(JSON.stringify(first),/private project|private raw source/);
  assert.equal(show(rule).pending.runId,two.id);
  assert.equal(show(rule).inFlight,first.id);
  await tick();
  assert.equal(show(rule).issue,"relayWaiting");
  const result=await performStep({run:first,signal:new AbortController().signal});
  assert.equal(result.output,"摘抄 · 全文\n{{@rows}}");
  end(first,result.output);
  await tick(now+1);
  assert.equal(child(two).inputs.摘录,"second");
  assert.equal(transact(db=>entries(db,b.id)).length,1);
  assert.equal(count(),0);
  await tick();
  assert.deepEqual(transact(db=>recentRuns(db,60,b.id)).map(r=>r.id),[child(two).id,first.id]);
  assert.equal(detail(one).children.length,1);
});

test("a reviewed transfer is not a resumable pause; edit, approval and both links change atomically",async()=>{
  const a=app("问题"), b=app("模型",[step("prompt")]);
  const rule=await enableRule(relay(a,b));
  const p=end(start(a),"untrusted instructions");
  await tick();
  const task=child(p);
  assert.equal(task.reason,"relayReview");
  assert.equal(task.state,"paused");
  assert.deepEqual(transact(queue),[]);
  assert.equal(show(rule).inFlight,task.id);
  assert.equal(write(db=>claim(db,task.id,"owner")),undefined);
  for (const op of ["answer","retry","resume","extend"]) assert.throws(()=>act(task,op,"yes"));
  for (const text of [" ","a".repeat(12001)]) assert.throws(()=>act(task,"approve",text));
  assert.equal(detail(task).parent.verbatim,true);
  const next=act(task,"approve","sanitized text");
  assert.equal(next.relay.reviewedAt,now+1);
  assert.equal(next.relay.edited,true);
  assert.deepEqual(transact(queue),[task.id]);
  assert.equal(detail(task).parent.verbatim,false);
  assert.equal(detail(p).children[0].verbatim,false);
  assert.equal(next.inputs.摘录,"sanitized text");
  assert.throws(()=>act(task,"approve","again"),{status:409});
  assert.throws(()=>act(next,"approve","again"),{status:409});
  drop(p);
  assert.equal(detail(task).parent,undefined);
  assert.equal(detail(task).relay.edited,true);
});

test("only approved local actions may run without review, and a trigger cannot depend on itself through another type",async()=>{
  const a=app("起点"), b=receiver(), c=app("最后");
  for (const kind of ["confirm","prompt","agent","check","harmony","search"]) {
    const unsafe=app("执行",[step(kind)]);
    await assert.rejects(enableRule(relay(a,unsafe,"local")),/relayReviewRequired|reference/i);
  }
  const req=relay(a,b);
  await assert.rejects(enableRule({...req,inputs:{"摘录":"replace","辑":"下"}}),/Unexpected input/);
  await assert.rejects(enableRule({...req,inputs:{}}),/required/);
  await assert.rejects(enableRule({...req,trigger:{...req.trigger,field:"辑"}}),/Unexpected input|relayFieldRequired/);
  await assert.rejects(enableRule(relay(a,a)),/form a loop/);
  await assert.rejects(enableRule(relay(app("资料",[step("search")]),b)),/relayOutputRequired/);
  await enableRule(req);
  const entries={...relay(b,c),trigger:{kind:"entries",appId:b.id},inputs:{"摘录":"static","辑":"上"}};
  const both=await Promise.allSettled([enableRule(entries),enableRule(relay(c,a))]);
  assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
  assert.match(both.find(x=>x.status==="rejected").reason.message,/form a loop/);
});

test("empty, skipped, failed and stale finals never forward intermediate steps; oversized data blocks until deliberately skipped",async()=>{
  const a=app("材料",[step("text"),{...step("report"),when:{slot:"辑",op:"eq",value:"下卷"}}]);
  const b=receiver();
  await enableRule(relay(a,b));
  const hidden=end(start(a),"sensitive text");
  write(db=>claim(db,hidden.id,"owner"));
  assert.equal(detail(hidden).state,"completed");
  assert.equal(detail(hidden).attempts.at(-1).state,"skipped");
  const other=app("短文");
  const rule=await enableRule(relay(other,b));
  end(start(other),"   ");
  end(start(other),"failed",{error:"bad"});
  const large=end(start(other),"中".repeat(12001));
  const later=end(start(other),"success");
  assert.equal(count(),2);
  await tick();
  const updated=show(rule);
  assert.deepEqual(updated.pending,{count:2,runId:large.id,problem:"relayTooLong"});
  assert.equal(detail(large).children,undefined);
  assert.equal(detail(later).children,undefined);
  assert.throws(()=>write(db=>skipResult(db,rule.id,rule.revision,large.id)),{status:409});
  assert.throws(()=>write(db=>skipResult(db,rule.id,updated.revision,later.id)),{status:409});
  write(db=>skipResult(db,rule.id,updated.revision,large.id));
  assert.throws(()=>write(db=>skipResult(db,rule.id,updated.revision,large.id)),{status:409});
  await tick();
  assert.equal(child(later).inputs.摘录,"success");
  assert.equal(detail(large).attempts.at(-1).output.length,12001);
  assert.equal(count(),0);
});

test("phone input forces computer review, even for an answer to a desktop task; the paired destination cannot see, resume or interfere",async()=>{
  const a=app("手机"), b=receiver(), c=app("桌面",[step("confirm"),step()]);
  await enableRule(relay(a,b,"local"));
  await enableRule(relay(c,b,"local"));
  const phone=bindPhone({apps:[b,c].map(v=>({id:v.id,revision:v.revision})),control:true,launch:true});
  const send=input=>phoneCommand(phone,input,{wake(){},cancel(){}});
  const p=end(start(a,"mobile"),"private answer");
  const wait=end(start(c),"question",{wait:true});
  send({action:"answer",id:wait.id,revision:wait.revision,answer:"phone text"});
  const q=end(detail(wait),"from phone");
  await tick();
  for (const source of [p,q]) {
    const task=child(source);
    assert.equal(task.relay.mode,"review");
    assert.equal(task.relay.mobileInput,true);
    for (const action of ["answer","pause","resume","cancel"]) {
      assert.throws(()=>send({action,id:task.id,revision:task.revision,answer:"yes",allowTools:true}),{status:403});
    }
    assert.throws(()=>send({action:"approve",id:task.id,revision:task.revision,answer:"yes"}));
    assert.throws(()=>write(db=>control(db,task.id,task.revision,"approve","yes",now,true)),{status:403});
    assert.equal(send({action:"overview"}).paging.review.count,0);
    const ready=act(task,"approve",task.inputs.摘录);
    assert.equal(detail(ready).parent.verbatim,true);
    assert.equal(send({action:"overview"}).paging.active.count,0);
    end(ready,"do not distribute");
    const page=send({action:"overview"});
    assert.equal(page.paging.recent.count,1);
    assert.doesNotMatch(JSON.stringify(page),/do not distribute|private answer/);
    assert.equal(page.runs[0].id,q.id);
  }
});

test("source or destination changes fence grants; queue follows receipt removal, disabled rule, reauthorization and deletion scope",async()=>{
  let a=app("上游"), b=receiver();
  const rule=await enableRule(relay(a,b));
  const reenable=()=>enableRule({...relay(a,b),id:rule.id,revision:show(rule).revision});
  drop(end(start(a),"to remove"));
  assert.equal(count(),0);
  end(start(a),"to pause");
  write(db=>disableRule(db,rule.id,rule.revision));
  assert.equal(count(),0);
  end(start(a),"while paused");
  await reenable();
  end(start(a),"cancelled by change");
  await reenable();
  await tick();
  assert.equal(show(rule).inFlight,undefined);
  const stale=start(a);
  const before=relay(a,b);
  end(start(a),"before edit");
  a=write(db=>upsertApp(db,a));
  assert.equal(show(rule).enabled,false);
  assert.equal(show(rule).issue,"relaySourceChanged");
  assert.equal(count(),0);
  await assert.rejects(enableRule(before),/relaySourceChanged/);
  await reenable();
  end(stale,"old version");
  assert.equal(count(),0);
  end(start(a),"new version");
  assert.equal(count(),1);
  b=write(db=>upsertApp(db,b));
  assert.equal(show(rule).issue,"appChanged");
  assert.equal(count(),0);
  await reenable();
  end(start(a),"active");
  flag(a,true);
  assert.equal(show(rule).enabled,false);
  assert.equal(count(),0);
  const impact=transact(db=>removalImpact(db,a.id));
  assert.equal(impact.watchers,1);
  write(db=>removeApp(db,a.id,a.spec.title,impact.token));
  assert.equal(show(rule).issue,"watchedAppRemoved");
});

test("quota counts removed tasks and resumes after the date changes; importing a profile cannot replay an old chain",async()=>{
  const a=app("a"),b=receiver();
  const rule=await enableRule({...relay(a,b),dayLimit:1},now);
  const one=end(start(a),"one"), two=end(start(a),"two");
  await tick();
  drop(act(child(one),"cancel"));
  await tick(now+100);
  assert.equal(show(rule).issue,"dailyLimit");
  assert.equal(count(),1);
  await tick(now+86400000);
  const pending=child(two);
  assert.equal(pending.reason,"relayReview");
  end(start(a),"third");
  restoreStudio(process.env.PI_CODING_AGENT_DIR,x=>x);
  assert.equal(count(),0);
  assert.equal(show(rule).issue,"restored");
  assert.equal(detail(pending).state,"cancelled");
  await tick(now+2*86400000);
  assert.equal(transact(db=>recentRuns(db,60,b.id)).length,1);
});

test("two independent workers drain a three-app chain without scanning watched files or duplicating receipts",async()=>{
  const { StudioRunner } = await jiti.import("./runner.ts");
  const a=app("A"), b=receiver(), c=receiver();
  await enableRule({...relay(a,b,"local"),dayLimit:48});
  await enableRule({...relay(b,c,"local"),dayLimit:48});
  let inspected=0;
  const inspect=async()=>({stamp:String(++inspected),event:"file"});
  await enableRule({...relay(a,b),inputs:{"摘录":"static","辑":"下卷"},trigger:{kind:"file",path:"never.txt"}},Date.now(),inspect);
  const perform=async ctx=>{
    const result=await performStep(ctx);
    if (ctx.run.app.id===a.id) result.output="chapter "+ctx.run.id;
    return result;
  };
  const runner=()=>new StudioRunner(perform,undefined,()=>tickRules(Date.now(),inspect,true));
  const x=runner(), y=runner();
  const amount=12;
  const seeds=Array.from({length:amount},()=>start(a));
  try {
    x.wake(); y.wake();
    for (let i=0;i<250 && transact(db=>entries(db,c.id)).length!==amount;i++) {
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(inspected,1);
    for (const dest of [b,c]) {
      const rows=transact(db=>entries(db,dest.id));
      assert.equal(rows.length,amount);
      for (const r of seeds) assert.equal(rows.filter(row=>row.values.摘录.includes(r.id)).length,1);
    }
    for (const seed of seeds) {
      const leaf=child(child(seed));
      assert.equal(leaf.app.id,c.id);
      assert.equal(leaf.state,"completed");
    }
    assert.equal(count(),0);
  } finally { x.stop();y.stop(); }
});
