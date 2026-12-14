import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { unified } from "unified";
import markdown from "remark-parse";
import gfm from "remark-gfm";

const home=mkdtempSync(join(tmpdir(),"piora-recap-"));
const jiti=createJiti(import.meta.url);
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(home,randomUUID());});
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const { workRecap }=await jiti.import("./recap/read.ts");
const { compose }=await jiti.import("./recap/compose.ts");
const { dayList }=await jiti.import("./recap/contracts.ts");
const { transact,write }=await jiti.import("./database.ts");
const { entryWriter,upsertApp,setFlag }=await jiti.import("./catalog.ts");
const { admit,claim,finish,control }=await jiti.import("./runs.ts");
const { removeRun }=await jiti.import("./retention.ts");

const read=params=>transact(db=>workRecap(db,new URLSearchParams({date:"2026-12-15",span:"week",...params})));
const make=(title="校样")=>write(db=>upsertApp(db,{binding:{},spec:{title,
  fields:[{name:"收件人",kind:"text"}],steps:[{kind:"record",title:"记录",text:"{{收件人}}"}]}}));
const monday=new Date(2026,11,14).getTime();
const privateText="PRIVATE_IN_CONTENT";
const create=(app,at=monday,ending="completed")=>write(db=>{
  const initial=admit(db,{appId:app.id,revision:1,key:randomUUID(),inputs:{"收件人":privateText}},"manual",undefined,at-3);
  if (ending==="queued") return initial;
  if (ending==="cancelled" || ending==="paused") return control(db,initial.id,1,ending==="paused"?"pause":"cancel","",at);
  const active=claim(db,initial.id,"worker",at-1);
  if (ending==="running") return active;
  const out=finish(db,initial.id,"worker",{output:privateText,error:ending==="failed"?privateText:undefined,
    wait:ending==="waiting",unknown:ending==="interrupted",proofs:[{kind:"local",label:privateText}]},at);
  assert.equal(out.state,ending);
  return out;
});
const en=(_,text)=>text;

test("one last status per retained task, one creation per retained record, Monday through Sunday",()=>{
  const app=make();
  const run=create(app);
  create(app,monday-1);
  const next=new Date(2026,11,21).getTime();
  create(app,next-1);
  create(app,next);
  for (const state of ["failed","waiting","interrupted","paused","running","queued","cancelled"]) create(app,monday+50,state);
  const report=read();
  assert.equal(report.days.length,7);
  assert.equal(report.days[0].day,"2026-12-14");
  assert.equal(report.days[6].day,"2026-12-20");
  assert.equal(report.days[6].counts.completed,1);
  assert.deepEqual(report.total,{completed:2,entries:2,review:4,cancelled:1,active:2});
  assert.deepEqual(report.total,report.apps[0].counts);
  const one=read({span:"day",date:"2026-12-14",id:app.id});
  assert.equal(one.detail.rows[0].id,run.id);
  assert.equal(one.total.entries,1);
  assert.equal(one.total.completed,1);
  for (const [bucket,keys] of Object.entries({review:["paused","failed","waiting","interrupted"],
    active:["queued","running"],cancelled:["cancelled"],completed:["completed","completed"]})) {
    const detail=read({id:app.id,bucket}).detail;
    assert.deepEqual(detail.rows.map(item=>item.state).sort(),keys.sort());
    assert.ok(!JSON.stringify(detail).includes(privateText));
  }
  write(db=>removeRun(db,run.id,run.revision));
  const after=read();
  assert.equal(after.total.completed,1);
  assert.equal(after.total.entries,2);
});

test("page hundreds of equally dated rows by stable id without parsing their contents into the response",()=>{
  const app=make();
  const entries=Array.from({length:1001},(_,index)=>({appId:app.id,id:"row-"+index,
    revision:2,created:index ? monday : monday-1,updated:monday+100,values:{收件人:privateText},note:privateText}));
  write(db=>{
    const save=entryWriter(db,app);
    entries.forEach(save);
  });
  const ids=[];
  for (let page=0;page<42;page++) {
    const summary=read({id:app.id,bucket:"entries",page});
    assert.equal(summary.total.entries,1000);
    assert.equal(summary.detail.more,page<41);
    assert.ok(!JSON.stringify(summary).includes(privateText));
    ids.push(...summary.detail.rows.map(item=>item.id));
  }
  assert.deepEqual(ids,entries.slice(1).map(row=>row.id).sort().reverse());
  assert.equal(read({date:"2026-12-13"}).total.entries,1);
});

test("same-title apps stay separate and an archived scope needs a new opt-in even through a direct link",()=>{
  const a=make(),b=make();
  create(a);
  create(b);
  create(b);
  assert.deepEqual(read().apps.map(app=>app.appId),[b.id,a.id]);
  assert.equal(read({id:a.id}).total.completed,1);
  write(db=>setFlag(db,{id:b.id,flag:"archived",value:true,revision:1}));
  assert.throws(()=>read({id:b.id}),{status:404});
  assert.equal(read().total.completed,1);
  assert.equal(read({archived:1}).total.completed,3);
  assert.equal(read({archived:1,id:b.id}).apps[0].archived,true);
  assert.equal(read({archived:1,id:b.id}).total.completed,2);
});

test("date changes, incorrect parameters and both daylight saving transitions",()=>{
  assert.deepEqual(dayList("2027-01-03","week").slice(-2),["2027-01-02","2027-01-03"]);
  for (const params of [{date:"2026-02-29"},{date:"0000-01-01"},{date:"2026-12-3"},{date:"2026-12-13T00:00Z"},
    {span:"year"},{bucket:"entries"},{archived:"true"},{page:"2"},{id:"app",bucket:"entries' OR 1"},{page:-1}]) {
    assert.throws(()=>read(params),{status:400});
  }
  const before=process.env.TZ,zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    process.env.TZ="America/New_York";
    const a=make();
    for (const [date,hours] of [["2026-03-08",23],["2026-11-01",25]]) {
      const start=new Date(date+"T00:00:00");
      const tomorrow=new Date(start);
      tomorrow.setDate(start.getDate()+1);
      assert.equal(tomorrow-start,hours*3600000);
      create(a,start.getTime()-1);
      create(a,start.getTime());
      create(a,tomorrow.getTime()-1);
      create(a,tomorrow.getTime());
      const report=read({date,span:"day",id:a.id});
      assert.equal(report.total.completed,2);
      assert.equal(report.total.entries,2);
      assert.deepEqual(report.detail.rows.map(row=>row.at),[tomorrow.getTime()-1,start.getTime()]);
    }
  } finally {
    // Windows keeps the previous offset after deleting TZ alone.
    process.env.TZ=before ?? zone;
    if (before==null) delete process.env.TZ;
    assert.equal(new Date(2026,11,14).getTime(),monday);
  }
});

test("export includes only chosen names and manual notes, even under GFM with hostile app titles",()=>{
  const marker=String.fromCharCode(96);
  const attack="![链接](https://example.org) <b>外部</b> "+marker.repeat(3)+" 冒名\u202e";
  const a=make(attack);
  create(a);
  const report=read({id:a.id});
  const output=compose(report,{names:false,progress:"校完 9 章\n还缺 1 章",next:"交稿"},en);
  assert.match(output,/Weekly recap · 2026-12-14 – 2026-12-20/);
  assert.match(output,/Completed 1/);
  assert.match(output,/- 校完 9 章\n- 还缺 1 章/);
  assert.ok(!output.includes(a.id));
  assert.ok(!output.includes(privateText));
  assert.ok(!output.includes("外部"));
  const full=compose(report,{names:true,progress:attack,next:"## 改标题\nwww.example.org\nhttps://example.org\n- [ ] 事项"},en);
  assert.ok(!full.includes(privateText));
  assert.ok(!full.includes("\u202e"));
  const tree=unified().use(markdown).use(gfm).parse(full);
  const nodes=[];
  const walk=n=>{ nodes.push(n); n.children?.forEach(walk); };
  walk(tree);
  assert.deepEqual(nodes.filter(n=>["link","image","html","code","definition","table"].includes(n.type)),[]);
  assert.equal(nodes.filter(n=>n.type==="heading").length,4);
  assert.deepEqual(nodes.filter(n=>n.type==="inlineCode").map(n=>n.value),[attack.slice(0,-1),"## 改标题","www.example.org","https://example.org","- [ ] 事项",attack.slice(0,-1)]);
});
