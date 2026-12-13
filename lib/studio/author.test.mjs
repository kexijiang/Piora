import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { templates, fromConversation } = await jiti.import("./templates.ts");
const { moveStep, updateField } = await jiti.import("./author.ts");
const { parseSpec, parsePortable, portable } = await jiti.import("./validation.ts");
const { calculate, render } = await jiti.import("./template.ts");

test("all bilingual starter apps are valid portable definitions with the same operations", () => {
  const zh = templates("zh-CN"), en = templates("en");
  assert.equal(zh.length, 11);
  assert.equal(zh[10].fields[1].kind,"date");
  assert.equal(zh[10].icon,"calendar");
  assert.equal(zh[8].steps[1].when.value,"退修");
  assert.deepEqual(zh[9].steps.slice(0,2).map(s=>s.role),["主笔","审校"]);
  assert.deepEqual(zh.map(s => s.steps.map(t => t.kind)), en.map(s => s.steps.map(t => t.kind)));
  for (const spec of [...zh, ...en]) assert.deepEqual(parsePortable(JSON.parse(portable(spec))), spec);
  const run = { started: Date.now(), inputs: { 字数: "2250", 千字单价: "21.6" }, attempts: [] };
  assert.equal(calculate(render(zh[0].steps[0].text,run,() => [],true)), "48.6");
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
