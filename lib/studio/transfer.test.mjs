import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptablePassword, lockTransfer, unlockTransfer, maxFileBytes } from "./transfer/envelope.ts";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const home=mkdtempSync(join(tmpdir(),"piora-transfer-"));
const fresh=()=>{ process.env.PI_CODING_AGENT_DIR=join(home,randomUUID()); };
fresh();
test.beforeEach(fresh);
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const {write, transact, read}=await jiti.import("./database.ts");
const {upsertApp,entries,entryWriter,editEntry,versions,setFlag}=await jiti.import("./catalog.ts");
const {agendaPage,setAgenda}=await jiti.import("./agenda.ts");
const {putSource,sourceText,search}=await jiti.import("./library.ts");
const {saveInsight}=await jiti.import("./insights.ts");
const {inventory}=await jiti.import("./transfer/inventory.ts");
const {takeCopy}=await jiti.import("./transfer/take.ts");
const {previewCopy}=await jiti.import("./transfer/parse.ts");
const {prepareCopies,writeCopies}=await jiti.import("./transfer/restore.ts");
const {removalImpact,removeApp}=await jiti.import("./retention.ts");

const now=new Date(2026,5,1,12).getTime();
function schedule(db) {
  const source=putSource(db,{title:"封底",body:"渡口的纸船",kind:"file",project:"private-location",path:"private-path"});
  const removed=putSource(db,{title:"未选资料",body:"do-not-export",kind:"note"});
  const binding={project:"private-project",sourceSession:"private-session",sources:[source.id,removed.id],
    model:"private-model",identity:"private-identity",language:"zh-CN",budget:7};
  const fields=[{kind:"text",name:"章节"},{kind:"date",name:"截止日"},{kind:"number",name:"字数",whole:true,nonnegative:true}];
  const spec={title:"交稿安排",fields:[...fields,{kind:"text",name:"原列"}],steps:[{kind:"record",title:"登记"}]};
  const first=upsertApp(db,{spec,binding});
  const row=editEntry(db,{appId:first.id,appRevision:1,values:{"章节":"初版","截止日":"2026-06-01","字数":"200","原列":"旧备注"},note:"纸船"});
  entryWriter(db,first)({...row,fromTable:{runId:"private-turn",row:1,table:1},runId:"private-run"});
  const current=upsertApp(db,{...first,binding:{...binding,sources:[source.id]},spec:{...spec,fields,
    steps:[{kind:"agent",title:"复核",text:"不要发送",checks:["npm run lint","git diff --check"]}]}});
  const second=upsertApp(db,{spec:{...spec,title:"明天记录"},binding:current.binding});
  setAgenda(db,{appId:current.id,appRevision:2,revision:0,agenda:{date:"截止日",title:"章节"}});
  saveInsight(db,{appId:current.id,appRevision:2,revision:0,insight:{period:"month",axis:"",dimension:"",measure:"字数",goal:"2000",onHome:true}});
  const directory=inventory(db);
  const apps=[current,second].map(a=>directory.find(item=>item.id===a.id));
  return {current,second,row,source,apps};
}

test("only selected definitions, prior fields and explicitly linked materials survive. Restore is inert and fresh",async()=>{
  const {current,second,row,source,apps}=write(schedule);
  const without=transact(db=>takeCopy(db,{apps},now));
  assert.deepEqual(without.notes,[]);
  assert.ok(!JSON.stringify(without).includes("渡口"));
  const copy=transact(db=>takeCopy(db,{apps,notes:true},now));
  const password="my personal backup";
  const unpacked=await unlockTransfer(await lockTransfer(copy,password),password);
  assert.deepEqual(unpacked,JSON.parse(JSON.stringify(copy)));
  for(const text of ["private-","do-not-export",source.id,current.id,second.id,row.id]) assert.ok(!JSON.stringify(copy).includes(text));
  const {preview}=previewCopy(unpacked);
  assert.deepEqual(preview.apps.map(a=>[a.versions,a.rows,a.materials,a.hidden,a.agenda,a.goal,a.tools]),
    [[2,1,[0],1,true,true,true],[1,0,[0],0,false,false,false]]);
  assert.equal(preview.notes.length,1);
  assert.ok(!JSON.stringify(preview).includes("旧备注"));
  const input={copy:unpacked,token:preview.token,selected:[0,1],notes:true,requestKey:randomUUID()};
  const plan=prepareCopies(input);
  const result=write(db=>writeCopies(db,plan,now));
  assert.equal(result.rows,1);
  assert.equal(result.notes,1);
  assert.equal(new Set([...result.ids,current.id,second.id]).size,4);
  const [one,two]=result.ids;
  const app=transact(db=>read(db,"apps",one));
  assert.equal(app.archived,true);
  assert.equal(app.restoredAt,now);
  assert.equal(app.revision,2);
  assert.deepEqual(app.spec.steps[0].checks,["npm run lint","git diff --check"]);
  assert.equal(app.insight.goal,"2000");
  assert.equal(app.agenda.date,"截止日");
  assert.equal(app.binding.budget,7);
  assert.equal(app.binding.project,undefined);
  assert.equal(app.binding.model,undefined);
  assert.equal(app.binding.sources.length,1);
  const key=app.binding.sources[0];
  assert.notEqual(key,source.id);
  assert.deepEqual(transact(db=>read(db,"apps",two)).binding.sources,[key]);
  const note=transact(db=>sourceText(db,key));
  assert.equal(note.kind,"note");
  assert.equal(note.project,undefined);
  assert.equal(transact(db=>search(db,"渡口",[key]))[0].text,"渡口的纸船");
  assert.deepEqual(transact(db=>versions(db,one)).map(v=>[v.revision,v.spec,v.updated]),
    transact(db=>versions(db,current.id)).map(v=>[v.revision,v.spec,v.updated]));
  const record=transact(db=>entries(db,one))[0];
  assert.notEqual(record.id,row.id);
  assert.equal(record.runId,undefined);
  assert.equal(record.fromTable,undefined);
  assert.equal(record.created,row.created);
  assert.equal(record.updated,row.updated);
  assert.equal(record.values["原列"],"旧备注");
  const count=transact(db=>read(db,"apps",one)).spec.fields.find(f=>f.name==="字数");
  assert.equal(count.whole,true);
  assert.equal(count.nonnegative,true);
  assert.equal(transact(db=>agendaPage(db,now,"today")).counts.today,1);
  assert.equal(transact(db=>db.prepare("SELECT count(*) AS n FROM rules").get().n),0);
  assert.equal(transact(db=>db.prepare("SELECT count(*) AS n FROM runs").get().n),0);
  assert.equal(transact(db=>entries(db,current.id))[0].runId,"private-run");

  assert.deepEqual(write(db=>writeCopies(db,prepareCopies(input))),{...result,recovered:true});
  assert.throws(()=>write(db=>writeCopies(db,prepareCopies({...input,notes:false}))),/copyChanged/);
  assert.equal(transact(inventory).length,4);
  write(db=>setFlag(db,{id:one,revision:2,flag:"archived",value:false}));
  assert.equal(transact(db=>agendaPage(db,now,"today")).counts.today,2);
  write(db=>removeApp(db,two,"明天记录",removalImpact(db,two).token));
  assert.throws(()=>write(db=>writeCopies(db,plan)),/requestRemoved/);
  assert.equal(transact(inventory).length,3);

  fresh();
  const subset=write(db=>writeCopies(db,prepareCopies({...input,selected:[1],notes:false})));
  assert.equal(subset.notes,0);
  assert.equal(subset.rows,0);
  assert.equal(transact(inventory).length,1);
  assert.deepEqual(transact(db=>read(db,"apps",subset.ids[0])).binding.sources,[]);
});

test("Studio data uses random per-file keys and nonces, with exact UTF-8 round trips and bounded password handling",async()=>{
  const password=" a local 密码 🏠 ";
  assert.equal(acceptablePassword(password),true);
  for(const bad of [" ","          ","short","a".repeat(257),"a".repeat(10)+"\ud800"]) {
    assert.equal(acceptablePassword(bad),false);
    await assert.rejects(()=>lockTransfer({},bad),/copyPassword/);
  }
  const original={title:"写作台账",note:"first-line\n\t文字".repeat(3000)};
  const one=await lockTransfer(original,password);
  const two=await lockTransfer(original,password);
  assert.match(one,/^PIORA-STUDIO-1\.[a-z0-9+/]+=*$/i);
  assert.equal(one.includes("写作台账"),false);
  assert.equal(one.includes(password),false);
  assert.notEqual(one.slice(15,36),two.slice(15,36));
  assert.notEqual(one.slice(37,52),two.slice(37,52));
  assert.deepEqual(await unlockTransfer(one,password),original);
  assert.deepEqual(await unlockTransfer(two,password),original);
  await assert.rejects(()=>unlockTransfer(one,password.trim()),/^Error: copyUnlock$/);
});

test("tampering with the format, KDF salt, nonce, ciphertext, tag or encoded length never reveals a partial backup",async()=>{
  const password="a second password";
  const file=await lockTransfer({secret:"only after authentication"},password);
  const flip=i=>file.slice(0,i)+(file[i]==="A"?"B":"A")+file.slice(i+1);
  for(const bad of [flip(1),flip(17),flip(43),flip(68),flip(file.length-6),file.slice(0,-4),file+"AAAA",
    file+"\n",file.slice(0,18)+"="+file.slice(19),"x".repeat(maxFileBytes+1)]) {
    await assert.rejects(()=>unlockTransfer(bad,password),/^Error: copyUnlock$/);
  }
});

test("an export cannot silently add a changed record, archive or a newer document since selection",()=>{
  const {current,apps,source}=write(schedule);
  const exportSelected=items=>transact(db=>takeCopy(db,{apps:items,notes:true},now));
  assert.throws(()=>exportSelected([apps[0],apps[0]]),/copySelect/);
  assert.throws(()=>exportSelected([]),/copySelect/);
  write(db=>editEntry(db,{appId:current.id,appRevision:2,values:{"章节":"第二章"}}));
  assert.throws(()=>exportSelected(apps),/copyChanged/);
  const next=transact(inventory);
  write(db=>putSource(db,{...source,body:"渡口已关闭"}));
  assert.throws(()=>exportSelected(next),/copyChanged/);
  const latest=transact(inventory);
  write(db=>setFlag(db,{id:current.id,flag:"archived",value:true,revision:2}));
  assert.throws(()=>exportSelected(latest),/copyChanged/);
  const currentList=transact(inventory);
  assert.equal(exportSelected(currentList).apps.length,2);
});

test("preview treats decrypted data as untrusted and a changed file is never committed",()=>{
  const {apps}=write(schedule);
  const copy=transact(db=>takeCopy(db,{apps,notes:true},now));
  const {preview}=previewCopy(copy);
  const invalid=[
    doc=>doc.version++,
    doc=>{doc.grants=["agent"];},
    doc=>{doc.apps[0].versions[0].spec.steps[0].kind="run-anything";},
    doc=>{doc.apps[0].versions[0].spec.steps[0].grant="all";},
    doc=>{doc.apps[0].versions[0].project="private";},
    doc=>{doc.apps[0].versions[0].materials=[99];},
    doc=>{doc.apps[0].rows[0].runId="forged";},
    doc=>{doc.apps[0].rows[0].updated=-9;},
    doc=>{doc.apps[0].rows[0].created=Number.MAX_SAFE_INTEGER;},
    doc=>{doc.apps[0].rows[0].values.constructor="x";},
    doc=>{doc.apps[0].rows[0].values.foreign="x";},
    doc=>{doc.apps[0].rows[0].values["原列"]="长".repeat(12001);},
    doc=>{doc.apps[0].agenda.date="wrong";},
    doc=>{doc.apps[0].insight.goal="-1";},
    doc=>{doc.apps[0].versions=[];},
    doc=>{doc.apps[0].versions[0].saved=1.5;},
    doc=>{doc.notes[0].fileDigest="anything";},
    doc=>{doc.notes.push({title:"unrelated",body:"never"});},
    doc=>{doc.notes[0].body="a".repeat(500_001);},
  ];
  for(const change of invalid) {
    const bad=structuredClone(copy);
    change(bad);
    assert.throws(()=>previewCopy(bad),/^StudioError: copyFile$/,String(change));
  }
  const submit=selected=>prepareCopies({copy,token:preview.token,selected,notes:true,requestKey:randomUUID()});
  assert.throws(()=>submit([]),/copySelect/);
  assert.throws(()=>submit([0,0]),/copySelect/);
  assert.throws(()=>submit([2]));
  copy.apps[0].rows[0].note="new content";
  assert.throws(()=>submit([0]),/copyChanged/);
  assert.equal(transact(inventory).length,2);
});

test("an interrupted multi-app restore rolls back its note index, apps, versions, calendars, records and receipt",()=>{
  const {apps}=write(schedule);
  const copy=transact(db=>takeCopy(db,{apps,notes:true},now));
  const plan=prepareCopies({copy,token:previewCopy(copy).preview.token,selected:[0,1],notes:true,requestKey:randomUUID()});
  fresh();
  write(db=>db.exec("CREATE TRIGGER interrupt BEFORE INSERT ON apps WHEN (SELECT count(*) FROM apps)>0 BEGIN SELECT RAISE(ABORT,'test interruption'); END;"));
  assert.throws(()=>write(db=>writeCopies(db,plan)),/test interruption/);
  transact(db=>{
    for(const table of ["sources","passages","passage_owners","apps","entries","versions","entry_days","agenda_due","submissions"]) {
      assert.equal(db.prepare("SELECT count(*) AS n FROM "+table).get().n,0,table);
    }
  });
  write(db=>db.exec("DROP TRIGGER interrupt"));
  assert.equal(write(db=>writeCopies(db,plan)).ids.length,2);
  assert.equal(transact(db=>db.prepare("PRAGMA integrity_check").get().integrity_check),"ok");
});

test("a selected app can move to a fresh profile without sharing any unselected materials",()=>{
  const {apps}=write(schedule);
  const extra=write(db=>putSource(db,{title:"另一份资料",body:"仅限第一份应用",kind:"note"}));
  const first=write(db=>{
    const current=read(db,"apps",apps[0].id);
    return upsertApp(db,{...current,binding:{...current.binding,sources:[extra.id]}});
  });
  const items=transact(inventory);
  const copy=transact(db=>takeCopy(db,{apps:[items.find(i=>i.id===first.id),items.find(i=>i.id===apps[1].id)],notes:true}));
  assert.deepEqual(copy.notes.map(n=>n.title),["另一份资料","封底"]);
  const {preview}=previewCopy(copy);
  assert.deepEqual(preview.apps.map(a=>a.materials),[[0],[1]]);
  fresh();
  const data={copy,token:preview.token,selected:[1],notes:true,requestKey:randomUUID()};
  const result=write(db=>writeCopies(db,prepareCopies(data),now));
  assert.equal(result.notes,1);
  assert.equal(transact(db=>db.prepare("SELECT count(*) n FROM sources").get().n),1);
  const id=result.ids[0];
  const app=write(db=>setFlag(db,{id,flag:"archived",value:false,revision:1}));
  const updated=write(db=>upsertApp(db,{...app,spec:{...app.spec,title:"我自己的副本"}}));
  assert.equal(updated.restoredAt,now);
  assert.equal(updated.binding.sources.length,1);
  assert.equal(transact(db=>sourceText(db,updated.binding.sources[0])).title,"封底");
});

test("bound app history, note references, total records and encrypted file bytes",async()=>{
  const {apps}=write(schedule);
  const copy=transact(db=>takeCopy(db,{apps,notes:true},now));
  for (const change of [
    value=>{value.apps[0].versions=Array(257).fill(value.apps[0].versions[0]);},
    value=>{value.apps=Array(65).fill(value.apps[0]);},
    value=>{value.apps[1].rows=Array(50000).fill(value.apps[0].rows[0]);},
    value=>{value.notes=Array(129).fill(value.notes[0]);},
    value=>{value.apps[0].versions[1].materials=[1];},
    value=>{value.apps[0].versions[1].spec.steps[0].checks=["npm run lint && echo done"];},
    value=>{value.apps[0].versions[1].spec.steps[0].checks=["npm run lint","npm run lint"];},
  ]) {
    const data=structuredClone(copy);
    change(data);
    assert.throws(()=>previewCopy(data),/copyFile|copySize/);
  }
  await assert.rejects(()=>lockTransfer({note:"纸".repeat(8*1024*1024)},"test backup pass"),/copySize/);
});
