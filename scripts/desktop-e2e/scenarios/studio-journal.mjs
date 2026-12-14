import { studioPage, narrowStudio } from "./studio.mjs";
import { strict as assert } from "node:assert";
import { createJiti } from "jiti";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";

const sha=b=>createHash("sha256").update(b).digest("hex");
const fakeSerial="LOCAL-STUDIO-FIXTURE-003";
const marker="DO_NOT_COPY_PRIVATE_FIXTURE";
/** Synthetic local journals only. This never runs a device scenario or calls a model. */
export const studioJournal = {
 id:"studio-journal",
 scope:"Windows development desktop with a local synthetic scenario journal. No real phone.",
 coverage:["empty journal","reject a missing local ID","reject a failed checkpoint","reject a passed summary with an unexecuted step","require completion timestamp","retain the successful proof across restart","keep private inputs out of the report",
   "automatically bind a later failed record rather than a previous passing ID"],
 limits:["controlled local journal only","no Harmony execution or HDC","no paid model or package"],
 async prepare({directory,env}){
   const p=join(directory,"journals");
   await mkdir(p);
   env.PIORA_HARMONY_CONFIG_PATH=join(p,"harmony.json");
   env.PIORA_DESKTOP_E2E_FIXED_SOURCE="1";
 },
 async run(ctx){
   const board=await studioPage(ctx);
   const {step,directory}=ctx;
   const {dialog,action,make,capture,fill,section,api,button}=board;
   const folder=join(directory,"journals","harmony-executions");
   const load=createJiti(import.meta.url);
   const {ScenarioExecutionStore}=await load.import("../../../lib/harmony/scenario/execution-store.ts");
   const store=new ScenarioExecutionStore(folder);
   const source=new Map(),runs=new Map();
   const select=()=>dialog().getByRole("combobox",{name:"选择场景记录",exact:true});
   const input=()=>dialog().getByLabel("场景记录",{exact:true});
   let app,success;
   const state=key=>dialog().locator('[data-run-state="'+key+'"]').waitFor({timeout:35000});
   const begin=async(name,key)=>{
     const record=await action("run.start",dialog().locator("[data-run-app]"));
     await state(key);
     const run=await api("?view=run&id="+record.id);
     assert.equal(run.state,key);
     assert.equal(run.app.id,app.id);
     assert.equal(run.app.revision,1);
     assert(!JSON.stringify(run).includes(marker));
     assert(!JSON.stringify(run).includes(fakeSerial));
     runs.set(name,run);
     return run;
   };
   const seed=(key,label,status,values,end=true,finishNow=false)=>{
     const seq=source.size+1;
     const record=store.create({serial:fakeSerial,leaseToken:"test",steps:[
       {action:"checkpoint",name:marker+"-"+key},
       {action:"wait_idle",idleMs:30,timeoutMs:500},
     ]},{id:"local-fixture-only"},1);
     const now=Date.now()-(finishNow ? 10 : 8-seq)*60000;
     record.device={model:"演示记录 · "+label,product:"回归夹具"};
     record.startedAt=new Date(now).toISOString();
     store.finish(record,{status,steps:record.steps.map((s,i)=>({...s,status:values[i],durationMs:values[i]==="not-run"?0:40+i})),durationMs:81,
       ...(end?{completedAt:new Date(finishNow ? Date.now() : now+81).toISOString()}:{})});
     assert.equal(JSON.stringify(store.get(record.id)).includes(marker),false);
     source.set(key,record);
   };
   async function fingerprint(){
     const items={};
     for(const file of (await readdir(folder)).sort()){
       assert.match(file,/^[0-9a-f-]{36}(\.inputs)?\.json$/);
       items[file]=sha(await readFile(join(folder,file)));
     }
     return items;
   }
   let snapshot;
   await step("open-device-template-and-see-that-no-results-exist",async()=>{
     await button("全部模板").click();
     await button("项目与设备").click();
     app=await make("device");
     assert.equal(app.spec.title,"鸿蒙验收单");
     const empty=dialog().getByText("尚无场景记录，请先在鸿蒙工作台执行场景。",{exact:true});
     await empty.waitFor({timeout:36000});
     assert.deepEqual(await api("?view=scenarios"),[]);
     await capture("02-no-record");
   });
   await step("reject-an-id-not-in-the-current-journal",async()=>{
     const missing=randomUUID();
     await fill("场景记录",missing);
     const failed=await begin("missing","failed");
     assert.equal(failed.attempts.length,1);
     assert.equal(failed.attempts[0].proofs.length,0);
     assert.match(failed.attempts[0].error,/Select an existing Harmony scenario record/);
     await dialog().getByText(/请选择已有的鸿蒙场景执行记录/).first().waitFor();
     await capture("03-missing");
   });
   await step("read-an-independent-fixture-through-the-desktop-selector",async()=>{
     seed("failed","等待失败","failed",["passed","failed"]);
     seed("short","步骤未跑完","passed",["passed","not-run"]);
     seed("time","缺少完成时间","passed",["passed","passed"],false);
     await button("打开应用").click();
     await select().waitFor({timeout:27000});
     assert.equal(await select().locator("option").count(),4);
     const incomplete=source.get("short").id;
     await select().selectOption(incomplete);
     await dialog().getByRole("status").filter({hasText:"步骤未跑完 · 1/2 · 记录不完整"}).first().waitFor();
     seed("passed","两步通过","passed",["passed","passed"]);
     snapshot=await fingerprint();
     assert.equal(Object.keys(snapshot).length,8);
     const fresh=board.page().waitForResponse(response=>{
       const url=new URL(response.url());
       return url.pathname==="/api/studio" && url.searchParams.get("view")==="scenarios";
     });
     await button("刷新场景记录").click();
     assert.equal((await fresh).status(),200);
     await select().locator("option").nth(4).waitFor({state:"attached"});
     assert.equal(await select().inputValue(),incomplete);
     assert.equal(await input().inputValue(),incomplete);
     const rows=await api("?view=scenarios");
     assert.equal(rows.length,4);
     assert(!JSON.stringify(rows).includes(fakeSerial));
     assert(!JSON.stringify(rows).includes(marker));
     for(const [k,record] of source){
       const row=rows.find(r=>r.id===record.id);
       assert.equal(row.steps,2);
       assert.equal(row.passed,["failed","short"].includes(k)?1:2);
       assert.equal(row.device,record.device.model);
       assert(!row.screenshot);
       assert.equal(row.status,["short","time"].includes(k)?"incomplete":k);
     }
     assert.equal(await select().locator("option").count(),5);
     const options = await select().locator("option").allTextContents();
     assert.equal(options.filter(item=>item.includes("记录不完整")).length,2);
     assert.equal(options.filter(item=>item.includes("全部通过")).length,1);
     await capture("04-picker");
   });
   for(const [i,key] of ["failed","short","time","passed"].entries()){
    await step("verify-"+key+"-against-written-steps",async()=>{
      if(i)await button("打开应用").click();
      const record=source.get(key),ok=key==="passed";
      await select().selectOption(record.id);
      assert.equal(await input().inputValue(),record.id);
      assert.equal(await select().inputValue(),record.id);
      if(key==="passed") {
        await dialog().getByRole("status").filter({hasText:"演示记录 · 两步通过"}).first().waitFor();
        await capture("08-selected");
      }
      const run=await begin(key,ok?"completed":"failed");
      assert.equal(run.inputs.场景记录,record.id);
      assert.equal(run.attempts.length,ok?2:1);
      const first=run.attempts[0],proof=first.proofs[0];
      assert.equal(first.proofs.length,1);
      assert.equal(proof.kind,"device");
      assert.equal(proof.label,ok?"scenarioPassed":"scenarioIncomplete");
      assert.equal(proof.digest,record.flowHash);
      assert.equal(proof.detail,record.id);
      assert(first.output.includes(record.device.model));
      assert(first.output.includes("1. checkpoint · passed · 40 ms"));
      assert(first.output.includes("2. wait_idle · "+record.steps[1].status));
      if(!ok){
        assert.equal(first.state,"failed");
        assert.equal(first.error,"scenarioIncomplete");
        assert.equal(run.cursor,0);
        await dialog().getByText(/场景记录不完整或有未通过的步骤/).first().waitFor();
        assert(!(await dialog().innerText()).includes("场景记录全部通过"));
        await capture(["05-failed","06-not-run","07-no-end"][i]);
      }else{
        assert.equal(first.state,"done");
        assert.equal(proof.at,Date.parse(record.completedAt));
        assert(run.attempts[1].output.includes(record.id));
        assert(run.attempts[1].output.includes("2/2"));
        assert(run.attempts[1].output.endsWith(first.output));
        await dialog().getByText(/场景记录全部通过/).first().waitFor();
        await capture("09-verified");
        await narrowStudio(board,"10-narrow",360);
        success=run;
      }
      assert.deepEqual(await fingerprint(),snapshot);
    });
   }
   await step("reopen-the-exact-completed-run-and-check-the-source-journal",async()=>{
     await board.restart();await board.open();await section("tasks");
     await dialog().locator('[data-studio-run="'+success.id+'"]').click();
     await state("completed");
     await dialog().getByText(/场景记录全部通过/).first().waitFor();
     const again=await api("?view=run&id="+success.id);
     assert.deepEqual(again.attempts,success.attempts);
     const overview=await api();
     assert.equal(overview.runs.length,5);
     assert.equal(overview.runs.filter(r=>r.state==="failed").length,4);
     assert.equal(overview.runs.filter(r=>r.state==="completed").length,1);
     assert.equal(overview.rules.length,0);
     await dialog().locator("details[data-attempt-state=done] summary").first().click();
     await capture("11-reopened");
     assert.deepEqual(await fingerprint(),snapshot);
   });
   let rule;
   await step("bind-the-record-id-instead-of-selecting-an-older-success",async()=>{
     await section("rules");
     await button("新建规则").click();
     const trigger=dialog().getByRole("combobox",{name:"触发条件",exact:true});
     await trigger.selectOption("harmony");
     await dialog().locator("[data-scenario-inputs]").getByText(/新记录编号自动填入.*场景记录/).waitFor();
     assert.equal(await input().count(),0);
     assert.equal(await select().count(),0);
     const ack=dialog().getByRole("checkbox",{name:/已核对输入/});
     await ack.check();
     await trigger.selectOption("time");
     assert(!(await ack.isChecked()));
     await input().waitFor();
     await select().selectOption(source.get("passed").id);
     await trigger.selectOption("harmony");
     assert.equal(await input().count(),0);
     await ack.check();
     await capture("12-rule");
     rule=await action("rule.enable",button("启用规则"));
     assert.deepEqual(rule.scenario.fields,["场景记录"]);
     assert.deepEqual(rule.inputs,{});
     assert.equal((await api()).runs.length,5);
   });
   await step("a-late-finishing-failed-record-cannot-use-the-passing-one",async()=>{
     seed("fresh","最新一次失败","failed",["passed","failed"],true,true);
     const fresh=source.get("fresh");
     const after=await fingerprint();
     assert.equal(Object.keys(after).length,10);
     for(const [file,hash] of Object.entries(snapshot))assert.equal(after[file],hash);
     await ctx.waitUntil(async()=>(await api()).runs.some(r=>r.origin==="trigger" && r.state==="failed"),"new Harmony journal");
     const overview=await api();
     const automatic=overview.runs.filter(r=>r.origin==="trigger");
     assert.equal(automatic.length,1);
     const actual=await api("?view=run&id="+automatic[0].id);
     assert.equal(actual.ruleId,rule.id);
     assert.equal(actual.event,fresh.id);
     assert.equal(actual.inputs.场景记录,fresh.id);
     assert.equal(actual.attempts.length,1);
     assert.equal(actual.attempts[0].error,"scenarioIncomplete");
     assert.equal(actual.attempts[0].proofs[0].detail,fresh.id);
     assert.equal(actual.attempts[0].proofs[0].digest,fresh.flowHash);
     assert(!JSON.stringify(actual).includes(marker));
     assert(!JSON.stringify(actual).includes(fakeSerial));
     await section("tasks");
     await dialog().locator('[data-studio-run="'+actual.id+'"]').click();
     await state("failed");
     await dialog().getByText(/最新一次失败/).first().waitFor();
     const proof=dialog().locator("details").filter({has:board.page().locator("summary",{hasText:"本次输入和运行版本"})});
     await proof.locator("summary").click();
     await proof.getByText("触发内容 · "+fresh.id,{exact:true}).waitFor();
     await proof.getByText(fresh.id,{exact:true}).waitFor();
     assert.equal((await proof.innerText()).split(fresh.id).length,3);
     await capture("13-automatic");
     await section("rules");
     await action("rule.disable",button("暂停规则"));
     const all=await api();
     assert.equal(all.rules[0].enabled,false);
     assert.equal(all.rules[0].observed,fresh.id);
     assert.equal(all.runs.length,6);
     assert.deepEqual(await fingerprint(),after);
     runs.set("automatic",actual);
     await writeFile(join(directory,"comparison.json"),JSON.stringify({
       synthetic:true,sourceFiles:after,triggered:fresh.id,
       results:[...runs].map(([key,r])=>[key,r.state,r.attempts.length,r.attempts[0].proofs[0]?.label??null]),
     },null,2));
   });
 }
};
