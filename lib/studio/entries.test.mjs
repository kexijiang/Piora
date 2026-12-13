import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const jiti = createJiti(import.meta.url);
const root = mkdtempSync(join(tmpdir(),"studio-entries-"));
process.env.PI_CODING_AGENT_DIR = root;
const { write, transact, databasePath } = await jiti.import("./database.ts");
const { upsertApp, editEntry, deleteEntry, setFlag } = await jiti.import("./catalog.ts");
const { templates } = await jiti.import("./templates.ts");
const { entryCSV, csvCell } = await jiti.import("./export.ts");
const { entryPage } = await jiti.import("./entries.ts");
const { admit, claim, finish, getRun, recentRuns } = await jiti.import("./runs.ts");
const { performStep } = await jiti.import("./perform.ts");
const { parseSpec } = await jiti.import("./validation.ts");

test.beforeEach(() => { process.env.PI_CODING_AGENT_DIR = join(root,randomUUID()); });
test.after(() => rmSync(root,{ recursive:true,force:true,maxRetries:5 }));
const create = () => write(db => upsertApp(db,{ spec:templates("zh-CN")[0] }));
const input = (book,words) => ({ 作品:book,章节:"渡口",字数:String(words),千字单价:"35",状态:"草稿" });

test("an executed calculation is a numeric column, edited entries recompute, history is immutable",async () => {
  const app = create();
  const values = input("山海来信",2400);
  let run = write(db => admit(db,{ appId:app.id,revision:app.revision,inputs:values,key:randomUUID() }));
  for (let i=0; i<3; i++) {
    const owner = randomUUID();
    const claimed = write(db => claim(db,run.id,owner));
    const result = await performStep({ run:claimed,signal:new AbortController().signal,link:() => assert.fail() });
    run = write(db => finish(db,run.id,owner,result));
  }
  assert.equal(run.state,"completed");
  assert.equal(transact(db => recentRuns(db,10,undefined,0,"open")).length,0);
  const data = transact(db => entryPage(db,app.id,0));
  assert.equal(data.rows[0].values.预估稿费,"84");
  assert.equal(data.rows[0].runId,run.id);
  const next = write(db => editEntry(db,{ ...data.rows[0],appRevision:1,values:input("山海来信",2500) }));
  assert.equal(next.values.预估稿费,"87.5");
  assert.equal(transact(db => getRun(db,run.id)).inputs.字数,"2400");
  assert.deepEqual(transact(db => entryPage(db,app.id,0)).totals,[
    { name:"字数",sum:2500,count:1 },{ name:"预估稿费",sum:87.5,count:1 },
  ]);
  assert.throws(() => write(db => editEntry(db,{...next,appRevision:1,values:next.values})),/Unexpected input/);
  assert.throws(() => parseSpec({ ...app.spec,steps:[{ ...app.spec.steps[0], column:"状态" }] }),/Duplicate/);
  assert.throws(() => parseSpec({ ...app.spec,steps:[{ ...app.spec.steps[0], text:"{{作品}}" }] }),/numeric/);
});

test("full-scope stats, literal filtering, page boundaries and deletion during export",() => {
  const app = create();
  write(db => {
    for (let i=0;i<257;i++) editEntry(db,{ appId:app.id,appRevision:1,values:input(i % 2 ? "A%" : "B",100+i) });
  });
  const one = transact(db => entryPage(db,app.id,0));
  assert.equal(one.count,257);
  assert.equal(one.rows.length,100);
  assert.equal(one.snapshot,257);
  assert.equal(one.totals[0].sum,257*228);
  assert.deepEqual(one.groups,[{ label:"草稿",count:257 }]);
  const two = transact(db => entryPage(db,app.id,100,"",one.snapshot));
  const three = transact(db => entryPage(db,app.id,200,"",one.snapshot));
  assert.equal(new Set([...one.rows,...two.rows,...three.rows].map(r => r.id)).size,257);
  const filter = transact(db => entryPage(db,app.id,0,"a%"));
  assert.equal(filter.count,128);
  assert.equal(filter.totals[0].sum,128*228);
  write(db => deleteEntry(db,three.rows[4]));
  assert.throws(() => transact(db => entryPage(db,app.id,100,"",one.snapshot)),err => err.status === 409);
  write(db => setFlag(db,{ id:app.id,revision:1,flag:"archived",value:true }));
  assert.throws(() => write(db => deleteEntry(db,one.rows[1])),err => err.status === 409);
});

test("CSV export handles Unicode, quotes, untrusted formulas, newlines and older fields",() => {
  const data = entryCSV([{ created:0,updated:1,values:{ 标题:'"A",B\nC',历史:"=1+1" },note:"  @value" }],["标题"],{created:"提交",note:"备注",updated:"更新"});
  assert.ok(data.startsWith('\uFEFF"提交","标题","历史","备注","更新"\r\n'));
  assert.ok(data.includes('"""A"",B\nC"'));
  assert.ok(data.includes('"\'=1+1"'));
  assert.ok(data.includes('"\'  @value"'));
  assert.equal(csvCell("-22.5"),'"-22.5"');
  assert.equal(csvCell("\t+1+1"),'"\'\t+1+1"');
});

test("older workspace migrates to projected summaries without changing frozen runs",() => {
  const app = create();
  const original = write(db => admit(db,{appId:app.id,revision:1,inputs:input("A",25),key:randomUUID()}));
  const legacy = new DatabaseSync(databasePath());
  legacy.exec("DROP TRIGGER batch_changed; DROP TABLE batch_members; DROP TABLE batches; DROP INDEX entry_created; DROP TRIGGER relay_pause; DROP TABLE relay_queue");
  legacy.exec("DROP TRIGGER calendar_INSERT; DROP TRIGGER calendar_UPDATE; DROP TABLE entry_days");
  legacy.exec("DROP TABLE agenda_due; DROP TABLE run_links; DROP TABLE removed_requests; DROP TABLE usage_events; DROP TABLE entry_undo; DROP TABLE submissions");
  legacy.exec("DROP INDEX run_sharing; DROP INDEX run_apps; ALTER TABLE runs DROP COLUMN brief; DROP TRIGGER entry_set_insert; DROP TRIGGER entry_set_update; DROP TRIGGER entry_set_delete; DROP TABLE entry_sets; PRAGMA user_version=1");
  legacy.close();
  assert.deepEqual(transact(db => getRun(db,original.id)),original);
  assert.equal(transact(db => recentRuns(db))[0].id,original.id);
  assert.equal(transact(db => db.prepare("PRAGMA user_version").get()).user_version,12);
  assert.ok(transact(db => db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='entry_created'").get()));
  assert.equal(transact(db => db.prepare("SELECT count(*) AS n FROM entry_days").get()).n,0);
  assert.equal(transact(db => db.prepare("SELECT count(*) AS n FROM agenda_due").get()).n,0);
  assert.equal(transact(db => db.prepare("SELECT count(*) AS n FROM run_links").get()).n,0);
  assert.equal(transact(db => db.prepare("SELECT count(*) AS n FROM removed_requests").get()).n,0);
  assert.equal(transact(db => db.prepare("SELECT count(*) AS total FROM runs INDEXED BY run_sharing WHERE app=? AND json_extract(data,'$.app.revision')=?").get(app.id,1)).total,1);
  assert.equal(transact(db => db.prepare("PRAGMA integrity_check").get()).integrity_check,"ok");
});
