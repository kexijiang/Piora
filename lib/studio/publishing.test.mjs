import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import JSZip from "jszip";
import sax from "sax";

const root=mkdtempSync(join(tmpdir(),"studio-publish-"));
process.env.PI_CODING_AGENT_DIR=root;
const jiti=createJiti(import.meta.url);
const { write,transact }=await jiti.import("./database.ts");
const { upsertApp,editEntry }=await jiti.import("./catalog.ts");
const { entryRevision }=await jiti.import("./entries.ts");
const { admit,claim,finish }=await jiti.import("./runs.ts");
const { numberedPassages }=await jiti.import("./citations.ts");
const { layoutReport }=await jiti.import("./report.ts");
const { worksheet }=await jiti.import("./workbook.ts");
const { extractDocument }=await jiti.import("./documents.ts");
const { publish }=await jiti.import("./publishing/publish.ts");
const { workbookFile,cellValue }=await jiti.import("./publishing/excel.ts");
const { exportRequest,saveStudioExport }=await jiti.import("../../desktop/src/studio-io.ts");
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(root,randomUUID());});
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));

async function contents(buffer) {
  const zip=await JSZip.loadAsync(buffer,{checkCRC32:true});
  const xml={};
  for(const [name,part] of Object.entries(zip.files)) {
    assert.match(name,/\.(?:xml|rels)$/);
    xml[name]=await part.async("string");
    sax.parser(true,{xmlns:true}).write(xml[name]).close();
    assert.doesNotMatch(xml[name],/TargetMode\s*=\s*"External"|<f[ />]|<w:instrText|<!DOCTYPE|<!ENTITY|vbaProject/);
  }
  return xml;
}
const rich=["## 交付 [1]","","复核 **要点** 和 *明细* [1]。","",
  "1. 支持 ~~删改~~ 和 \x60代码\x60","2. 价格 10 < 20 & 30 > 5","",
  "> [1] 是提醒","","| 作品 | 进度 |","|--|--|","| 海风 | 0.5 |","",
  "![无外部请求](https://example.invalid/private-image)","",
  "<script>throw 'not allowed'</script>"].join("\n");
const spans=[{at:rich.indexOf("[1]。"),number:1}];
test("a passive layout handles lists, formatting and tables; only trusted offsets get citations",()=>{
  const result=layoutReport(rich,{spans});
  assert.equal(result.formatted,true);
  assert.deepEqual(result.detached,[]);
  const lines=result.blocks.flatMap(b=>b.spans||[]);
  assert.equal(lines.filter(l=>l.reference).length,1);
  assert.equal(lines.find(l=>l.reference).text,"[1]");
  assert.equal(lines.find(l=>l.bold).text,"要点");
  assert.equal(lines.find(l=>l.strike).text,"删改");
  assert.equal(lines.find(l=>l.mono).text,"代码");
  assert.deepEqual(result.blocks.filter(b=>b.marker).map(b=>b.marker),["1.","2."]);
  assert.equal(result.blocks.find(b=>b.type==="table").rows[1][1][0].text,"0.5");
  assert.equal(result.blocks.filter(b=>b.type==="quote").length,1);
  assert.match(lines.map(l=>l.text).join(""),/<script>throw/);
  const code="## 标题\n\n\x60[2]\x60";
  assert.deepEqual(layoutReport(code,{spans:[{at:code.indexOf("[2]"),number:2}]}).detached,[2]);
  assert.deepEqual(layoutReport("plain [3]",{spans:[{at:1,number:3}]}).blocks[0].spans,[{text:"plain [3]"}]);
  const deep="> ".repeat(60)+"a deep quote";
  assert.equal(layoutReport(deep).formatted,false);
  assert.equal(layoutReport(deep).blocks[0].spans[0].text,deep);
});

test("Word creates an inert linked report, without input data or sources by default",async()=>{
  const report=write(db=>{
    const app=upsertApp(db,{spec:{title:"秋日 & 人物",fields:[{name:"notes",kind:"text"}],steps:[
      {kind:"text",title:"First",text:"fixture"},{kind:"report",title:"Result",text:"fixture"}]}});
    const task=admit(db,{appId:app.id,key:randomUUID(),inputs:{notes:"PRIVATE_FIELDS"},revision:1});
    claim(db,task.id,"a");
    const result=numberedPassages([],[
      {title:"Source <1>",sourceId:"private-id",digest:"a".repeat(64),offset:50,text:"原始出处未公开"},
      {title:"Unreferenced",sourceId:"hidden",digest:"b".repeat(64),offset:20,text:"NEVER_INCLUDE"},
    ],Date.now());
    finish(db,task.id,"a",result);
    claim(db,task.id,"b");
    return finish(db,task.id,"b",{output:rich,proofs:[],citations:{spans,unmatched:[99]}});
  });
  const input={format:"docx",id:report.id,revision:report.revision,language:"zh-CN"};
  await assert.rejects(publish({...input,revision:1}),{status:409});
  const simple=await publish(input);
  assert.match(simple.mime,/wordprocessingml\.document$/);
  const visible=(await contents(simple.file))["word/document.xml"];
  assert.doesNotMatch(visible,/原始出处|private-id|PRIVATE_FIELDS|NEVER_INCLUDE|<w:hyperlink|<script>/);
  assert.match(visible,/以下编号.*99/);
  assert.match(visible,/&lt;script&gt;/);
  assert.equal(visible.match(/<w:gridCol /g).length,2);
  assert.match(visible,/w:tblHeader/);
  assert.match(visible, /<w:tblCellMar>.*<w:left w:w="130".*<w:right w:w="130".*<\/w:tblCellMar>/);
  assert.match(visible, /<w:vAlign w:val="center"/);
  assert.match(visible, /<w:cantSplit\/><w:tblHeader\/>/);
  const annotated=await publish({...input,includeSources:true});
  const body=(await contents(annotated.file))["word/document.xml"];
  assert.equal(body.match(/<w:hyperlink w:anchor="piora_ref_1">/g).length,1);
  assert.match(body,/w:bookmarkStart w:id="1" w:name="piora_ref_1"/);
  assert.doesNotMatch(body,/PRIVATE_FIELDS|NEVER_INCLUDE|private-id/);
  assert.match(body,/原始出处未公开/);
  const read=await extractDocument("report.docx",annotated.file);
  for (const term of ["秋日 & 人物","交付","海风","原始出处未公开","价格 10 < 20 & 30 > 5"]) assert.ok(read.includes(term),term);
});

test("Excel exports all filtered pages, keeps long identifiers as text, shows totals, and never creates formulas",async()=>{
  const app=write(db=>upsertApp(db,{spec:{title:"Sheet",fields:[
    {name:"编号",kind:"text"},{name:"类别",kind:"choice",choices:["纸质","电子"]},
    {name:"金额",kind:"number"},{name:"长数字",kind:"number"},
  ],steps:[{kind:"record",title:"Save",text:""}]}}));
  const add=(db,i)=>editEntry(db,{appId:app.id,appRevision:1,values:{
    编号:String(i).padStart(7,"0"),类别:i%2 ? "电子" : "纸质",金额:"4.50",长数字:"12345678901234567",
  },note:i%2 ? "DO_NOT_EXPORT" : "=1+2 & <tag>\n_x0041_"});
  write(db=>{for(let i=0;i<241;i++) add(db,i);});
  const input={format:"xlsx",id:app.id,revision:1,language:"zh-CN",snapshot:transact(db=>entryRevision(db,app.id)),
    count:121,params:new URLSearchParams({group:"类别",choice:"纸质",order:"new"}).toString()};
  const result=await publish(input);
  assert.match(result.mime,/spreadsheetml\.sheet$/);
  const parts=await contents(result.file);
  const first=parts["xl/worksheets/sheet1.xml"];
  for (const tab of [first, parts["xl/worksheets/sheet2.xml"]]) {
    assert.match(tab, /<pageSetUpPr fitToPage="1"/);
    assert.match(tab, /<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/);
    assert.match(tab, /<oddFooter>.*&amp;P \/ &amp;N/);
  }
  assert.equal(parts["xl/workbook.xml"].match(/_xlnm\.Print_Titles/g).length, 2);
  assert.match(parts["xl/workbook.xml"], /&apos;记录&apos;!\$1:\$1/);
  assert.match(first,/state="frozen"/);
  assert.match(first,/autoFilter ref="A1:G122"/);
  assert.match(first,/<c r="D2" s="3" t="n"><v>4\.5<\/v>/);
  assert.match(first,/<c r="D3" s="4" t="n"><v>4\.5<\/v>/);
  assert.equal(parts["xl/styles.xml"].match(/horizontal="right" indent="1"/g).length,2);
  assert.match(first,/<c r="E2" s="0" t="inlineStr"><is><t xml:space="preserve">12345678901234567/);
  assert.match(first,/<c r="F2" s="0" t="inlineStr"><is><t xml:space="preserve">=1\+2/);
  assert.doesNotMatch(first,/DO_NOT_EXPORT/);
  assert.match(parts["xl/worksheets/sheet2.xml"],/<v>544\.5<\/v>/);
  const file=await worksheet(result.file);
  assert.deepEqual(file.sheets,["记录","汇总"]);
  assert.equal(file.table.rows.length,121);
  assert.equal(file.table.rows[0][5],"=1+2 & <tag>\n_x0041_");
  assert.ok(file.table.rows.some(row=>row[1]==="0000000"));
  const path=join(root,"表格.xlsx");
  await saveStudioExport(path,{extension:"xlsx",text:result.file});
  assert.deepEqual(readFileSync(path),result.file);
  await assert.rejects(publish({...input,count:120}),{status:409});
  write(db=>add(db,300));
  await assert.rejects(publish(input),{status:409});
});

test("small Excel numbers return as form decimals while text and long identifiers keep their spelling",async()=>{
  const header=["Small","Code","Large","Rate","Exact"];
  const row=[cellValue("0.0000001",true),cellValue("1e-7",false),3.01e22,-4.56e-12,cellValue("9007199254740993",true)];
  const file=await workbookFile("Results",header,[row],header.map(()=>24),[["Total",1,""]],false);
  const xml=(await contents(file))["xl/worksheets/sheet1.xml"];
  assert.match(xml,/<c r="A2" s="3" t="n"><v>1e-7<\/v>/);
  assert.match(xml,/<c r="B2" s="0" t="inlineStr">/);
  const {table}=await worksheet(file);
  assert.deepEqual(table.rows,[["0.0000001","1e-7","30100000000000000000000","-0.00000000000456","9007199254740993"]]);
});

test("wide spreadsheets retain readable page widths, wrapped CJK headers and every column",async()=>{
  const header=Array.from({length:24},(_,i)=>i===0 ? "长标题".repeat(12) : "Column "+i);
  const values=header.map((_,i)=>"长".repeat(60)+i);
  const parts=await contents(await workbookFile("Results",header,[values],header.map(()=>52),[["Sum",24,""]],false));
  const first=parts["xl/worksheets/sheet1.xml"];
  assert.match(first,/<row r="1" ht="45" customHeight="1">/);
  assert.match(first,/<pageSetup .*fitToWidth="6" fitToHeight="0"/);
  assert.match(first,/<autoFilter ref="A1:X2"/);
  assert.match(first,/<c r="X2".*长{60}23<\/t>/);
  assert.match(parts["xl/worksheets/sheet2.xml"],/fitToWidth="1" fitToHeight="0"/);
  assert.match(parts["xl/workbook.xml"], /&apos;Results&apos;!\$1:\$1/);
  assert.match(parts["xl/workbook.xml"], /&apos;Summary&apos;!\$1:\$1/);
});

test("native Office export rejects binary injection, forged extensions and alternate targets",()=>{
  const office={format:"docx",id:randomUUID(),revision:3,language:"en",includeSources:false};
  assert.throws(()=>exportRequest({name:"bad.docx",text:"macro"}));
  assert.throws(()=>exportRequest({name:"bad.docx",text:"other",office}));
  assert.throws(()=>exportRequest({name:"bad.xlsx",office}));
  assert.throws(()=>exportRequest({name:"bad.cmd",office:{...office,format:"cmd"}}));
  assert.throws(()=>exportRequest({name:"bad.docx",office:{...office,id:"../file"}}));
  const parsed=exportRequest({name:"safe.docx",office:{...office,action:"remove",xml:"ignore",url:"https://example.invalid"}});
  assert.deepEqual(parsed.office,office);
});
