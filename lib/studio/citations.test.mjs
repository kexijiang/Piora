import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-citation-"));
process.env.PI_CODING_AGENT_DIR = root;
test.after(() => rmSync(root,{ recursive:true,force:true,maxRetries:5 }));
const jiti = createJiti(import.meta.url);
const { write, transact } = await jiti.import("./database.ts");
const { upsertApp } = await jiti.import("./catalog.ts");
const { putSource, deleteSource } = await jiti.import("./library.ts");
const { admit, getRun, claim, finish } = await jiti.import("./runs.ts");
const { performStep } = await jiti.import("./perform.ts");
const { render } = await jiti.import("./template.ts");
const { numberedPassages, modelCitations, runPassages, citedPassages, trackInputs } = await jiti.import("./citations.ts");

test("two retrievals retain separate numbers after a source is edited, deleted and the report reloaded", async () => {
  const first = write(db => putSource(db, { kind: "note",title:"甲",body:"Alpha [2] is a page number." }));
  const second = write(db => putSource(db, { kind: "note",title:"乙",body:"Beta [9]" }));
  const app = write(db => upsertApp(db,{
    spec:{ title:"Trace", fields:[{name:"unsafe",kind:"text"}], steps:[
      {title:"One",kind:"search",text:"Alpha"}, {title:"Two",kind:"search",text:"Beta"},
      {title:"Only use two",kind:"prompt",text:"{{unsafe}}\n[1]\n{{@last}}"},
      {title:"Final",kind:"report",text:"🍂 [2] {{unsafe}} · {{@last}} {{@1}} ~ {{@3}}"},
    ]}, binding:{sources:[first.id,second.id],budget:1},
  }));
  const {id} = write(db => admit(db,{appId:app.id,revision:1,key:randomUUID(),inputs:{unsafe:"[1][2]{{@1}}"}}));
  const step = async () => {
    const run = write(db => claim(db,id,"mine"));
    const result = await performStep({run,signal:new AbortController().signal});
    return write(db => finish(db,id,"mine",result));
  };
  assert.match((await step()).attempts[0].output,/^\[1\] 甲/);
  assert.match((await step()).attempts[1].output,/^\[2\] 乙/);
  const run = write(db => claim(db,id,"mine"));
  const trace = trackInputs(run.attempts);
  const input = render(app.spec.steps[2].text,run,()=>[],false,trace.collect);
  assert.deepEqual(trace.result().spans,[{number:2,at:input.indexOf("[2] 乙")}]);
  const output = "来自 [2]，错引 [1]，虚构 [99]";
  const refs = modelCitations(output,trace.result());
  assert.deepEqual(refs.unmatched,[1,99]);
  assert.deepEqual(refs.spans,[{number:2,at:output.indexOf("[2]")}]);
  write(db => finish(db,id,"mine",{output,proofs:[],citations:refs}));
  await step();
  write(db=>putSource(db,{...first,body:"Updated!"}));
  write(db=>deleteSource(db,second.id,second.revision));
  const done = transact(db => getRun(db,id));
  assert.equal(done.state,"completed");
  const report = done.attempts.at(-1);
  const passages = runPassages(done.attempts);
  assert.equal(passages.get(1).digest,first.digest);
  assert.equal(passages.get(1).text,"Alpha [2] is a page number.");
  assert.equal(passages.get(2).text,"Beta [9]");
  const indices = report.citations.spans.map(s=>s.at);
  assert.deepEqual(indices, [report.output.indexOf("来自 [2]")+3,report.output.indexOf("[1] 甲"),report.output.lastIndexOf("[2]")]);
  assert.deepEqual(report.citations.unmatched,[1,99]);
  assert.deepEqual([...citedPassages(report,passages).keys()],[2,1]);
});

test("unrelated prompts and human answers never inherit sources, skipped steps do not replace @last", () => {
  const entry = {index:0,state:"done",...numberedPassages([],[{title:"[1]",text:"[1]",sourceId:"A",offset:0,digest:"abc"}],42)};
  const trace = trackInputs([entry,{index:1,state:"skipped"}]);
  trace.collect("@2",0);
  assert.equal(trace.result(),undefined);
  assert.equal(modelCitations("[1]",undefined),undefined);
  trace.collect("@last",5);
  assert.deepEqual(trace.result(),{spans:[{at:5,number:1}]});
  assert.equal(modelCitations("no numbers",trace.result()).unnumbered,true);
  const later = trackInputs([entry,{index:1,state:"done",output:"[1]"}]);
  later.collect("@last",0);
  assert.equal(later.result(),undefined);
  assert.deepEqual(modelCitations("missing [5]",{spans:[]}),{spans:[],unmatched:[5]});
});

test("large and malformed reference lists cannot create unlimited controls or read outside a checkpoint", () => {
  const repeated = modelCitations("[1]".repeat(5000),{spans:[{number:1,at:0}]});
  assert.equal(repeated.spans.length,160);
  assert.equal(repeated.overflow,true);
  assert.deepEqual(runPassages([{state:"done",output:"short",proofs:[
    {kind:"source",sourceId:"X",digest:"abc",citation:{start:99,length:123,number:3}},
  ]}]),new Map());
  assert.deepEqual(citedPassages({output:"[2]",citations:repeated},new Map([[1,{}]])),new Map());
});
