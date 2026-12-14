import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root=mkdtempSync(join(tmpdir(),"piora-find-"));
process.env.PI_CODING_AGENT_DIR=join(root,"agent");
test.beforeEach(()=>{ process.env.PI_CODING_AGENT_DIR=join(root,randomUUID()); });
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));

const jiti=createJiti(import.meta.url);
const { write,transact }=await jiti.import("./database.ts");
const { upsertApp,editEntry,entryWriter,setFlag,deleteEntry }=await jiti.import("./catalog.ts");
const { templates }=await jiti.import("./templates.ts");
const { putSource }=await jiti.import("./library.ts");
const { admit,claim,finish }=await jiti.import("./runs.ts");
const { performStep }=await jiti.import("./perform.ts");
const { removeRun }=await jiti.import("./retention.ts");
const { findPreview,searchSlice }=await jiti.import("./find/lookup.ts");
const { entryDetail }=await jiti.import("./find/entry.ts");
const { matcher,taskValue,matchesHere }=await jiti.import("./find/match.ts");

const book="北岸 A-17/B";
const ledger=templates("zh-CN")[0];
const input=(title=book)=>({作品:title,章节:"风铃",字数:"2400",千字单价:"35",状态:"草稿"});
const create=(title="台账",sources=[])=>write(db=>upsertApp(db,{
  spec:{...ledger,title},binding:{sources,sourceSession:"HIDDEN_SESSION",project:"HIDDEN_PROJECT"},
}));
const visible=(app,value=book,note="")=>write(db=>editEntry(db,{
  appId:app.id,appRevision:app.revision,values:input(value),note,
}));
const material=(title,body)=>write(db=>putSource(db,{title,body,kind:"note"}));
const find=(text,options={},signal=new AbortController().signal)=>
  findPreview({area:"all",archived:false,text,...options},signal);
const group=(page,key)=>page.groups.find(g=>g.kind===key);
const which=(page,key)=>group(page,key).hits.map(row=>row.id);

async function saveRun(app) {
  let run=write(db=>admit(db,{appId:app.id,revision:app.revision,inputs:input(),key:randomUUID()}));
  for (let n=0;n<3;n++) {
    const owner=randomUUID();
    const claimed=write(db=>claim(db,run.id,owner));
    const result=await performStep({run:claimed,signal:new AbortController().signal,link:()=>assert.fail()});
    run=write(db=>finish(db,run.id,owner,result));
  }
  assert.equal(run.state,"completed");
  return run;
}

test("one literal search leads to a verified app, record, exact task attempt and source",async()=>{
  const source=material("寄送说明","第二行\n🌱 "+book+" 完成。");
  const app=create(book,[source.id]);
  const run=await saveRun(app);
  const rowId=run.attempts[1].proofs.find(p=>p.label==="entry").detail;
  const result=await find("a-17/b");
  assert.deepEqual(result.groups.map(g=>[g.kind,g.count]),[["app",1],["entry",1],["run",1],["source",1]]);
  assert.deepEqual(result.groups.flatMap(g=>g.hits.map(h=>h.id)),[app.id,rowId,run.id,source.id]);
  assert.doesNotMatch(JSON.stringify(result),/HIDDEN_|proofs|sessionId|commandId|project|binding|spec/);
  const task=group(result,"run").hits[0].match;
  assert.deepEqual(task.position,{via:"output",attempt:2,step:2});
  assert.equal(taskValue(run,task.position),run.attempts[2].output);
  assert.ok(matchesHere(taskValue(run,task.position),task));
  assert.equal(taskValue(run,{...task.position,step:1}),undefined);
  assert.deepEqual(group(result,"entry").hits[0].match.position,{via:"value",field:"作品"});
  const passage=group(result,"source").hits[0];
  assert.equal(passage.match.term,"A-17/B");
  assert.equal(passage.digest,source.digest);
  assert.equal(passage.match.offset,"第二行\n🌱 北岸 ".length);
  assert.equal((await find("HIDDEN_")).groups.every(g=>!g.hits.length),true);
  assert.deepEqual(which(await find("风铃",{area:"run"}),"run"),[run.id]);
});

test("restrict records and tasks to an app and materials to its current links; archived apps require opt-in",async()=>{
  const inScope=material("内文",book), privateNote=material("单独资料",book+" PRIVATE_BODY");
  const first=create("旧稿",[inScope.id]), second=create("新稿");
  const a=visible(first), b=visible(second);
  const other=await saveRun(second);
  const result=await find(book,{app:first.id});
  assert.deepEqual(which(result,"entry"),[a.id]);
  assert.deepEqual(which(result,"source"),[inScope.id]);
  assert.deepEqual(which(result,"run"),[]);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_BODY|新稿/);
  const restricted=await find(book,{app:second.id});
  assert.deepEqual(which(restricted,"source"),[]);
  assert.deepEqual(which(restricted,"run"),[other.id]);
  assert.equal(group(restricted,"entry").count,2);
  assert.ok(which(restricted,"entry").includes(b.id));
  write(db=>setFlag(db,{...first,flag:"archived",value:true}));
  await assert.rejects(find(book,{app:first.id}),error=>error.status===409);
  assert.ok(!which(await find(book),"entry").includes(a.id));
  const archived=await find(book,{archived:true,app:first.id});
  assert.deepEqual(which(archived,"entry"),[a.id]);
  assert.equal(group(archived,"entry").hits[0].archived,true);
  assert.ok(which(await find(book),"source").includes(privateNote.id));
});

test("matching is literal, measured in UTF-16, with bounded context and no hidden fields",async()=>{
  const phrase=".*%_ [a+b] (x?) '";
  const text="HIDDEN_LEFT"+"🐳".repeat(62)+phrase+"🐳".repeat(62)+"HIDDEN_RIGHT";
  const app=create();
  const row=visible(app,"码头",text);
  visible(app,"干扰项","a+b x?");
  const result=await find(phrase,{area:"entry"});
  assert.equal(group(result,"entry").count,1);
  assert.deepEqual(which(result,"entry"),[row.id]);
  const {match}=result.groups[0].hits[0];
  assert.ok(matchesHere(text,match));
  assert.equal(match.position.via,"note");
  assert.equal(match.term,phrase);
  assert.doesNotMatch(JSON.stringify(result),/HIDDEN_|码头|干扰项/);
  assert.ok(match.before.length<=44 && match.after.length<=73);
  assert.doesNotMatch(match.before+match.after,/[\ud800-\udfff]/u);
  const emptyRun={app,inputs:{},attempts:[],revision:1,reason:phrase,event:phrase,sessionId:phrase};
  const m=matcher(phrase);
  assert.equal(m.run({...emptyRun,attempts:[{index:0,output:"",proofs:[{detail:phrase}],commandId:phrase}]}),undefined);
  assert.equal(m.app({revision:1,spec:{...ledger,steps:[{text:phrase}]}}),undefined);
  assert.equal(m.run({...emptyRun,inputs:{标题:phrase}}).position.via,"input");
  assert.equal(m.run({...emptyRun,attempts:[{index:2,error:phrase}]}).position.via,"error");
  assert.equal(matcher("字数").app(app).position.via,"description");
  assert.equal(matcher("状态").app(app).position.via,"column");
  assert.equal(matcher("码头").source({title:"码头",revision:1},"别处").position.via,"title");
});

test("large library previews match a full-text scan at UTF-16 offsets, including a partial last code point",async()=>{
  const whale="🌊";
  const body="江城"+whale.repeat(21600)+"雾堤"+"星".repeat(79)+"🌱"+
    " 码头 zz-77-ZZ 旧编号 彩旗 zZ-77-Aa 谢谢"+whale.repeat(61)+"\n完稿";
  const source=material("整理时间",body);
  for (const query of ["雾堤","🌱","星🌱","🌊雾","星星星","zz-77-aA","aA","-77-","🌊\n完稿","整理","未找到","江城"]) {
    const reference=matcher(query).source(source,body);
    const {hits,count}=group(await find(query,{area:"source"}),"source");
    assert.equal(count,reference ? 1:0,query);
    assert.deepEqual(hits[0]?.match,reference,query);
    if (reference) {
      assert.doesNotMatch(reference.before+reference.after,/[\ud800-\udfff\ufffd]/u);
      assert.ok(matchesHere(reference.position.via==="body"?body:source.title,reference));
    }
  }
});

function addRows(app,count) {
  write(db=>{
    const put=entryWriter(db,app);
    for (let i=count-1;i>=0;i--) {
      put({appId:app.id,id:"entry-"+String(i).padStart(5,"0"),created:1,updated:10,
        revision:1,values:input("批量"+i),note:""});
    }
  });
}

test("large and sparse grants share a rowid range without re-sorting remaining records after each yield",async()=>{
  const app=create(), other=create("另一册");
  const first=visible(app,"重现·最早");
  addRows(other,2150);
  const last=visible(app,"重现·最近");
  transact(db=>{
    for (const kind of ["app","entry","run","source"]) {
      const args=kind==="source" ? ["a","b","c"] : [app.id];
      const plan=db.prepare("EXPLAIN QUERY PLAN "+searchSlice(kind,args.length)).all(0,40000,...args);
      const lines=plan.map(r=>r.detail).join(" ");
      assert.doesNotMatch(lines,/USE TEMP B-TREE/);
      assert.match(lines,/rowid>\? AND rowid<\?/);
    }
  });
  const page=await find("重现",{app:app.id,area:"entry"});
  assert.deepEqual(which(page,"entry"),[last.id,first.id]);
  assert.deepEqual(which(await find("批量",{app:app.id,area:"entry"}),"entry"),[]);
  assert.equal(group(await find("批量",{app:other.id,area:"entry"}),"entry").count,2150);
});

test("newest first with stable, non-overlapping pages even for one import timestamp",async()=>{
  const app=create();
  addRows(app,47);
  const initial=group(await find("批量"),"entry");
  assert.equal(initial.count,47);
  assert.equal(initial.hits.length,4);
  const collected=[];
  let before;
  for (const remaining of [47,27,7]) {
    const part=group(await find("批量",{area:"entry",before}),"entry");
    assert.equal(part.count,remaining);
    assert.equal(part.hits.length,Math.min(remaining,20));
    collected.push(...part.hits.map(h=>h.id));
    const {id,updated}=part.hits.at(-1);
    before={id,updated};
  }
  assert.deepEqual(collected,Array.from({length:47},(_,i)=>"entry-"+String(i).padStart(5,"0")));
  assert.equal((await find("批量",{area:"entry",before})).groups[0].count,0);
});

test("an interrupted scan releases SQLite for edits, rechecks stale matches and detects a changed app grant",async()=>{
  const app=create();
  const first=visible(app,"隐藏的旧值");
  addRows(app,1100);
  const searching=find("隐藏的旧值",{area:"entry"});
  write(db=>editEntry(db,{...first,appRevision:1,values:input("最新")}));
  const result=await searching;
  assert.equal(result.changed,true);
  assert.equal(group(result,"entry").count,0);
  assert.doesNotMatch(JSON.stringify(result),/隐藏的旧值/);
  const restricted=find("批量",{area:"entry",app:app.id});
  write(db=>upsertApp(db,{...app,spec:{...app.spec,title:"已经变化"}}));
  await assert.rejects(restricted,error=>error.status===409);
  const stop=new AbortController();
  const cancelled=find("批量",{area:"entry"},stop.signal);
  stop.abort();
  await assert.rejects(cancelled,{name:"AbortError"});
  assert.equal(group(await find("最新"),"entry").count,1);
});

test("follow only the exact record and receipt, preserve edits, suppress orphan links",async()=>{
  const app=create(), second=create("别处");
  const task=await saveRun(app);
  const key=task.attempts[1].proofs.find(p=>p.label==="entry").detail;
  const open=(target=app,source=task.id)=>transact(db=>entryDetail(db,key,target.id,source));
  const original=open();
  assert.equal(original.version,1);
  assert.equal(original.row.values.预估稿费,"84");
  assert.equal(original.row.runId,task.id);
  visible(app);
  assert.throws(()=>open(second),error=>error.status===404);
  assert.throws(()=>open(app,randomUUID()),error=>error.status===404);
  write(db=>editEntry(db,{...original.row,values:input("新值"),appRevision:1}));
  const changed=open().row;
  assert.equal(changed.revision,2);
  assert.equal(changed.values.作品,"新值");
  write(db=>removeRun(db,task.id,task.revision));
  assert.equal(open().row.runId,undefined);
  assert.equal(open().missingRun,true);
  assert.equal(open().row.revision,changed.revision);
  write(db=>deleteEntry(db,changed));
  assert.throws(()=>open(),error=>error.status===404);
});

test("reject unbounded searches, invalid scopes and malformed cursors before scanning",async()=>{
  for (const [text,options] of [[""],["  "],["a".repeat(121)],["\ud83e"],["a",{app:"../.."}],
    ["x",{area:"commands"}],["x",{archived:"true"}],["x",{before:{updated:0,id:"e"}}],
    ["x",{area:"entry",before:{updated:3.5,id:"e"}}]]) {
    await assert.rejects(find(text,options),error=>error.status===400);
  }
  assert.equal(group(await find("🌄",{area:"source"}),"source").count,0);
});
