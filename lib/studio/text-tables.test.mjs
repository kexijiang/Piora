import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root=mkdtempSync(join(tmpdir(),"piora-table-receipts-"));
process.env.PI_CODING_AGENT_DIR=root;
const jiti=createJiti(import.meta.url);
const { transact,write }=await jiti.import("./database.ts");
const { upsertApp,appList }=await jiti.import("./catalog.ts");
const { admit,claim,finish }=await jiti.import("./runs.ts");
const { entryPage }=await jiti.import("./entries.ts");
const { changeEntry,undoChange }=await jiti.import("./changes.ts");
const { removeRun }=await jiti.import("./retention.ts");
const { importEntries }=await jiti.import("./import-entries.ts");
const { createTable }=await jiti.import("./table-create.ts");
const { inferColumns,planRows }=await jiti.import("./table-design.ts");
const { parsePastedTable }=await jiti.import("./text-tables.ts");
const { mapRows,parseTable }=await jiti.import("./tabular.ts");
test.beforeEach(()=>{ process.env.PI_CODING_AGENT_DIR=join(root,randomUUID()); });
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:4}));

const markdown=[
  "# 安排", "事项 | 截止日期","---|---","**初校** | 2026-12-20","核对\\|时间线 | 2026-12-24",
  "", "~~~markdown","|不要导入|这行|","|---|---|","|a|b|","~~~","",
  "## 费用","|编号|单价|说明|","|:-|-:|:-:|","|0007|36|初审|","|0008|48|=calc()|","|0009|45|复审|",
].join("\n");
const create=()=>write(db=>upsertApp(db,{spec:{title:"答复",steps:[{kind:"report",title:"输出",text:"table"}]}}));
function complete(text=markdown){
  const app=create();
  return write(db=>{
    const r=admit(db,{appId:app.id,revision:1,key:randomUUID(),inputs:{}});
    claim(db,r.id,"owner");
    return finish(db,r.id,"owner",{output:text,proofs:[]});
  });
}
const trace=(run,table,selected)=>({runId:run.id,revision:run.revision,table,selected});
const read=(app,snapshot)=>transact(db=>entryPage(db,app.id,0,"",snapshot));
const preview=data=>transact(db=>importEntries(db,data,false));
const commit=data=>write(db=>importEntries(db,data,true));
const submit=data=>{
  const {token,snapshot}=preview(data);
  return {...data,token,snapshot,requestKey:randomUUID()};
};
const undo=app=>write(db=>undoChange(db,{appId:app.id,appRevision:1,key:entryPage(db,app.id,0).undo.key}));
const drop=r=>write(db=>removeRun(db,r.id,r.revision));

test("GFM cells reflect passive report layout, including escaped pipes, headings, formatting and irregular widths",()=>{
  const result=parsePastedTable(markdown,"markdown");
  assert.equal(result.length,2);
  assert.equal(result[0].title,"安排");
  assert.deepEqual(result[0].data.rows,[["初校","2026-12-20"],["核对|时间线","2026-12-24"]]);
  assert.equal(result[1].title,"费用");
  assert.deepEqual(result[1].data.rows[1],["0008","48","=calc()"]);
  assert.equal(parsePastedTable("Task|Due\n--|--\none | day","markdown")[0].data.rows[0][1],"day");
  const [ragged]=parsePastedTable("|A|B|\n|--|--|\n|1|\n|2|3|4|","markdown");
  assert.deepEqual(ragged.data.headers,["A","B",""]);
  assert.deepEqual(ragged.data.rows,[["1","",""],["2","3","4"]]);
  assert.ok(ragged.uneven);
  assert.throws(()=>parsePastedTable("~~~markdown\n"+markdown.split("~~~")[0]+"~~~","markdown"),/noTextTable/);
  assert.throws(()=>parsePastedTable("a".repeat(24001),"markdown"),/longMarkdownTable/);
  assert.throws(()=>parsePastedTable("a | b\nx | y","markdown"),/noTextTable/);
});

test("clipboard input honors spreadsheet quotes and embedded tabs. A malformed batch never shifts columns",()=>{
  const [tsv]=parsePastedTable('\uFEFF编号\t进度\t备注\r\n003\t进行中\t"甲\t乙\r\n丙"\r\n007\t完成\t"他说""好"""\r\n',"tsv");
  assert.deepEqual(tsv.data.rows,[["003","进行中","甲\t乙\r\n丙"],["007","完成",'他说"好"']]);
  assert.deepEqual(parsePastedTable('A,B\n"1,2",3',"csv")[0].data.rows,[["1,2","3"]]);
  assert.throws(()=>parsePastedTable("A\tB\nx\ny\tz","tsv"),/pasteColumns/);
  assert.throws(()=>parsePastedTable('A,B\n"test,3',"csv"),/Invalid CSV/);
  assert.throws(()=>parsePastedTable("a\tb\n" + "1\t2\n".repeat(2001),"tsv"),/2,000/);
  assert.throws(()=>parsePastedTable("A,B\nx,\0","csv"),/Invalid import/);
});

test("create from selected report rows, compare edits server-side, keep source order and preserve trace only locally",()=>{
  const run=complete();
  const {data}=parsePastedTable(markdown,"markdown")[1];
  const table={headers:data.headers,rows:[data.rows[0],["0009","46","复审"]]};
  const columns=inferColumns(table,true);
  columns[2].kind="note";
  const plan=planRows(table,columns);
  assert.deepEqual(plan.mapping,[0,1,2]);
  const payload={title:"费用明细",language:"zh-CN",...plan,trace:trace(run,2,[1,3]),requestKey:randomUUID()};
  const {token}=createTable(payload,false);
  assert.equal(transact(db=>appList(db)).length,1);
  assert.throws(()=>createTable({...payload,token,trace:trace(run,2,[1,2])},true),/mapping changed/);
  const app=createTable({...payload,token},true);
  const page=read(app);
  assert.deepEqual(page.rows.map(r=>r.values.编号),["0007","0009"]);
  assert.equal(page.totals[0].sum,82);
  assert.deepEqual(page.rows.map(r=>r.fromTable),[
    {runId:run.id,table:2,row:1},{runId:run.id,table:2,row:3,edited:true},
  ]);
  assert.ok(page.rows.every(r=>!r.runId));
  assert.ok(read(app,page.snapshot).rows.every(r=>!r.fromTable));
  const first=page.rows[0];
  write(db=>changeEntry(db,"entry.save",{appId:app.id,appRevision:1,id:first.id,revision:first.revision,values:first.values,note:"改动"}));
  assert.equal(read(app).rows.find(row=>row.id===first.id).fromTable.edited,true);
  undo(app);
  assert.equal(read(app).rows.find(row=>row.id===first.id).fromTable.edited,undefined);
  const before=read(app).snapshot;
  drop(run);
  assert.ok(read(app).rows.every(r=>!r.fromTable));
  assert.equal(read(app).snapshot,before);
  assert.equal(createTable({...payload,token},true).id,app.id);
});

test("append uses the real source after deduplication and a stable submission key across lost replies and undo",()=>{
  const run=complete();
  const app=write(db=>upsertApp(db,{spec:{title:"日程",fields:[
    {name:"日期",kind:"date",required:true},{name:"任务",kind:"text",required:true}],
    steps:[{kind:"record",title:"保存",text:""}]}}));
  const fields=app.spec.fields, mapping=[1,0,-1];
  const rows=mapRows(parsePastedTable(markdown,"markdown")[0].data,fields,mapping);
  const base={appId:app.id,appRevision:1,mapping,rows};
  const seed=submit({...base,rows:[{...rows[0],runId:run.id,fromTable:{runId:run.id,table:1,row:1}}]});
  commit(seed);
  assert.equal(read(app).rows[0].fromTable,undefined);
  const request=submit({...base,trace:trace(run,1,[1,2])});
  assert.throws(()=>commit({...request,includeDuplicates:true}),/mapping changed/);
  assert.equal(commit(request).count,1);
  assert.equal(commit(request).recovered,true);
  assert.equal(read(app).count,2);
  const saved=read(app).rows.find(row=>row.fromTable);
  assert.equal(saved.values.任务,"核对|时间线");
  assert.equal(saved.fromTable.row,2);
  write(db=>changeEntry(db,"entry.reschedule",{appId:app.id,appRevision:1,id:saved.id,revision:1,field:"日期",value:"2026-12-27"}));
  assert.ok(read(app).rows.find(row=>row.id===saved.id).fromTable.edited);
  undo(app);
  assert.equal(read(app).rows.find(row=>row.id===saved.id).fromTable.edited,undefined);
  const more=submit({...base,includeDuplicates:true});
  commit(more);
  assert.equal(read(app).count,4);
  undo(app);
  assert.equal(read(app).count,2);
  assert.equal(commit(more).recovered,true);
  assert.equal(read(app).count,2);
  assert.doesNotMatch(transact(db=>JSON.stringify(db.prepare("SELECT * FROM submissions").all())),/初校|时间线/);
});

test("missing, stale or reordered source claims are rejected without creating or modifying applications",()=>{
  const run=complete();
  const {data}=parsePastedTable(markdown,"markdown")[0];
  const base={title:"摘录",language:"en",requestKey:randomUUID(),...planRows(data,inferColumns(data,false)),trace:trace(run,1,[1,2])};
  for (const attempt of [
    {mapping:[0,2,-1]},{mapping:[]},{mapping:[-1,-1,-1]},
    {trace:trace(run,1,[2,1])},{trace:trace(run,1,[1,1])},{trace:trace(run,8,[1,2])},
    {trace:{...base.trace,revision:1}},{trace:{...base.trace,runId:"../bad"}},
  ]) assert.throws(()=>createTable({...base,...attempt},false));
  const {token}=createTable(base,false);
  drop(run);
  assert.throws(()=>createTable({...base,token},true),{status:404});
  assert.equal(transact(db=>appList(db)).length,1);
  assert.deepEqual(parseTable(JSON.stringify([{values:{A:"abc"},fromTable:{runId:"x",row:1},runId:"x"}]),"copy.json").rows,[["abc",""]]);
});
