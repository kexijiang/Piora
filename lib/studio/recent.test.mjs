import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const home=mkdtempSync(join(tmpdir(),"piora-recent-"));
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(home,randomUUID());});
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const { read,write,transact }=await jiti.import("./database.ts");
const { parseBinding,parsePortable,parseSpec,portable }=await jiti.import("./validation.ts");
const { upsertApp,entryWriter,entries,setFlag }=await jiti.import("./catalog.ts");
const { begin,simulate }=await jiti.import("./rehearsal/simulate.ts");
const { admit,claim }=await jiti.import("./runs.ts");
const { performStep }=await jiti.import("./perform.ts");
const { changes }=await jiti.import("./versions/compare.ts");
const { inspectRecent,recentRows }=await jiti.import("./recent/read.ts");
const { projectRows }=await jiti.import("./template.ts");
const { readsRows }=await jiti.import("./recent/policy.ts");
const { takeCopy }=await jiti.import("./transfer/take.ts");
const { inventory }=await jiti.import("./transfer/inventory.ts");
const { previewCopy }=await jiti.import("./transfer/parse.ts");
const { prepareCopies,writeCopies }=await jiti.import("./transfer/restore.ts");

const recent={fields:["篇名"],limit:1,note:false};
const step=(kind,text,extra={})=>({kind,text,title:kind,...extra});
const title="近期校对";
const fields=[{name:"篇名",kind:"text"},{name:"校对人",kind:"text"},{name:"字数",kind:"number"}];
const spec=parseSpec({title,fields,steps:[step("text","{{ @rows }}")]});
function populate(db) {
  const original=upsertApp(db,{spec:{...spec,fields:[...fields,{kind:"text",name:"旧手机号"}]}});
  const add=entryWriter(db,original);
  for (const [i,value] of ["落日","江风","北岸"].entries()) {
    add({id:randomUUID(),appId:original.id,revision:1,created:10-i,updated:100+i,
      values:{篇名:value,校对人:"PRIVATE",字数:"100",旧手机号:"HIDDEN"},note:"secret"+i});
  }
  return upsertApp(db,{...original,spec,binding:{recent}});
}
const start=(db,app)=>admit(db,{key:randomUUID(),appId:app.id,revision:app.revision,inputs:{}},"manual");
async function run(id) {
  const run=write(db=>claim(db,id,"owner"));
  return performStep({run,signal:new AbortController().signal});
}

test("no grant never reads rows, templates and imported bindings cannot grant themselves access",async()=>{
  const body=JSON.parse(portable({...spec,recent}));
  assert.equal(body.version,3);
  assert.deepEqual(parsePortable({...body,binding:{recent}}),spec);
  assert.equal(body.spec.recent,undefined);
  assert.deepEqual(parsePortable({...body,version:1}),spec);
  assert.throws(()=>parsePortable({...body,version:4}),/Unsupported/);
  assert.throws(()=>parsePortable({...body,spec:{...spec,steps:[step("text","public")]}}),/Unsupported/);
  const original=write(populate);
  const app=write(db=>upsertApp(db,{...original,binding:{},spec:{...spec,recent}}));
  assert.equal(app.binding.recent,undefined);
  assert.deepEqual(recentRows(null,app),[]);
  assert.throws(()=>transact(db=>inspectRecent(db,app.id,3)),/recentScope/);
  const task=write(db=>start(db,app));
  assert.equal((await run(task.id)).output,"[]");
  assert.equal(simulate(begin(spec,app.binding,{},"")).lines[0].output,"[]");
});

test("preview and run agree on the newest updated value without notes, identifiers or removed fields",async()=>{
  const app=write(populate);
  const view=transact(db=>inspectRecent(db,app.id,2));
  assert.deepEqual(view,{count:1,text:'[{"篇名":"北岸"}]'});
  assert.throws(()=>transact(db=>inspectRecent(db,app.id,1)),/Changed elsewhere/);
  const task=write(db=>start(db,app));
  const other=write(db=>upsertApp(db,{...app,binding:{recent:{fields:["校对人","篇名"],note:true,limit:2}}}));
  assert.equal((await run(task.id)).output,view.text,"frozen task cannot inherit a later broader scope");
  assert.deepEqual(JSON.parse(transact(db=>inspectRecent(db,app.id,3)).text),[
    {篇名:"北岸",校对人:"PRIVATE","@note":"secret2"},{篇名:"江风",校对人:"PRIVATE","@note":"secret1"},
  ]);
  assert.deepEqual(changes(app,other).flatMap(d=>d.rows.map(r=>r.attribute)).sort(),["recentFields","recentLimit","recentNote"]);
  write(db=>setFlag(db,{id:app.id,revision:3,flag:"archived",value:true}));
  assert.throws(()=>transact(db=>inspectRecent(db,app.id,3)),/recentScope/);
});

test("the newest N do not backfill old rows without selected keys, nor spend the text budget on excluded values",()=>{
  const app=write(populate);
  const newer=write(db=>entryWriter(db,app)({
    id:randomUUID(),appId:app.id,revision:1,created:200,updated:200,values:{校对人:"隐去"},note:"a".repeat(24000),
  }));
  assert.deepEqual(transact(db=>inspectRecent(db,app.id,2)),{count:0,text:"[]"});
  write(db=>entryWriter(db,app)({...newer,values:{篇名:"可见",校对人:"隐去"}}));
  assert.equal(transact(db=>inspectRecent(db,app.id,2)).text,'[{"篇名":"可见"}]');
  assert.throws(()=>projectRows([newer]),/Row data/);
  assert.equal(transact(db=>entries(db,app.id)).length,4);
});

test("stale and malformed scopes fail before writing. Remove the last reference and save to revoke",()=>{
  const app=write(populate);
  for(const patch of [
    {fields:["旧手机号"]},{fields:["校对人","校对人"]},{fields:["constructor"]},{fields:["@note"]},
    {fields:[]},{fields:undefined},{limit:21},{limit:0},{limit:1.3},{note:1},{note:"true"},{note:null},
  ]) {
    assert.throws(()=>write(db=>upsertApp(db,{...app,binding:{recent:{...recent,...patch}}})));
  }
  assert.deepEqual(transact(db=>read(db,"apps",app.id)),app);
  const literal={...spec,steps:[step("text","@rows {{篇名}}")]};
  assert.equal(readsRows(literal),false);
  const next=write(db=>upsertApp(db,{...app,spec:literal}));
  assert.equal(next.binding.recent,undefined);
  const contains=parseSpec({title,fields,steps:[step("check","file.md",{contains:"\n{{ @rows }} "})]});
  assert.ok(readsRows(contains));
  assert.equal(JSON.parse(portable(contains)).version,3);
  assert.deepEqual(parseBinding({recent},contains).recent,recent);
});

test("rehearsal traces only selected columns, excluding an indirect note, previous examples and hidden event",()=>{
  const draft=parseSpec({title,fields,steps:[
    step("confirm","核对"),step("calculate","{{字数}} * 2",{column:"双倍"}),
    step("record","{{@1}} · {{@event}} · {{校对人}}"),step("text","{{@rows}}"),step("prompt","{{@last}}"),
  ]});
  const simulateScope=recent=>simulate(begin(draft,parseBinding({recent},draft),{篇名:"灯塔",校对人:"秘密",字数:"5"},"事件"),new Map([[0,"例句"]])).lines.at(-1);
  const off=simulateScope(undefined);
  assert.equal(off.input,"[]");
  assert.deepEqual(off.fields,[]);
  const picked=simulateScope({...recent,fields:["篇名","双倍"]});
  assert.equal(picked.input,'[{"篇名":"灯塔","双倍":"10"}]');
  assert.deepEqual(picked.fields,["篇名"]);
  assert.deepEqual(picked.examples,[]);
  assert.equal(picked.event,false);
  const notes=simulateScope({limit:2,fields:[],note:true});
  assert.equal(notes.input,'[{"@note":"例句 · 事件 · 秘密"}]');
  assert.deepEqual(notes.fields,["校对人"]);
  assert.deepEqual(notes.examples,[1]);
  assert.equal(notes.event,true);
});

test("copies preserve all historical values but do not carry over permissions, including in prior versions",()=>{
  const app=write(populate);
  const safe=write(db=>upsertApp(db,{...app,spec:{...spec,steps:[step("text","无引用")]}}));
  const copy=transact(db=>takeCopy(db,{apps:inventory(db)}));
  assert.equal(copy.version,2);
  assert.equal(copy.apps[0].versions.length,safe.revision);
  assert.doesNotMatch(JSON.stringify(copy),/"recent":/);
  const {preview}=previewCopy(copy);
  assert.throws(()=>previewCopy({...copy,version:3}),/copyFile/);
  const plan=prepareCopies({copy,token:preview.token,selected:[0],requestKey:randomUUID()});
  const [id]=write(db=>writeCopies(db,plan)).ids;
  assert.equal(transact(db=>entries(db,id))[0].values.旧手机号,"HIDDEN");
  assert.equal(transact(db=>read(db,"apps",id)).binding.recent,undefined);
  const saved=transact(db=>db.prepare("SELECT data FROM versions WHERE app=?").all(id));
  assert.equal(saved.length,3);
  for (const item of saved) assert.equal(JSON.parse(item.data).binding.recent,undefined);
});
