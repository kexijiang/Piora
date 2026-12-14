import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync,existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const home=mkdtempSync(join(tmpdir(),"piora-trial-"));
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(home,randomUUID());});
test.after(()=>rmSync(home,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const { begin,simulate }=await jiti.import("./rehearsal/simulate.ts");
const { parseSpec,parseBinding }=await jiti.import("./validation.ts");
const { templates }=await jiti.import("./templates.ts");
const { databasePath,write,transact }=await jiti.import("./database.ts");
const { entries,upsertApp }=await jiti.import("./catalog.ts");
const { admit,claim,finish }=await jiti.import("./runs.ts");
const { performStep }=await jiti.import("./perform.ts");
const { localDate,projectRows }=await jiti.import("./template.ts");

const ledger=templates("zh-CN").find(s=>s.icon==="pen");
const inputs={作品:"小城",章节:"雨",字数:"2400",千字单价:"35"};
const earlier=new Date(2025,4,17,23,45).getTime();
const step=(kind,text,extra={})=>({kind,title:kind,text,...extra});
const recipe=(steps,fields=[])=>parseSpec({title:"例子",steps,fields});
const start=(spec,values={},binding={},event="")=>begin(spec,parseBinding(binding),values,event,earlier);
const sample=(...answers)=>new Map(answers);

test("a local trial uses the same arithmetic, clock, rendered text and row as a separately admitted run",async()=>{
  const draft=start(ledger,inputs);
  const trace=simulate(draft);
  assert.equal(existsSync(databasePath()),false);
  assert.deepEqual(trace,simulate(draft));
  assert.equal(trace.models,0);
  assert.equal(trace.records,1);
  assert.ok(trace.end);
  assert.equal(trace.lines[0].output,"84");
  assert.equal(trace.lines[1].row.note,"2025-05-17");
  assert.equal(trace.lines[1].row.values.预估稿费,"84");
  assert.equal(trace.lines[1].row.values.状态,"草稿");
  assert.equal(trace.lines[2].output,"小城 · 雨 已登记\n\n2400 字，预估稿费 84 元。");
  assert.deepEqual(trace.lines[2].fields,["作品","章节","字数","千字单价"]);
  const app=write(db=>upsertApp(db,{spec:ledger}));
  const {id}=write(db=>admit(db,{key:randomUUID(),appId:app.id,revision:1,inputs},"manual",undefined,earlier));
  for(const line of trace.lines) {
    const run=write(db=>claim(db,id,"mine"));
    const result=await performStep({run,signal:new AbortController().signal});
    assert.equal(result.output,line.output);
    write(db=>finish(db,id,"mine",result));
  }
  const [{values,note}]=transact(db=>entries(db,app.id));
  assert.deepEqual({values,note},trace.lines[1].row);
});

test("only earlier columns enter each record and only simulated rows enter the row slot, newest first",()=>{
  const spec=recipe([
    step("text","{{@rows}}"),step("calculate","{{价格}} * 2",{column:"前"}),
    step("record","第一条"),step("calculate","{{价格}} * 5",{column:"后"}),
    step("record","第二条"),step("prompt","按此总结 {{@rows}}"),
  ],[{name:"价格",kind:"number"}]);
  const trace=simulate(start(spec,{价格:"3.5"},{recent:{limit:20,fields:["价格","前","后"],note:true}}));
  assert.equal(trace.lines[0].output,"[]");
  const end=trace.lines.at(-1);
  assert.deepEqual(JSON.parse(end.input.slice("按此总结 ".length)),[
    {价格:"3.5",前:"7",后:"17.5","@note":"第二条"},{价格:"3.5",前:"7","@note":"第一条"},
  ]);
  assert.equal(trace.records,2);
  assert.equal(end.history,true);
  assert.equal(end.status,"ask");
  assert.equal(existsSync(databasePath()),false);
});

test("follow conditions and the last executed slot without including unused fields or a skipped prompt",()=>{
  const cond={when:{slot:"模式",op:"eq",value:"复核"}};
  const spec=recipe([
    step("text","{{说明}} · {{@event}}"),
    step("prompt","不应显示 {{备用}}",cond),
    step("record","{{@last}}+{{@2}}"),
    step("prompt","审阅 {{@3}}"),
    step("report","{{@last}} · {{@date}}"),
  ],["模式","说明","备用"].map(name=>({kind:"text",name})));
  const draft=start(spec,{模式:"直交",说明:"{{备用}}原文",备用:"PRIVATE_UNUSED"},{budget:1},"交稿");
  const trace=simulate(draft);
  assert.equal(trace.end,false);
  assert.deepEqual(trace.lines.map(line=>line.status),["calculated","skipped","calculated","ask"]);
  assert.deepEqual(trace.lines[1].condition,{actual:"直交",matched:false});
  assert.equal(trace.lines[2].output,"{{备用}}原文 · 交稿+");
  assert.equal(trace.lines[3].input,"审阅 {{备用}}原文 · 交稿+");
  assert.deepEqual(trace.lines[3].fields,["说明"]);
  assert.equal(trace.lines[3].event,true);
  assert.doesNotMatch(JSON.stringify(trace.lines.at(-1)),/PRIVATE_UNUSED/);
  assert.equal(trace.models,1);
  const end=simulate(draft,sample([3,"示例 {{备用}}"])).lines[4];
  assert.equal(end.output,"示例 {{备用}} · "+localDate(earlier));
  assert.deepEqual(end.examples,[4]);
  assert.deepEqual(end.fields,[]);
  assert.equal(existsSync(databasePath()),false);
});

test("no files, devices, agents or library actions. Every external result requires a sample and never creates evidence",()=>{
  const spec=recipe([
    step("check","sample.md",{contains:"{{标记}}"}),
    step("harmony","ID-{{标记}}"),step("search","{{@last}}"),step("agent","{{@1}} {{@2}} {{@last}}",{checks:["npm test"]}),
    step("confirm","检查示例 {{@4}}"),step("record","{{@last}}"),
  ],[{name:"标记",kind:"text"}]);
  const draft=start(spec,{标记:"OK"},{project:"NOT_OPENED",sources:["not-linked"]});
  const examples=new Map();
  for (let i=0;i<5;i++) {
    const t=simulate(draft,examples);
    assert.equal(t.end,false);
    assert.equal(t.records,0);
    assert.equal(t.lines.at(-1).status,"ask");
    assert.equal(t.lines.at(-1).index,i);
    assert.equal(t.lines[0].expected,"OK");
    if (i===3) assert.deepEqual(t.lines[i].examples,[1,2,3]);
    examples.set(i,"示例 "+i);
  }
  const end=simulate(draft,examples);
  assert.ok(end.end);
  assert.equal(end.lines.at(-1).row.note,"示例 4");
  assert.doesNotMatch(JSON.stringify(end),/proofs|attempts|verification|sessionId|runId|\bNOT_OPENED\b/);
  assert.equal(existsSync(databasePath()),false);
});

test("input checks, sample lengths, placeholder expansion and division errors stop before later changes",()=>{
  assert.throws(()=>start(ledger,{...inputs,字数:"3,000"}),/invalid number/);
  assert.throws(()=>start(ledger,{}),/required/);
  const invalid=recipe([step("calculate","20 / 0"),step("record","未写")]);
  const failed=simulate(start(invalid));
  assert.equal(failed.lines[0].status,"error");
  assert.match(failed.lines[0].error,/division/);
  assert.equal(failed.records,0);
  const prompt=recipe([step("confirm","{{标题}}"),step("record","{{@last}}")],[{name:"标题",kind:"text"}]);
  assert.equal(simulate(start(prompt)).lines[0].status,"error");
  for(const text of [""," ","x".repeat(4001)]) {
    const trial=simulate(start(prompt,{标题:"样例"}),sample([0,text]));
    assert.equal(trial.lines.length,1);
    assert.equal(trial.lines[0].status,"error");
    assert.equal(trial.records,0);
  }
  const overflow=simulate(start(recipe([step("search","词"),step("text","{{@1}}{{@1}}")])),sample([0,"甲".repeat(12001)]));
  assert.match(overflow.lines[1].error,/24,000/);
  assert.equal(overflow.end,false);
  assert.equal(existsSync(databasePath()),false);
});

test("an example cannot override a formula, skip real conditions, or bypass a model budget",()=>{
  const spec=recipe([
    step("calculate","2 + 3"),
    step("agent","{{@input}}",{when:{slot:"@last",op:"gte",value:"5"}}),
    step("prompt","{{@last}}"),step("record","end"),
  ],[{kind:"text",name:"题目"},{kind:"text",name:"重点"}]);
  const t=simulate(start(spec,{题目:"试读"},{budget:1}),sample([0,"-1"],[1,"第一轮"],[2,"第二轮"]));
  assert.deepEqual(t.lines.map(a=>a.status),["calculated","example","budget"]);
  assert.equal(t.lines[0].output,"5");
  assert.deepEqual(t.lines[1].fields,["题目","重点"]);
  assert.deepEqual(t.lines[1].condition,{actual:"5",matched:true});
  assert.equal(t.models,1);
  assert.equal(t.records,0);
  assert.equal(t.end,false);
  assert.equal(existsSync(databasePath()),false);
});

test("simulated recent rows use the same length cutoff for their text and inferred inputs",()=>{
  const spec=recipe([
    step("confirm","准备"),
    step("record","{{@event}} · "+"{{@1}}".repeat(4)),
    step("record","新行"),
    step("prompt","{{@rows}}"),
  ]);
  const trace=simulate(start(spec,{},{recent:{limit:20,fields:[],note:true}},"旧消息"),sample([0,"a".repeat(3998)]));
  const end=trace.lines.at(-1);
  assert.equal(end.input,'[{"@note":"新行"}]');
  assert.deepEqual(end.examples,[]);
  assert.equal(end.event,false);
  assert.equal(end.history,true);
  const row=note=>({values:{"title":"one"},note});
  const short=row('"\\\n第二条');
  const atLength=amount=>{
    const blank=[short,row("")];
    const initial=projectRows(blank);
    const data=[short,row("*".repeat(amount-initial.text.length))];
    return projectRows(data);
  };
  assert.equal(atLength(16000).count,2);
  assert.equal(atLength(16000).text.length,16000);
  assert.equal(atLength(16001).count,1);
  assert.equal(projectRows([row("字".repeat(20000)),short]).count,1);
  assert.throws(()=>projectRows([row("字".repeat(24000))]),/Row data is too long/);
});

test("preview traces fields and note samples copied indirectly via recent simulated rows",()=>{
  const fields=[{kind:"text",name:"书名"},{kind:"text",name:"审阅人"}];
  const spec=recipe([
    step("confirm","核对 {{书名}}"),
    step("record","{{@1}} · {{@event}}",{when:{slot:"@1",op:"eq",value:"可交"}}),
    step("text","{{@rows}}"),
    step("prompt","总结 {{@last}}"),
  ],fields);
  const trial=start(spec,{书名:"纸船",审阅人:"私人输入"},{recent:{limit:20,fields:["书名","审阅人"],note:true}},"投稿");
  const skipped=simulate(trial,sample([0,"暂缓"])).lines.at(-1);
  assert.equal(skipped.input,"总结 []");
  assert.deepEqual(skipped.fields,[]);
  assert.deepEqual(skipped.examples,[]);
  assert.equal(skipped.event,false);
  const live=simulate(trial,sample([0,"可交"])).lines.at(-1);
  assert.match(live.input,/私人输入/);
  assert.deepEqual(live.fields,["书名","审阅人"]);
  assert.deepEqual(live.examples,[1]);
  assert.equal(live.event,true);
  assert.equal(live.history,true);
});
