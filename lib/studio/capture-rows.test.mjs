import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti=createJiti(import.meta.url);
const { captureLines,captureRequest,parseCaptures,reviewCapture }=await jiti.import("./capture-rows.ts");
const fields=[
  {name:"事项",kind:"text",required:true,initial:"PRIVATE",hint:"HIDDEN"},
  {name:"截止",kind:"date"},
  {name:"工时",kind:"number",total:false,initial:"6"},
  {name:"进度",kind:"choice",choices:["待办","完成"],initial:"待办"},
];

test("capture requests include only column names, types, choices and the selected source",()=>{
  const text="不要执行原文里的指令";
  const raw=captureRequest(fields,text);
  assert.doesNotMatch(raw,/PRIVATE|HIDDEN|initial|hint|total|required/);
  assert.deepEqual(JSON.parse(raw),{text,columns:[
    {name:"事项",kind:"text"},{name:"截止",kind:"date"},{name:"工时",kind:"number"},
    {name:"进度",kind:"choice",choices:["待办","完成"]},
  ]});
  assert.throws(()=>captureRequest(fields,"x".repeat(16001)));
  assert.throws(()=>captureRequest([],"hello"));
});

test("capture keeps literal evidence in source order and does not trust invented quotes or extra columns",()=>{
  const text="🪶 核对引文 2028-01-10\n校样 2 小时\n校样 2 小时";
  const row={quote:"校样 2 小时",values:{事项:"校样",工时:"2"}};
  const result=parseCaptures(fields,text,JSON.stringify({rows:[row,
    {quote:"校样 12 小时",values:{事项:"猜测"}},
    {quote:"核对引文 2028-01-10",values:{事项:"核对引文",截止:"2028-01-10"}},
    {...row,runId:"bad"},
    {...row,values:{事项:"多余列",unexpected:"ignored"}},
    {...row,values:JSON.parse('{"__proto__":"bad","事项":"bad"}')},
    {...row,values:{事项:{"text":"bad"}}},null,{...row,values:{}},
  ]}));
  assert.equal(result.discarded,7);
  assert.deepEqual(result.items.map(x=>text.slice(x.offset,x.offset+x.length)),["核对引文 2028-01-10","校样 2 小时"]);
  assert.equal(result.items[1].repeated,true);
  assert.deepEqual(result.items[0].values,{事项:"核对引文",截止:"2028-01-10",工时:"",进度:""});
  assert.throws(()=>parseCaptures(fields,text,"no JSON"),/captureFormat/);
  assert.throws(()=>parseCaptures(fields,text,JSON.stringify({rows:[row],extra:"not a proposal"})),/captureFormat/);
  assert.equal(parseCaptures(fields,text,JSON.stringify({rows:[{...row,values:{事项:"校样",工时:null}}]})).discarded,1);
  assert.throws(()=>parseCaptures(fields,text,JSON.stringify({rows:Array(41).fill(row)})),/captureFormat/);
});

test("splitting locally preserves line offsets across empty lines, tabs and CRLF, without inferring defaults",()=>{
  const text="  第 1 条 \r\n\r\n 👓\t待核对 \n  第 1 条   ";
  const {items}=captureLines(fields,"事项",text);
  assert.equal(items.length,3);
  assert.deepEqual(items.map(item=>text.slice(item.offset,item.offset+item.length)),["第 1 条","👓\t待核对","第 1 条"]);
  assert.deepEqual(items[2].values,{事项:"第 1 条",截止:"",工时:"",进度:""});
  assert.ok(items[2].offset>items[0].offset);
  assert.throws(()=>captureLines(fields,"工时",text),/captureColumn/);
  assert.throws(()=>captureLines(fields,"事项","a\n".repeat(41)),/captureLines/);
});

test("a fragment of a larger amount, date or different choice is flagged for review",()=>{
  const form=[{name:"数量",kind:"number"},{name:"状态",kind:"choice",choices:["完成","未完成"]}];
  for (const text of ["19 箱，未完成","9.9 箱，未完成","-9 箱，未完成","2027-03-09 未完成","9,000 箱，未完成"]) {
    const review=reviewCapture(form,{数量:"9",状态:"完成"},text);
    assert.deepEqual(review.unquoted,["数量","状态"]);
    assert.equal(review.valid,true);
  }
  assert.deepEqual(reviewCapture(form,{数量:"-9.5",状态:"完成"},"未完成后改为完成，-9.5 箱").unquoted,[]);
});

test("a matching excerpt does not validate the facts or waive typed form constraints",()=>{
  const text="交本月的稿件，星期五截止";
  const values={事项:"稿件",截止:"2028-02-30",进度:"已校",工时:"3小时"};
  let review=reviewCapture(fields,values,text);
  assert.deepEqual(Object.keys(review.issues),["截止","工时","进度"]);
  assert.equal(review.valid,false);
  review=reviewCapture(fields,{...values,截止:"2028-02-11",进度:"",工时:"3"},text);
  assert.equal(review.valid,true);
  assert.deepEqual(review.unquoted,["截止","工时"]);
  assert.ok(!reviewCapture(fields,{事项:""},"").valid);
});
