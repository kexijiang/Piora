import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root=mkdtempSync(join(tmpdir(),"studio-usage-"));
process.env.PI_CODING_AGENT_DIR=root;
const jiti=createJiti(import.meta.url,{alias:{"@":process.cwd()}});
const { write,transact,databasePath }=await jiti.import("./database.ts");
const { recordUsage,usageReport,todayUsage }=await jiti.import("./usage.ts");
const { recommend,usageFor,answerText,parseDesign,promptResult }=await jiti.import("./model.ts");
const { modelErrorText }=await jiti.import("./model-error.ts");
const { runUsage }=await jiti.import("./usage-totals.ts");
const { summary }=await jiti.import("./summary.ts");
const { rolesOf,resolveRole }=await jiti.import("./roles.ts");
const { templates }=await jiti.import("./templates.ts");
const { parseBinding,parseSpec,portable }=await jiti.import("./validation.ts");
const { upsertApp }=await jiti.import("./catalog.ts");
const { claim,admit,finish }=await jiti.import("./runs.ts");
const { captureAgent }=await jiti.import("./agent.ts");
const { checkExecution }=await jiti.import("./harmony.ts");
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(root,randomUUID());});
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));

test("role-specific review can opt out of identity and model inheritance. Portable apps never include local bindings",()=>{
  const spec=templates("zh-CN").find(s=>s.icon==="team");
  const binding=parseBinding({strategy:"economy",model:"private/model",project:"private/project",identity:"author",
    roles:[{name:"审校",strategy:"context"},{name:"removed",identity:"private"}]});
  const app=write(db=>upsertApp(db,{spec,binding}));
  assert.deepEqual(rolesOf(app.spec),["主笔","审校"]);
  assert.equal(app.binding.roles.length,1);
  assert.equal(resolveRole(app.binding,spec.steps[0]).identity,"author");
  const review=resolveRole(app.binding,spec.steps[1]);
  assert.equal(review.model,undefined);
  assert.equal(review.identity,undefined);
  assert.equal(review.strategy,"context");
  assert.equal(review.project,"private/project");
  assert.throws(()=>parseBinding({roles:[{name:"A"},{name:"A"}]}));
  const bad={...spec,steps:[{...spec.steps[0],role:"{{@date}}"}]};
  assert.throws(()=>parseSpec(bad));
  const data=portable({...app.spec,binding:app.binding,steps:app.spec.steps.map(s=>({...s,model:"private/model",identity:"private"}))});
  assert.ok(data.includes("审校"));
  assert.ok(!data.includes("private"));
});

test("model choice ignores missing prices and rejects malformed, truncated, or hidden output",()=>{
  const model=(id,price,contextWindow)=>({id,provider:"test",contextWindow,cost:{input:price,output:2*price}});
  const models=[model("unknown",0,500),model("long",20,128000),model("cheap",1,8000)];
  assert.equal(recommend(models,"economy").modelId,"cheap");
  assert.equal(recommend(models,"context").modelId,"long");
  assert.equal(recommend(models.slice(0,1),"economy"),undefined);
  const ok={provider:"p",model:"m",stopReason:"stop",content:[{type:"thinking",thinking:"private"},{type:"text",text:"ok"}]};
  assert.equal(answerText(ok),"ok");
  assert.throws(()=>answerText({...ok,content:[{type:"text",text:"line\0break"}]}));
  for (const reason of ["error","aborted","length"]) assert.throws(()=>answerText({...ok,stopReason:reason}));
  assert.throws(()=>answerText({...ok,content:ok.content.slice(0,1)}));
  assert.throws(()=>parseDesign("partial {"));
  assert.deepEqual(usageFor(ok,"other"),{model:"p/m",tokens:0});
});

test("keep the usage of a truncated or unusable response without accepting its text as proof",()=>{
  const usage={model:"test/model",tokens:555,cost:0.007};
  const content=[{type:"text",text:"partial"}];
  for (const [answer,reason] of [
    [{content,stopReason:"length"},"The model response was truncated"],
    [{content:[],stopReason:"stop"},"The model did not return a usable text result"],
    [{content,stopReason:"error",errorMessage:'429: {"error":{"message":"Slow down"},"metadata":"hidden"}'},"HTTP 429 · Slow down"],
  ]) {
    assert.deepEqual(promptResult({answer,usage}),{output:"",proofs:[],error:reason,usage});
  }
  const success=promptResult({answer:{content,stopReason:"stop"},usage});
  assert.equal(success.output,"partial");
  assert.equal(success.proofs[0].kind,"model");
  assert.deepEqual(success.usage,usage);
});

test("provider failures keep status and concise reason, without copying the response envelope",()=>{
  assert.equal(modelErrorText('400: {"message":" Missing input.\\nCheck field. ","request":"hidden"}'),"HTTP 400 · Missing input. Check field.");
  assert.equal(modelErrorText("HTTP 503: <html>private debug</html>"),"HTTP 503");
  assert.equal(modelErrorText("502 Bad gateway"),"HTTP 502 · Bad gateway");
  assert.equal(modelErrorText('401: {"error":{"message":"Authorization: Bearer sample"}}'),"HTTP 401");
  assert.equal(modelErrorText("402: {broken"),"HTTP 402");
  assert.equal(modelErrorText("503: "+ "x".repeat(33000)),"HTTP 503");
  assert.equal(modelErrorText('{"error":"Not available"}'),"Not available");
  assert.equal(modelErrorText(""),"The model did not finish");
  assert.equal(modelErrorText("Connection failed"),"Connection failed");
});

test("run totals count retries with missing receipts and partial agent usage, excluding skips and local steps",()=>{
  const agent=captureAgent();
  agent.observe({type:"prompt_started",commandId:"admitted"});
  const reply={role:"assistant",provider:"p",model:"m",stopReason:"stop",content:[{type:"text",text:"ok"}]};
  for(const usage of [{totalTokens:30,cost:{total:0.25}},undefined]) {
    agent.observe({type:"message_end",message:{...reply,usage}});
  }
  agent.observe({type:"prompt_done",commandId:"admitted"});
  const combined=agent.result("admitted","fallback").usage;
  assert.deepEqual(combined,{model:"p/m",tokens:30,partialCost:0.25,partialTokens:true});
  const run={
    app:{spec:{steps:[{kind:"prompt"},{kind:"agent"},{kind:"text"},{kind:"prompt"}]}},
    state:"completed",cursor:4,attempts:[
      {index:0,state:"interrupted"},
      {index:0,state:"done",usage:{model:"test/m",tokens:50,cost:0.5}},
      {index:1,state:"done",usage:combined},
      {index:2,state:"done",output:"read"},
      {index:3,state:"skipped"},
    ],
  };
  assert.deepEqual(runUsage(run),{records:3,tokens:80,estimated:0.75,unpriced:2,unreported:2});
  assert.equal(summary(run).tokens,80);
  assert.equal(summary(run).cost,undefined);
  run.attempts.splice(2,1);
  assert.equal(summary(run).cost,undefined);
  assert.equal(runUsage(run).unreported,1);
  run.attempts.shift();
  assert.equal(summary(run).cost,0.5);
  assert.equal(runUsage(run).unreported,0);
});

test("usage by local calendar day handles midnight, duplicates, unreported tokens, missing prices and split agent responses",()=>{
  const now=new Date(2026,4,3,1).getTime(),today=new Date(2026,4,3).getTime();
  const run=write(db=>{
    const app=upsertApp(db,{spec:{title:"review",steps:[
      {title:"First",kind:"text",text:"first"},{title:"Second",kind:"text",text:"second"},
      {title:"Review",kind:"agent",text:"review"},
    ]}});
    const task=admit(db,{appId:app.id,revision:1,inputs:{},key:randomUUID()},"manual",undefined,today-100);
    for (const name of ["first","second"]) {
      claim(db,task.id,"worker",today-90);
      finish(db,task.id,"worker",{output:name,proofs:[]},today-90);
    }
    return claim(db,task.id,"worker",today-60);
  });
  const receipt={tokens:100,model:"provider/m",cost:0.05};
  write(db=>{
    assert.equal(recordUsage(db,{kind:"agent",run,ordinal:0},receipt,today-20),1);
    assert.equal(recordUsage(db,{kind:"agent",run,ordinal:0},receipt,now),0);
    recordUsage(db,{kind:"agent",run,ordinal:1},{model:"provider/other",tokens:50},today);
    recordUsage(db,{kind:"design"},{...receipt,tokens:0,cost:undefined},now-5);
    recordUsage(db,{kind:"research"},receipt,now-10);
  });
  const day=transact(db=>todayUsage(db,today));
  assert.deepEqual(day,{records:3,unreported:1,unpriced:2,tokens:150,estimated:0.05,hasUsage:true});
  const week=transact(db=>usageReport(db,7,undefined,now));
  assert.equal(week.daily.length,7);
  assert.equal(week.daily.at(-2).tokens,100);
  assert.equal(week.daily.at(-1).tokens,150);
  assert.equal(week.totals.tokens,250);
  assert.equal(week.totals.estimated,0.1);
  assert.equal(week.sources.length,3);
  assert.equal(week.models.length,2);
  const scoped=transact(db=>usageReport(db,30,run.app.id,now));
  assert.equal(scoped.totals.tokens,150);
  assert.equal(scoped.latest.length,2);
  assert.equal(scoped.latest[0].runId,run.id);
  assert.equal(scoped.latest[0].index,2);
});
test("an older profile rebuilds ledger from step time only once and never moves usage to a later confirmation day",()=>{
  const prior=new Date(2026,4,1,23).getTime(),now=new Date(2026,4,2,15).getTime();
  write(db=>{
    const app=upsertApp(db,{spec:{title:"review",steps:[
      {title:"draft",kind:"prompt",text:"draft"},{title:"review",kind:"confirm",text:"Check"},
    ]}});
    const run=admit(db,{appId:app.id,revision:1,inputs:{},key:randomUUID()},"manual",undefined,prior);
    claim(db,run.id,"worker",prior+1);
    finish(db,run.id,"worker",{output:"test",proofs:[],usage:{tokens:50,cost:0.12,model:"m"}},prior+50);
    claim(db,run.id,"worker",now-1);
    finish(db,run.id,"worker",{output:"Check",proofs:[],wait:true},now);
  });
  const file=new DatabaseSync(databasePath());
  file.exec("DROP TRIGGER batch_changed; DROP TABLE batch_members; DROP TABLE batches; DROP INDEX entry_created; DROP TRIGGER relay_pause; DROP TABLE relay_queue");
  file.exec("DROP TRIGGER calendar_INSERT; DROP TRIGGER calendar_UPDATE; DROP TABLE entry_days");
  file.exec("DROP TABLE agenda_due; DROP TABLE run_links; DROP TABLE removed_requests; DROP TABLE usage_events; PRAGMA user_version=4");
  file.close();
  assert.equal(transact(db=>usageReport(db,1,undefined,now)).totals.records,0);
  assert.equal(transact(db=>usageReport(db,7,undefined,now)).totals.tokens,50);
  assert.equal(transact(db=>usageReport(db,7,undefined,now)).totals.records,1);
});
test("only paired tool arguments and successful exit codes establish proof for the admitted command",()=>{
  const calls=[];
  const agent=captureAgent((usage,i)=>calls.push([usage.tokens,i]));
  const message={role:"assistant",provider:"p",model:"m",stopReason:"stop",usage:{totalTokens:23},content:[{type:"text",text:"test passed"}]};
  agent.observe({type:"message_end",message});
  agent.observe({type:"prompt_started",commandId:"one"});
  for (const [id,command,code] of [["a","node --test local.test.mjs",1],["b","echo test passed",0],["c","node --test local.test.mjs",0]]) {
    const meta={toolCallId:id,toolName:"powershell"};
    agent.observe({...meta,type:"tool_execution_start",args:{command}});
    agent.observe({...meta,type:"tool_execution_end",result:{structuredContent:{exit_code:code}}});
  }
  agent.observe({type:"message_end",message});
  agent.observe({type:"prompt_done",commandId:"one"});
  agent.observe({type:"message_end",message});
  assert.deepEqual(calls,[[23,0]]);
  const result=agent.result("one","m");
  assert.deepEqual(result.proofs.map(p=>p.kind),["command","model"]);
  assert.equal(result.proofs[0].detail,"powershell · exit 0 · c");
  assert.equal(agent.result("two","m").unknown,true);
});
test("a device receipt needs completion time and all individual actions marked passed",()=>{
  const record={id:"scenario",device:{model:"Fixture"},flowHash:"abc",status:"passed",
    startedAt:"2026-05-02T10:05:01.000Z",completedAt:"2026-05-02T10:05:02.000Z",
    steps:[{action:"assert",index:0,status:"passed",durationMs:40}]};
  const result=checkExecution(record);
  assert.equal(result.proofs[0].kind,"device");
  assert.equal(result.proofs[0].label,"scenarioPassed");
  for (const patch of [{status:"failed"},{completedAt:undefined},{steps:[]},{steps:[{...record.steps[0],status:"skipped"}]}]) {
    assert.equal(checkExecution({...record,...patch}).error,"scenarioIncomplete");
  }
});
