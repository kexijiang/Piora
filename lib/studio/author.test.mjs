import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { templates, fromConversation } = await jiti.import("./templates.ts");
const { moveStep, updateField } = await jiti.import("./author.ts");
const { parseInputs, parseSpec, parsePortable, portable } = await jiti.import("./validation.ts");
const { changes } = await jiti.import("./versions/compare.ts");
const { calculate, render } = await jiti.import("./template.ts");

test("all bilingual starter apps are valid portable definitions with the same operations", () => {
  const zh = templates("zh-CN"), en = templates("en");
  assert.equal(zh.length, 12);
  assert.equal(zh[11].icon,"story");
  assert.equal(en[11].title,"Short story tracker");
  assert.equal(new Set(zh.map(s=>s.icon)).size,zh.length);
  assert.deepEqual(zh.map(s=>s.icon),en.map(s=>s.icon));
  const example=readFileSync(new URL("../../docs/studio/examples/manuscript.piora.json",import.meta.url),"utf8");
  assert.deepEqual(JSON.parse(example),JSON.parse(portable(zh[11])));
  assert.deepEqual(zh[11].steps.map(s=>s.when),en[11].steps.map(s=>s.when));
  assert.equal(zh[10].fields[1].kind,"date");
  assert.equal(zh[10].icon,"calendar");
  assert.equal(zh[8].steps[1].when.value,"退修");
  assert.deepEqual(zh[9].steps.slice(0,2).map(s=>s.role),["主笔","审校"]);
  assert.deepEqual(zh.map(s => s.steps.map(t => t.kind)), en.map(s => s.steps.map(t => t.kind)));
  for (const spec of [...zh, ...en]) assert.deepEqual(parsePortable(JSON.parse(portable(spec))), spec);
  const run = { started: Date.now(), inputs: { 字数: "2250", 千字单价: "21.6" }, attempts: [] };
  assert.equal(calculate(render(zh[0].steps[0].text,run,() => [],true)), "48.6");
});

test("word counts and fees enforce distinct rules on input, import and defaults without rounding", () => {
  const ledger = templates("zh-CN").find(app => app.icon === "story");
  const form = { 篇名:"落雪", 交稿日:"2027-01-01", 目标字数:"8000", 现稿字数:"7600.00", 千字单价:"30.07" };
  const read = patch => parseInputs(ledger.fields,{...form,...patch});
  assert.deepEqual(read({}), {...form,进度:"写作中"});
  for (const count of ["0","-0.0",".0","43.","+100","9007199254740993.00"]) {
    assert.equal(read({现稿字数:count}).现稿字数, count);
  }
  for (const bad of ["-1","-0."+"0".repeat(350)+"2","9007199254740993.01","8.5"]) {
    for (const key of ["目标字数","现稿字数"]) assert.throws(()=>read({[key]:bad}), /must be/);
  }
  assert.throws(()=>read({千字单价:"-0.001"}), /千字单价 · must be zero or more/);
  assert.throws(()=>parseSpec(updateField(ledger, 2, {initial:"8.5"})), /must be an integer/);
  assert.throws(()=>parseSpec(updateField(ledger, 2, {whole:"false"})), /numeric rule/);
  assert.throws(()=>parseSpec(updateField(ledger, 0, {nonnegative:true})), /numeric rule/);
  const changed = parseSpec(updateField(ledger, 3, { whole: false, nonnegative: false }));
  const compare = spec=>({spec,binding:{}});
  assert.deepEqual(changes(compare(ledger),compare(changed)).map(c=>c.rows),[[
    {attribute:"whole",from:true,to:false},{attribute:"nonnegative",from:true,to:false},
  ]]);
  assert.equal(parseInputs(changed.fields,{...form,现稿字数:"-10.01"}).现稿字数,"-10.01");
  assert.equal(parseInputs([{name:"n",kind:"number",whole:true}],{n:"-5"}).n, "-5");
  const file = JSON.parse(portable(ledger));
  assert.equal(file.version,4);
  assert.deepEqual(parsePortable(file),ledger);
  for (const version of [1,2,3,5]) assert.throws(()=>parsePortable({...file,version}), /Unsupported/);
});

test("renaming or moving steps updates references and never silently retargets a deleted step", () => {
  const review = updateField(templates("zh-CN")[8],1,{name:"复核决定"});
  assert.equal(review.steps[1].when.slot,"复核决定");
  review.steps[3].when = {slot:"@2",op:"present"};
  assert.equal(moveStep(review.steps,1,0)[3].when.slot,"@1");
  assert.throws(() => parseSpec({...review,steps:moveStep(review.steps,1)}),/Unknown condition target/);
  const template = templates("zh-CN")[0];
  assert.equal(template.steps[0].column,"预估稿费");
  // Exercise a second consumer independent of the ledger's generated column.
  template.steps[1].text = "Record {{@1}}, on {{@date}}";
  const updated = updateField(template, 0, { name: "书名" });
  assert.ok(updated.steps[2].text.includes("{{书名}}"));
  assert.ok(template.steps[2].text.includes("{{作品}}"));
  const extra = { kind: "text", title: "Test", text: "No refs" };
  const steps = moveStep([...updated.steps,extra],3,0);
  assert.ok(steps[2].text.includes("{{@2}}"));
  assert.equal(steps[2].text,"Record {{@2}}, on {{@date}}");
  assert.ok(steps[3].text.includes("{{@2}}"));
  assert.ok(parseSpec({ ...updated, steps }));
  assert.throws(() => parseSpec({ ...updated, steps: moveStep(steps,1) }), /@missing/);
  assert.throws(() => parseSpec({ ...updated, steps: moveStep(steps,1,3) }), /@4/);
  assert.deepEqual(moveStep(steps,0),updated.steps);
});

test("manual conversation template uses the visible question as a value and excludes the answer", () => {
  const seed = { title: "Summarize", text: "{{@rows}} and {{other}}", reply: "Sensitive answer", sessionId: "example" };
  const app = fromConversation(seed, "en");
  assert.equal(app.fields[0].initial,seed.text);
  assert.doesNotMatch(portable(app), /Sensitive answer|example/);
  const run = { started: Date.now(), inputs: { Task: seed.text }, attempts: [] };
  assert.equal(render(app.steps[0].text,run,() => assert.fail("must not read rows")),seed.text);
});
