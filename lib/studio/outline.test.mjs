import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { templates } = await jiti.import("./templates.ts");
const { localSuggestions, outlineDraft, outlineExample } = await jiti.import("./outline.ts");
const { parseInputs, parseSpec } = await jiti.import("./validation.ts");
const { entryActivity } = await jiti.import("./entries.ts");

test("both examples yield an editable local record form with no default inputs, tools or bindings", () => {
  for (const lang of ["zh-CN", "en"]) {
    const draft = outlineDraft(outlineExample(lang === "zh-CN"),lang);
    assert.equal(draft.error,undefined);
    const spec = draft.spec;
    assert.deepEqual(parseSpec(spec),spec);
    assert.deepEqual(spec.steps.map(s=>[s.kind,s.text]),[["record",""]]);
    assert.deepEqual(spec.fields.map(f=>f.kind),["text","text","date","number","choice","multiline"]);
    assert.equal(spec.fields.filter(f=>f.required).length,1);
    assert.equal(spec.fields[0].required,true);
    assert.ok(spec.fields.every(f=>!f.initial));
    assert.deepEqual(spec.fields[4].choices,lang==="zh-CN" ? ["借出","已还"] : ["Out","Returned"]);
    assert.equal(spec.icon,"calendar");
    assert.throws(()=>parseInputs(spec.fields,{}),/required/);
  }
});

test("column inference leaves codes and phone numbers as text, treats rates separately and respects explicit options", () => {
  const { spec } = outlineDraft("交单\n 编号, 电话，交付日期、单价、数量,Payment status【未结 ／ 已结】、单价备注","zh-CN");
  assert.deepEqual(spec.fields.map(f=>f.name),["编号","电话","交付日期","单价","数量","Payment status","单价备注"]);
  assert.deepEqual(spec.fields.map(f=>f.kind),["text","text","date","number","number","choice","multiline"]);
  assert.equal(spec.fields[3].total,false);
  assert.equal(spec.fields[4].total,undefined);
  assert.equal(parseInputs(spec.fields,{编号:"00123",电话:"+041000","Payment status":"已结"}).编号,"00123");
  assert.equal(outlineDraft("Pricing: Cost[High/Low], Final price","en").spec.fields[0].kind,"choice");
  assert.equal(outlineDraft("Books: Phone number, ID, Product code, ISBN, order ID, update","en").spec.fields.every(f=>f.kind==="text"),true);
});

test("invalid or ambiguous columns are rejected as a whole and never dispatched as an instruction", () => {
  const rejected = ["", "name:", ":field", "name", "a: one,two\nthree,four", "a: one\t2", "A: status[]", "A: status[A]",
    "A: status[A/B/A]", "A: status[A/ ]", "A: status[[A/B]]", "A: name[ok/bad】", "A: a,a", "A: a, a ", "A: a,,c",
    "A: constructor","A: __proto__","A: @last","A: {{agent}}","A: field:wrong", "a\0: name","a: field[x/y\0]",
    "a".repeat(81)+": name","a: "+"y".repeat(41),"a: "+"x".repeat(6001),"a: a["+"y".repeat(121)+"/b]",
    "a: "+Array.from({length:25},(_,i)=>"field "+i).join(","),
    "a: a["+Array.from({length:41},(_,i)=>"item "+i).join("/")+"]"];
  for (const entry of rejected) {
    const plan=outlineDraft(entry,"en");
    assert.ok(plan.error && !plan.spec,entry.slice(0,100));
  }
  const literal = outlineDraft("agent: prompt, check, role, trigger, =SUM(A1)","en").spec;
  assert.deepEqual(literal.steps,[{title:"Save entry",kind:"record",text:""}]);
  assert.equal(literal.fields.at(-1).name,"=SUM(A1)");
  assert.equal(outlineDraft("a: "+Array.from({length:24},(_,i)=>"field "+i).join(","),"en").spec.fields.length,24);
});

test("quick access reads only counts, times and versions for up to six requested apps and updates after deletion", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE entries (app TEXT,updated INTEGER,data TEXT); CREATE INDEX entry_list ON entries(app,updated DESC)");
    db.exec("CREATE TABLE entry_sets (app TEXT,revision INTEGER); INSERT INTO entry_sets VALUES('one',7)");
    const add=db.prepare("INSERT INTO entries VALUES(?,?,?)");
    add.run("one",30,"secret 1");add.run("one",10,"secret 2");add.run("other",100,"secret 3");
    assert.deepEqual(JSON.parse(JSON.stringify(entryActivity(db,["one","new"]))),
      {one:{count:2,updated:30,snapshot:7},new:{count:0,updated:null,snapshot:0}});
    db.exec("UPDATE entry_sets SET revision=8");
    assert.deepEqual(entryActivity(db,["one"]).one,{count:2,updated:30,snapshot:8});
    db.exec("DELETE FROM entries WHERE updated=30");
    assert.equal(entryActivity(db,["one"]).one.updated,10);
    assert.throws(()=>entryActivity(db,[]));
    assert.throws(()=>entryActivity(db,["one","","two"]));
    assert.throws(()=>entryActivity(db,Array(7).fill("one")));
  } finally { db.close(); }
});

test("local keyword hints omit prompt contents and require only local steps",()=>{
  const items=templates("zh-CN");
  const initial=JSON.stringify(items);
  const hinted=localSuggestions(items,"统计每章字数和稿费，登记支出，别泄漏我的手稿");
  assert.deepEqual(hinted.map(item=>item.title),["写作台账","随手记账"]);
  assert.doesNotMatch(JSON.stringify(hinted),/别泄漏我的手稿/);
  assert.equal(localSuggestions(templates("en"),"My daily review")[0].title,"Daily review");
  assert.equal(localSuggestions(templates("en"),"A short story tracker")[0].title,"Short story tracker");
  assert.equal(localSuggestions(items,"帮我安排短篇交稿和补稿，计算稿费")[0].title,"短篇交稿簿");
  assert.equal(localSuggestions(items,"帮我生成待办日程")[0].title,"事项清单");
  assert.deepEqual(localSuggestions(items,"项目巡检"),[]);
  assert.deepEqual(localSuggestions([{icon:"pen",steps:[{kind:"agent"}]}],"字数"),[]);
  assert.equal(JSON.stringify(items),initial);
});
