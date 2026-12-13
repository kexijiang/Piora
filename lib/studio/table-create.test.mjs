import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import JSZip from "jszip";
import { tableWorkbook } from "../../scripts/studio/document-fixtures.mjs";

const root=mkdtempSync(join(tmpdir(),"piora-workbook-"));
process.env.PI_CODING_AGENT_DIR=root;
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));
const jiti=createJiti(import.meta.url);
const { transact,write }=await jiti.import("./database.ts");
const { appList }=await jiti.import("./catalog.ts");
const { entryPage }=await jiti.import("./entries.ts");
const { undoChange }=await jiti.import("./changes.ts");
const { createTable,sheetAction }=await jiti.import("./table-create.ts");
const { parseTable }=await jiti.import("./tabular.ts");
const { inferColumns,planRows }=await jiti.import("./table-design.ts");
const { excelText,worksheet }=await jiti.import("./workbook.ts");

for (const mac of [false,true]) test("visible workbook scope, sparse rows and formatted values in "+(mac?"1904":"1900")+" date system",async()=>{
  const buffer = await tableWorkbook(mac);
  const file = {content:buffer.toString("base64")};
  const cover = await sheetAction(file);
  assert.deepEqual(cover.sheets,["说明","校对进度"]);
  assert.ok(!cover.table);
  assert.match(cover.error,/between/);
  const {table,cached,missing,hidden} = await sheetAction({...file,sheet:1});
  assert.equal(hidden,true);
  assert.equal(cached,1);assert.equal(missing,1);
  assert.deepEqual(table.headers,["编号","书稿","状态","校对日期","页数","补充"]);
  assert.deepEqual(table.rows,[
    ["00013","澄江","待校","2026-11-18","120",""],
    ["00015","枫林","已校","","82",""],
  ]);
  const content=await excelText(buffer);
  assert.match(content,/校对进度/);
  assert.doesNotMatch(content,/PRIVATE|IGNORE|私人电话|旧稿|12\*10/);
  await assert.rejects(sheetAction({...file,sheet:2}));
  await assert.rejects(sheetAction({...file,sheet:-1}));
});

test("unresolved, external and hidden worksheets are not read as a fallback",async()=>{
  const zip = await JSZip.loadAsync(await tableWorkbook());
  zip.file("xl/_rels/workbook.xml.rels",'<Relationships><Relationship Id="main" TargetMode="External" Target="worksheets/sheet1.xml"/></Relationships>');
  const file = await zip.generateAsync({type:"nodebuffer"});
  await assert.rejects(worksheet(file),/No visible/);
  await assert.rejects(excelText(file),/No visible/);
});

test("local inference preserves duplicate headers, identifiers and multiline content without interpreting programs",()=>{
  const table=parseTable('编号,书名,书名,日期,内容,数量,条码,__proto__,@x\n0013,甲,乙,2026-05-12,"A\nB",7,9898989898989898,=calc(),x',"x.csv");
  const fields=inferColumns(table,true);
  assert.deepEqual(fields.map(f=>f.kind),["text","text","text","date","multiline","number","text","text","text"]);
  assert.equal(fields[2].name,"书名 2");
  assert.equal(fields[7].name,"列 8");
  assert.equal(fields[8].name,"x");
  const plan=planRows(table,fields);
  assert.equal(plan.rows[0].values["编号"],"0013");
  assert.equal(plan.rows[0].values["列 8"],"=calc()");
  fields[0].kind=fields[1].kind="note";
  assert.throws(()=>planRows(table,fields),/only one note/);
  fields[0].kind="ignore";
  assert.equal(planRows(table,fields).rows[0].note,"甲");
  assert.equal(planRows(table,fields).rows[0].values["编号"],undefined);
});

test("table preview does not save. Confirmation is atomic, scoped, undoable and idempotent",async()=>{
  const {table}=await worksheet(await tableWorkbook(),1);
  const columns=inferColumns(table,true);
  assert.deepEqual(columns.map(c=>c.kind),["text","text","choice","date","number","text"]);
  const base={title:"Table",language:"zh-CN",requestKey:randomUUID(),includeDuplicates:true,...planRows(table,columns),
    steps:[{kind:"agent",text:"not granted"}],binding:{project:"private"},sourceSession:"elsewhere"};
  const preview=createTable(base,false);
  assert.equal(preview.count,2);assert.equal(preview.invalid,0);
  const count=()=>transact(db=>appList(db).length);
  assert.equal(count(),0);
  assert.throws(()=>createTable({...base,title:"Stale",token:preview.token},true),{status:409});
  const broken={...base,rows:[base.rows[0],{values:{"页数":"bad"}}]};
  const issues=createTable(broken,false);
  assert.equal(issues.invalid,1);
  assert.throws(()=>createTable({...broken,token:issues.token},true),/Fix invalid/);
  assert.equal(count(),0,"neither an app nor partial rows may survive a failed commit");
  const payload={...base,token:preview.token};
  const app=createTable(payload,true);
  assert.deepEqual(app.spec.steps.map(s=>s.kind),["record"]);
  assert.equal(app.binding.project,undefined);
  assert.equal(app.binding.sourceSession,undefined);
  assert.equal(createTable(payload,true).id,app.id);
  assert.equal(count(),1);
  const data=()=>transact(db=>entryPage(db,app.id,0));
  const stored=data();
  assert.equal(stored.count,2);
  assert.equal(stored.totals[0].sum,202);
  assert.equal(stored.groups.length,2);
  assert.equal(stored.undo.type,"import");
  write(db=>undoChange(db,{appId:app.id,appRevision:1,key:stored.undo.key}));
  assert.equal(data().count,0);
  assert.equal(createTable(payload,true).id,app.id);
  assert.equal(data().count,0,"old replies must not undo the user's undo");
});

test("preserve exported Piora note and creation dates while proposing an editable form",()=>{
  const created=Date.now();
  const table=parseTable(JSON.stringify([{created,values:{Title:"A",Amount:"89"},note:"Original"}]),"ledger.json");
  const plan=planRows(table,inferColumns(table,false));
  assert.deepEqual(plan.fields,[{name:"Title",kind:"text"},{name:"Amount",kind:"number"}]);
  assert.equal(plan.rows[0].note,"Original");
  assert.equal(plan.rows[0].created,created);
});
