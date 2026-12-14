import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate, render, calculatedValues } from "./template.ts";
import { matches } from "./conditions.ts";
import { parseInputs, parseSpec } from "./validation.ts";

const paid = "{{约定}} - {{定金}} - {{尾款}}";
const spec = parseSpec({
  title: "分笔收款",
  fields: ["约定","定金","尾款"].map(name=>({name,kind:"number",required:true})),
  steps: [{kind:"calculate",title:"算差额",text:paid,column:"差额"}],
});

test("split payments choose exactly one branch and can feed a later calculation", () => {
  for (const [约定,定金,尾款,value,path] of [
    ["199.99","100","99.99","0","eq"],
    ["0.3","0.1","0.2","0","eq"],
    ["35","34.98",".02","0","eq"],
    ["35","34.98","0.01","0.01","gt"],
    ["35","34.98","0.03","-0.01","lt"],
    ["0.000001","0.0000008","0.0000001","0.0000001","gt"],
    ["9007199254740993","9007199254740992","0","1","gt"],
  ]) {
    const inputs = parseInputs(spec.fields,{约定,定金,尾款});
    const run = {inputs,started:0,attempts:[]};
    const output = calculate(render(paid,run,()=>[],true));
    assert.equal(output,value);
    assert.equal(calculatedValues(spec,inputs).差额,value);
    assert.deepEqual(["gt","lt","eq"].filter(op=>matches({slot:"@1",op,value:"0"},output)),[path]);
    run.attempts.push({index:0,state:"done",output});
    assert.equal(calculate(render("{{@1}} * 1000 / 1000",run,()=>[],true)),value);
  }
});

test("fractions cancel before rounding and preserve plain decimal outputs", () => {
  for (const [formula,expected] of [
    ["-0","0"],["(.5 - -2.)*2","5"],["(5 / 7 + 2 / 7) - 1","0"],
    ["1 / -3 * 3","-1"],["1 / 3","0.33333333333333"],["1/6","0.16666666666667"],
    ["1/-300","-0.0033333333333333"],["0.000001/10","0.0000001"],
    ["1/65536","0.0000152587890625"],["(1 / 9) / (1 / 36)","4"],
    ["1000000000000000000000 + 0.00000001","1000000000000000000000.00000001"],
    ["0."+"0".repeat(497)+"1","0."+"0".repeat(497)+"1"],
  ]) assert.equal(calculate(formula),expected,formula);
});

test("literal grammar, finite range, output length and nesting limits are enforced independently", () => {
  for(const text of ["", ".", "1/0", "1/(0.3-0.2-0.1)", "1 / -0", "1e5", "0x20","1..2",
    "2(3)", "1 2", "1+", "foo", "99 / 0 + 1", "2 * alert(1)", "1".repeat(310),
    "1"+"0".repeat(308)+" * 10", "(".repeat(33)+"1"+")".repeat(33), "0.".padEnd(1001,"0")]) {
    assert.throws(()=>calculate(text),{name:"StudioError"},text);
  }
  assert.throws(()=>calculate("0."+"0".repeat(497)+"1 / 10"),/500 characters/);
  assert.throws(()=>calculate("-0."+"0".repeat(497)+"1"),/500 characters/);
  assert.throws(()=>render("{{amount}}",{inputs:{amount:"1+1"},attempts:[],started:0},()=>[],true));
});

test("ordering compares actual decimal strings, equality still compares trimmed text", () => {
  const check = (op,actual,value)=>matches({op,slot:"x",value},actual);
  assert.equal(check("gt","9007199254740993","9007199254740992"),true);
  assert.equal(check("lt","-9007199254740993","-9007199254740992"),true);
  assert.equal(check("lte","1.00000000000000000001","1"),false);
  assert.equal(check("gt","0."+"0".repeat(497)+"1","0"),true);
  assert.equal(check("gte"," .20 ","0.2"),true);
  assert.equal(check("eq"," .20 ","0.2"),false);
  for (const invalid of ["","1e3","1x","++1","Infinity","--1","0x12","1.2.3"]) {
    assert.equal(check("gte",invalid,"-1"),false);
  }
});
