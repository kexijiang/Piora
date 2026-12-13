import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const home=mkdtempSync(join(tmpdir(),"studio-shared-day-"));
process.env.PI_CODING_AGENT_DIR=home;
const jiti=createJiti(import.meta.url);
const {write,read,transact}=await jiti.import("./database.ts");
const {upsertApp,setFlag,editEntry}=await jiti.import("./catalog.ts");
const {templates}=await jiti.import("./templates.ts");
const {setAgenda,agendaPage}=await jiti.import("./agenda.ts");
const {shiftDay}=await jiti.import("./calendar.ts");
const {localDate}=await jiti.import("./template.ts");
const {changeEntry,undoInfo}=await jiti.import("./changes.ts");
const {bindPhone,phoneCommand}=await jiti.import("./phone/access.ts");
const {agendaCommand}=await jiti.import("./phone/agenda.ts");
const {PhoneLink,parseGrant}=await jiti.import("./phone/server.ts");

const timestamp=new Date(2028,1,29,12).getTime();
test.beforeEach(t=>{process.env.PI_CODING_AGENT_DIR=join(home,randomUUID()); t.mock.method(Date,"now",()=>timestamp);});
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:4}));
const day=localDate(timestamp);
const config={date:"截止日期",title:"事项",status:"进度",done:"已完成"};
const setup=(app,agenda=config)=>write(db=>setAgenda(db,{appId:app.id,appRevision:app.revision,revision:app.agendaRevision??0,agenda}));
function create(name="手稿校对",agenda=config) {
  const spec=templates("zh-CN").find(s=>s.title==="事项清单");
  spec.title=name;
  spec.description="PRIVATE_DESCRIPTION";
  return setup(write(db=>upsertApp(db,{spec,binding:{project:"PRIVATE_PROJECT"}})),agenda);
}
const edit=(app,title,when=day,status="待办")=>write(db=>editEntry(db,{appId:app.id,appRevision:app.revision,
  values:{事项:title,截止日期:when,进度:status,备注:"PRIVATE_TEXT"},note:"PRIVATE_NOTE"}));
const grant=(app,agenda="view")=>({
  apps:[app].flat().map(({id,revision,agendaRevision})=>({id,revision,agendaRevision})),
  host:"127.0.0.1",language:"zh-CN",control:false,launch:false,agenda,
});
const bound=(app,agenda)=>bindPhone(parseGrant(grant(app,agenda)));
const runner={wake(){assert.fail("agenda operation woke the runner");},cancel(){assert.fail("agenda operation tried to stop a task");}};
const call=(link,action,more={})=>phoneCommand(link,{action,...more},runner);
const view=(link,pages)=>call(link,"overview",{pages});
const row=id=>transact(db=>read(db,"entries",id));
const denied={status:403},stale={status:409};

test("agenda mode scopes the counts, pages and fields and gives no task or edit authority by default",()=>{
  const app=create(),other=create("OTHER_LIST"),more=create("核对资料");
  for(let i=0;i<9;i++) edit(other,"EXCLUDED"+i);
  for(let i=0;i<7;i++) edit(app,"草稿"+i);
  edit(more,"交接清单",shiftDay(day,-1));
  edit(app,"周末",shiftDay(day,7));
  edit(app,"FUTURE",shiftDay(day,8));
  edit(app,"DONE",day,"已完成");
  const access=bound([app,more]);
  const first=view(access),second=view(access,{offset:999});
  assert.deepEqual(first.counts,{late:1,today:7,week:1});
  assert.equal(first.rows.length,6);
  assert.equal(second.rows.length,1);
  assert.equal(new Set([...first.rows,...second.rows].map(r=>r.title)).size,7);
  assert.equal(view(access,{period:"week"}).rows[0].title,"周末");
  assert.equal(view(access,{period:"late"}).rows[0].app,"核对资料");
  assert.doesNotMatch(JSON.stringify([first,second]),/EXCLUDED|PRIVATE|FUTURE|OTHER_LIST|DONE|appId|revision|permit|runs|steps|tools|备注/);
  assert.equal(transact(db=>agendaPage(db,Date.now())).counts.today,16);
  assert.throws(()=>transact(db=>agendaPage(db,Date.now(),day,0,[])));
  for(const action of ["complete","run","answer","resume","pause","cancel","undo"]) assert.throws(()=>call(access,action),denied);
  for(const key of ["control","launch","tools"]) assert.throws(()=>parseGrant({...grant(app),[key]:true}),denied);
  assert.throws(()=>parseGrant({...grant(app),agenda:"unknown"}));
  assert.throws(()=>view(access,{period:"all"}));
  assert.throws(()=>view(access,{offset:-1}));
  assert.ok(!("agendaSecret" in parseGrant({...grant(app,"complete"),agendaSecret:"untrusted"})));
});

test("mobile completion is bound to a projected row, day, version and pairing, undo restores only that row",()=>{
  const app=create(),other=create();
  const entry=edit(app,"校对批注",day,"进行中");
  const unlikely=edit(app,"超".repeat(160));
  const privateRow=edit(other,"未共享");
  const future=edit(app,"超出日期",shiftDay(day,8));
  const access=bound(app,"complete");
  const ticket=view(access).rows.find(r=>r.id===entry.id);
  assert.ok(ticket?.permit);
  const clipped=view(access).rows.find(r=>r.clipped);
  assert.equal(clipped.title.length,140);
  assert.equal(clipped.permit,undefined);
  const mark=(change={},link=access)=>call(link,"complete",{...ticket,...change});
  assert.throws(()=>mark({permit:"a"}),stale);
  assert.throws(()=>mark({id:privateRow.id}),stale);
  assert.throws(()=>mark({id:unlikely.id}),stale);
  assert.throws(()=>mark({id:future.id}),stale);
  assert.throws(()=>mark({appId:other.id}),denied);
  assert.throws(()=>mark({},bound(app,"complete")),stale);
  assert.throws(()=>write(db=>agendaCommand(db,access,[app],{...ticket,action:"complete"},Date.now()+86400000*2)),stale);
  assert.equal(row(entry.id).revision,entry.revision);
  const result=mark({title:"injected",field:"事项",status:"待办",done:"other",value:"other"});
  assert.ok(result.ok && result.undo);
  const changed=row(entry.id);
  assert.deepEqual(changed.values,{...entry.values,进度:"已完成"});
  assert.equal(changed.note,entry.note);
  assert.equal(row(privateRow.id).values.进度,"待办");
  assert.throws(()=>mark(),stale);
  assert.equal(view(access).counts.today,1);
  assert.equal(transact(db=>undoInfo(db,app.id)).type,"phone");
  const undo=(link)=>call(link,"undo",{appId:app.id,permit:result.undo});
  assert.throws(()=>undo(bound(app,"complete")),stale);
  assert.throws(()=>undo(bound(app)),denied);
  assert.equal(undo(access).ok,true);
  assert.deepEqual(row(entry.id).values,entry.values);
  assert.equal(view(access).counts.today,2);
  assert.throws(()=>undo(access),stale);
  assert.throws(()=>mark(),stale);
  assert.equal(row(entry.id).revision,entry.revision+2);
  assert.throws(()=>call(access,"run"),denied);
});

test("newer desktop changes, newly active entry rules and agenda changes cannot be bypassed",()=>{
  const app=create();
  const entry=edit(app,"初始标题");
  const access=bound(app,"complete");
  const ticket=view(access).rows[0];
  write(db=>changeEntry(db,"entry.save",{appId:app.id,id:entry.id,revision:entry.revision,appRevision:app.revision,
    values:{...entry.values,事项:"修改后的标题"},note:"PRIVATE_NOTE"}));
  assert.throws(()=>call(access,"complete",ticket),stale);
  const second=view(access).rows[0];
  const {undo}=call(access,"complete",second);
  const newer=write(db=>changeEntry(db,"entry.save",{appId:app.id,appRevision:app.revision,values:{...entry.values,事项:"更新"}}));
  assert.throws(()=>call(access,"undo",{appId:app.id,permit:undo}),stale);
  assert.equal(row(newer.id).values.事项,"更新");
  assert.equal(transact(db=>undoInfo(db,app.id)).type,"create");
  const next=view(access).rows[0];
  write(db=>db.prepare("INSERT INTO rules VALUES (?,?,1,?)").run(randomUUID(),randomUUID(),JSON.stringify({trigger:{kind:"entries",appId:app.id}})));
  assert.throws(()=>call(access,"complete",next),denied);
  assert.throws(()=>bound(app,"complete"),denied);
  const reader=bound(app);
  assert.equal(view(reader).counts.today,1);
  const changed=setup(app,{date:"截止日期"});
  assert.throws(()=>view(reader),denied);
  assert.throws(()=>bound(changed,"complete"),denied);
  const narrow=bound(changed);
  assert.equal(view(narrow).rows[0].title,"");
  assert.doesNotMatch(JSON.stringify(view(narrow)),/PRIVATE|更新|待办/);
  write(db=>setFlag(db,{id:changed.id,revision:changed.revision,flag:"archived",value:true}));
  assert.throws(()=>view(narrow),denied);
});

test("live phone server does not publish an agenda secret and invalidates on changed columns",async()=>{
  const app=create();
  edit(app,"写完章末");
  const link=new PhoneLink(grant(app,"complete"),runner);
  try {
    const {url,code}=await link.start();
    const send=async(data,token="")=>fetch(url+"link",{method:"POST",headers:{
      "Content-Type":"application/json",Origin:new URL(url).origin,Authorization:"Bearer "+token,
    },body:JSON.stringify(data),signal:AbortSignal.timeout(3000)});
    const {claim,challenge}=await (await send({action:"pair",code})).json();
    link.approve(challenge);
    const {token}=await (await send({action:"claim",claim})).json();
    const overview=await (await send({action:"overview"},token)).json();
    assert.equal(overview.rows[0].title,"写完章末");
    assert.equal(link.status().agenda,"complete");
    assert.doesNotMatch(JSON.stringify([overview,link.status()]),/agendaSecret|PRIVATE|steps/);
    assert.equal((await send({action:"run",appId:app.id},token)).status,403);
    setup(app,{date:"截止日期"});
    assert.equal(link.status().state,"off");
    await link.close();
    await assert.rejects(send({action:"complete",...overview.rows[0]},token));
  } finally { await link.close(); }
});
