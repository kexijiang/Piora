import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";

const home=mkdtempSync(join(tmpdir(),"piora-versions-"));
const jiti=createJiti(import.meta.url);
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(home,randomUUID());});
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const { changes,effects,highlight,pausedBySave,sameRequest }=await jiti.import("./versions/compare.ts");
const { parseBinding,parseSpec }=await jiti.import("./validation.ts");
const { upsertApp,versions,editEntry }=await jiti.import("./catalog.ts");
const { read,write,transact }=await jiti.import("./database.ts");
const { setAgenda }=await jiti.import("./agenda.ts");
const { saveInsight }=await jiti.import("./insights.ts");
const { enableRule }=await jiti.import("./rules.ts");

const spec=parseSpec({title:"计划",fields:[
  {name:"事项",kind:"text"},{name:"日期",kind:"date"},
  {name:"进度",kind:"choice",initial:"未完成",choices:["未完成","已完成"]},
],steps:[{kind:"report",title:"查看",text:"{{事项}}"}]});
const binding=parseBinding({});
const current={spec,binding};
const save=payload=>write(db=>upsertApp(db,payload));

test("match fields by their real record keys and compare step positions even with duplicate titles",()=>{
  const before={spec:parseSpec({...spec,steps:[...spec.steps,...spec.steps]}),binding};
  const to={spec:parseSpec({...before.spec,
    fields:[spec.fields[1],{name:"其他",kind:"text"},{...spec.fields[2],choices:["已完成","未完成"]}],
    steps:[{kind:"report",title:"查看",text:"月底"},{kind:"report",title:"查看",text:"{{@1}}"}],
  }),binding};
  const changed=changes(before,to);
  assert.deepEqual(changed.map(part=>[part.name??part.index,part.operation]),[
    ["事项","remove"],["日期","change"],["进度","change"],["其他","add"],[0,"change"],[1,"change"],
  ]);
  assert.deepEqual(changed[1].rows,[{attribute:"position",from:2,to:1}]);
  assert.deepEqual(changed[2].rows.map(x=>x.attribute),["choices"]);
  assert.equal(changed[4].rows[0].to,"月底");
  assert.ok(!changes(before,structuredClone(before)).length);
});

test("include conditions, command order, bindings, budgets and removed role overrides without serializing unknown metadata",()=>{
  const prior=parseSpec({...spec,steps:[
    {kind:"agent",title:"校对",text:"校样",role:"编辑",checks:["npm test","git diff --check"]},
    {kind:"check",title:"附件",text:"note.md",contains:"初稿"},
    {kind:"record",title:"记录",text:"{{@1}}",when:{slot:"进度",op:"eq",value:"已完成"}},
  ]});
  const a={spec:prior,binding:parseBinding({project:"a",sources:["a"],model:"a",identity:"base",sourceSession:"abc",
    roles:[{name:"编辑",identity:"editor"}]}),entries:["PRIVATE_ROW"]};
  const b={spec:parseSpec({...prior,steps:[
    {...prior.steps[0],checks:["git diff --check","npm test"]},
    {...prior.steps[1],contains:"终稿"},
    {...prior.steps[2],when:{slot:"进度",op:"neq",value:"已完成"}},
  ]}),binding:{...parseBinding({budget:3,project:"b",sources:["b"],strategy:"context",language:"en"}),unknown:"PRIVATE_BINDING"}};
  const delta=changes(a,b);
  assert.deepEqual(delta.map(group=>group.part),["step","step","step","connection","role"]);
  assert.deepEqual(delta.slice(0,3).map(group=>group.rows.map(row=>row.attribute)),[["checks"],["contains"],["when"]]);
  assert.deepEqual(delta[3].rows.map(r=>r.attribute).sort(),
    ["budget","identity","language","model","project","sourceSession","sources","strategy"]);
  assert.equal(delta[4].operation,"remove");
  assert.doesNotMatch(JSON.stringify(delta),/PRIVATE/);
});

test("suggestions follow the exact request, including while the provider is responding",()=>{
  const request={...current,prompt:"调整"};
  assert.ok(sameRequest(request,structuredClone(request)));
  for (const next of [{spec:{...spec,title:"新"}},{binding:{...binding,budget:3}},{prompt:"改动"}]) {
    assert.equal(sameRequest(request,{...request,...next}),false);
  }
});

test("marked differences keep inserted text, whitespace, surrogate pairs and emoji clusters intact",()=>{
  for (const [a,b,left,right] of [
    ["月初","月末","初","末"],["保留","保 留",""," "],["当前表格","当前","表格",""],
    ["书🐳名","书🐟名","🐳","🐟"],["看👩‍💻稿","看👩‍🎨稿","👩‍💻","👩‍🎨"],["\na\n","\na\n","",""],
  ]) {
    const result=highlight(a,b);
    assert.deepEqual(result.map(p=>p.marked),[left,right]);
    assert.deepEqual(result.map(p=>p.before+p.marked+p.after),[a,b]);
  }
});

test("projected agenda and insight resets match a real save, without changing the historical row or v1",()=>{
  const initial=save(current);
  const opts={appId:initial.id,appRevision:1,revision:0};
  write(db=>setAgenda(db,{...opts,agenda:{date:"日期",title:"事项",status:"进度",done:"已完成"}}));
  const app=write(db=>saveInsight(db,{...opts,insight:{axis:"日期",measure:"",dimension:"进度",period:"month"}}));
  const row=write(db=>editEntry(db,{appId:app.id,appRevision:1,values:{日期:"2026-06-17",事项:"旧值",进度:"已完成"}}));
  const stored=()=>transact(db=>db.prepare("SELECT data FROM entries WHERE id=?").get(row.id).data);
  const frozen=stored();
  assert.equal(frozen,JSON.stringify(row));
  assert.deepEqual(JSON.parse(frozen).values,{日期:"2026-06-17",事项:"旧值",进度:"已完成"});
  assert.deepEqual(effects(app,spec),{agenda:false,insight:false,historical:[]});
  const next=parseSpec({...spec,fields:spec.fields.filter(field=>field.name!=="日期")});
  assert.deepEqual(effects(app,next),{agenda:true,insight:true,historical:["日期"]});
  const changed=save({...app,spec:next});
  assert.ok(!changed.agenda && !changed.insight);
  assert.equal(stored(),frozen);
  const [v2,v1]=transact(db=>versions(db,app.id));
  assert.deepEqual(v1.spec,spec);
  assert.deepEqual(v2.spec,next);
  const restored=save({...v1,revision:v2.revision});
  assert.equal(restored.revision,3);
  assert.ok(!restored.insight && !restored.agenda);
  assert.deepEqual(changes(restored,v1),[]);
  assert.equal(stored(),frozen);
});

test("pause warnings include other apps consuming results, but not entry watchers",async()=>{
  const a=save(current);
  const b=save({spec:{title:"收集",fields:[{name:"正文",kind:"multiline"}],steps:[{kind:"record",title:"保存",text:"{{正文}}"}]}});
  const enable=(app,trigger,name)=>enableRule({appId:app.id,appRevision:1,inputs:{},authorize:true,trigger,name});
  const rules=[
    await enable(a,{kind:"time",frequency:"daily",time:"10:20",timezone:"UTC"},"日报"),
    await enable(b,{kind:"completed",appId:a.id,sourceRevision:1,mode:"review",field:"正文"},"接到日报"),
    await enable(b,{kind:"entries",appId:a.id},"新增事项"),
  ];
  const warnings=pausedBySave(a.id,[...rules,{...rules[0],name:"旧规则",enabled:false}]);
  assert.deepEqual(warnings.map(rule=>rule.name),["日报","接到日报"]);
  save({...a,spec:{...a.spec,title:"重新发布"}});
  const after=transact(db=>rules.map(r=>read(db,"rules",r.id)));
  assert.deepEqual(after.map(rule=>rule.enabled),[false,false,true]);
  assert.deepEqual(warnings.map(rule=>rule.id),after.filter(rule=>!rule.enabled).map(rule=>rule.id));
});
