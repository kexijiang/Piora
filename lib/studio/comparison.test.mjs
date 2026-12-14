import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const home=realpathSync(mkdtempSync(join(tmpdir(),"piora-review-")));
process.env.PI_CODING_AGENT_DIR=home;
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const { allowFileRoot }=await jiti.import("../allowed-roots.ts");
const { write,transact }=await jiti.import("./database.ts");
const { getRun,admit,claim,finish,control }=await jiti.import("./runs.ts");
const { setFlag,upsertApp }=await jiti.import("./catalog.ts");
const { putSource,deleteSource }=await jiti.import("./library.ts");
const { digest }=await jiti.import("./files.ts");
const { performStep }=await jiti.import("./perform.ts");
const { compareReceipt }=await jiti.import("./review/compare.ts");
const { resources }=await jiti.import("./review/resources.ts");

const original="梅花糕已出炉 PRIVATE_FILE";
const article="青石巷的梅花糕 PRIVATE_TEXT";
const compare=(run,opts={},signal=new AbortController().signal)=>
  compareReceipt({id:run.id,revision:run.revision,...opts},signal);
const current=run=>transact(db=>getRun(db,run.id));
const flag=(app,value)=>write(db=>setFlag(db,{id:app.id,revision:app.revision,flag:"archived",value}));
const step=async id=>{
  const run=write(db=>claim(db,id,"me"));
  const outcome=await performStep({run,signal:new AbortController().signal});
  return write(db=>finish(db,id,"me",outcome));
};
async function fixture(contains="出炉") {
  const project=join(home,randomUUID());
  mkdirSync(project);
  allowFileRoot(project);
  const file=join(project,"delivery.md");
  writeFileSync(file,original);
  const doc=write(db=>putSource(db,{kind:"file",title:"小吃",project,path:"source.txt",body:article}));
  const app=write(db=>upsertApp(db,{binding:{sources:[doc.id],project},spec:{title:"周刊",steps:[
    {kind:"search",title:"检索",text:"梅花糕"},
    {kind:"search",title:"引用",text:"青石巷"},
    {kind:"check",title:"核对",text:"delivery.md",contains},
  ]}}));
  const {id}=write(db=>admit(db,{appId:app.id,revision:1,key:randomUUID(),inputs:{}}));
  await step(id);
  await step(id);
  const run=await step(id);
  return {app,file,project,doc,run};
}

test("only compare the exact recorded resources, joining repeated excerpts. Keep bodies private and history intact",async()=>{
  const {run,project,file,doc}=await fixture();
  assert.equal(run.state,"completed");
  assert.deepEqual(resources(run),[
    {kind:"source",title:"小吃",steps:[1,2],sourceId:doc.id,digest:digest(article),mismatch:false},
    {kind:"file",title:"delivery.md",steps:[3],sourceId:undefined,digest:digest(original),mismatch:false},
  ]);
  writeFileSync(join(project,"source.txt"),"external change");
  writeFileSync(join(project,"other.md"),"don't read");
  const start=Date.now();
  const same=await compare(run,{project:home,path:"other.md",targets:[{sourceId:randomUUID()}]});
  assert.ok(same.at>=start && same.at<=Date.now());
  assert.deepEqual(same.items,[
    {state:"same",digest:digest(article)},
    {state:"same",digest:digest(original),bytes:Buffer.byteLength(original)},
  ]);
  assert.ok(!JSON.stringify(same).includes("PRIVATE"));
  const newer=article+"新";
  const changed=write(db=>putSource(db,{...doc,title:"店铺",body:newer}));
  writeFileSync(file,"新品");
  assert.deepEqual((await compare(run)).items,[
    {state:"changed",digest:digest(newer),renamed:"店铺"},
    {state:"changed",digest:digest("新品"),bytes:6},
  ]);
  write(db=>deleteSource(db,changed.id,changed.revision));
  unlinkSync(file);
  assert.deepEqual((await compare(run)).items,[{state:"missing"},{state:"missing"}]);
  assert.deepEqual(current(run),run);
});

test("a previous negative result cannot be repaired by comparing the file, even after an external correction",async()=>{
  const {run,file}=await fixture("新鲜");
  assert.equal(run.state,"failed");
  assert.equal(resources(run)[1].mismatch,true);
  assert.equal((await compare(run)).items[1].state,"same");
  writeFileSync(file,"新鲜");
  assert.equal((await compare(run)).items[1].state,"changed");
  assert.deepEqual(current(run),run);
  const queued=write(db=>control(db,run.id,run.revision,"retry"));
  await assert.rejects(compare(run),/Changed elsewhere/);
  await assert.rejects(compare(queued),/noReviewTargets/);
  const done=await step(run.id);
  assert.equal(done.state,"completed");
  assert.equal(done.attempts.length,4);
  assert.equal(resources(done).length,2);
  assert.equal(resources(done)[1].mismatch,false);
  assert.equal((await compare(done)).items[1].state,"same");
});

test("archive, project rebinding and source detachment cannot expand an old receipt's access",async()=>{
  const {app,run}=await fixture();
  flag(app,true);
  const detached=[{state:"detached"},{state:"detached"}];
  assert.deepEqual((await compare(run)).items,detached);
  flag(app,false);
  const other=join(home,randomUUID());
  mkdirSync(other);
  allowFileRoot(other);
  writeFileSync(join(other,"delivery.md"),original);
  write(db=>upsertApp(db,{...app,binding:{...app.binding,sources:[],project:other}}));
  assert.deepEqual((await compare(run)).items,detached);
});

test("discard in-flight reads on archive+restore, edits, revision changes and cancellation",async()=>{
  const {app,run}=await fixture("缺货");
  const toggled=compare(run);
  flag(app,true);
  flag(app,false);
  await assert.rejects(toggled,/reviewChanged/);
  const changed=compare(run);
  write(db=>upsertApp(db,{...app,spec:{...app.spec,title:"新名字"}}));
  await assert.rejects(changed,/Changed elsewhere/);
  const abort=new AbortController();
  const stopped=compare(run,{},abort.signal);
  abort.abort();
  await assert.rejects(stopped,{name:"AbortError"});
  const outdated=compare(run);
  write(db=>control(db,run.id,run.revision,"retry"));
  await assert.rejects(outdated,/Changed elsewhere/);
});

test("a folder replaced by a link does not expose the destination or its digest",async()=>{
  const {project,file,run}=await fixture();
  const outside=join(home,randomUUID());
  mkdirSync(outside);
  writeFileSync(join(outside,"delivery.md"),"PRIVATE_LINK");
  unlinkSync(file);
  symlinkSync(outside,join(project,"delivery.md"),process.platform==="win32"?"junction":"dir");
  const snapshot=await compare(run);
  assert.deepEqual(snapshot.items[1],{state:"unavailable"});
  assert.ok(!JSON.stringify(snapshot).includes(home));
});

test("ignore unsupported evidence and digests, unfinished attempts and unrelated project metadata",async()=>{
  const {run}=await fixture();
  const other=structuredClone(run);
  other.attempts[0].proofs[0].sourceId=randomUUID();
  other.attempts[1].proofs[0].digest="abc";
  other.attempts[2].proofs[0].kind="model";
  assert.deepEqual(resources(other),[]);
  run.attempts[2].state="interrupted";
  assert.deepEqual(resources(run).map(item=>item.steps),[[1,2]]);
});
