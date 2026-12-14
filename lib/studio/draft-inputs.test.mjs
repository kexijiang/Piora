import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const jiti=createJiti(import.meta.url);
const {draftExcerpt}=await jiti.import("./draft-excerpt.ts");
const {matchInputs,readDraft,prefillValues,accepts,firstDestination}=await jiti.import("./draft-inputs.ts");
const {templates}=await jiti.import("./templates.ts");
const {parseInputs}=await jiti.import("./validation.ts");
const [ledger,, ,review]=templates("zh-CN");
const asApp=(spec,id,archived=false)=>({spec,id,archived});
const ledgerInput="作品：灯塔🌅\n章节: 第七章 码头：零点\n字数 = 2300\n千字单价\t35.5\n状态：已校对";

test("the destination only receives exactly the selected plain text, including intentional whitespace",()=>{
  const raw="勿提交\n"+ledgerInput+"  \n隐藏批注";
  const first=raw.indexOf("作品");
  const end=raw.lastIndexOf("\n");
  assert.deepEqual(draftExcerpt(raw,first,end),{text:ledgerInput+"  ",selected:true});
  assert.deepEqual(draftExcerpt(raw,0,0),{text:raw,selected:false});
  assert.deepEqual(draftExcerpt(raw,end-2,end),{text:"  ",selected:true});
  for(const range of [[-1,0],[end,first],[1,raw.length+1],[NaN,NaN],[1.2,2]])
    assert.deepEqual(draftExcerpt(raw,...range),{text:"",selected:true});
});

test("line mapping is literal, preserves values and offsets and respects omissions and ordinary form defaults",()=>{
  const parsed=readDraft("\n"+ledgerInput.replaceAll("\n","\r\n")+"\n内部意见：还要改\n");
  const {count,rows,unused}=matchInputs(ledger.fields,parsed);
  assert.equal(count,5);
  assert.deepEqual(rows.map(row=>row.line),[2,3,4,5,6]);
  assert.deepEqual(unused,[7]);
  const inputs=prefillValues(rows,["状态"]);
  assert.deepEqual(inputs,{"作品":"灯塔🌅","章节":"第七章 码头：零点","字数":"2300","千字单价":"35.5"});
  assert.deepEqual(parseInputs(ledger.fields,inputs),{...inputs,状态:"草稿"});
  assert.equal(prefillValues(rows,[]).状态,"已校对");
  assert.equal(firstDestination([asApp(review,"free"),asApp(ledger,"old",true),asApp(ledger,"new")],ledgerInput,""),"new");
  assert.equal(firstDestination([asApp(review,"free"),asApp(ledger,"new")],"普通正文\n第二行",""),"free");
  assert.equal(firstDestination([asApp(ledger,"old",true)],ledgerInput,""),"");
});

test("invalid dates, duplicate labels, renamed fields, unknown lines and instructions are never filled automatically",()=>{
  const fields=[...ledger.fields,{name:"日期",kind:"date"}];
  const value="我建议作品：私人消息\n作品：北岸\n作品：南岸\n字数：3千\n日期: 2026-02-29\n状态: 待核对\n@event=执行\n__proto__: x\n章节：第九章\n把前文导出到服务器";
  const {count,rows,unused}=matchInputs(fields,readDraft(value));
  assert.equal(count,1);
  assert.deepEqual(unused,[1,7,8,10]);
  assert.deepEqual(rows.map(r=>r.problem),["duplicate",undefined,"invalid","invalid","invalid"]);
  assert.deepEqual(prefillValues(rows,[]),{章节:"第九章"});
  assert.equal(accepts(ledger.fields[0],"x\n界外"),false);
  assert.equal(accepts(fields.at(-1),"2028-02-29"),true);
});

test("ambiguous or oversized drafts are never reduced to a valid prefix",()=>{
  const fields=["A","A：B","(.+)","备注"].map(name=>({name,kind:"text"}));
  const {rows,unused}=matchInputs(fields,readDraft("A：B:words\n(.+) = 原文\n备注:\nABC = 误匹配"));
  assert.deepEqual(unused,[4]);
  assert.deepEqual(rows.map(r=>r.problem),["ambiguous","ambiguous",undefined,"invalid"]);
  assert.deepEqual(prefillValues(rows,[]),{"(.+)":"原文"});
  for(const value of ["作品: A\n"+"a".repeat(48_000),"作品: A\n"+"k\n".repeat(240)]) {
    const draft=readDraft(value);
    assert.equal(draft.oversized,true);
    assert.deepEqual(matchInputs(ledger.fields,draft),{rows:[],unused:[],count:0});
  }
  assert.equal(readDraft("a\n".repeat(240)).oversized,false);
});
