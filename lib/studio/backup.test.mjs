import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(),"piora-studio-transfer-"));
for (const key of ["PIORA_DESKTOP_DATA_DIR","PIORA_DESKTOP_USER_DATA_DIR","PIORA_SPEECH_PACKS_DIR","PIORA_ROOMS_ROOT","PIORA_SESSION_CONTROL_ROOT"]) delete process.env[key];
process.env.PIORA_HOME = join(root,"home");
const agent = join(root,"current"), target = join(root,"target");
process.env.PI_CODING_AGENT_DIR = agent;
const jiti = createJiti(import.meta.url);
const { write, transact, databasePath } = await jiti.import("./database.ts");
const { restoreStudio } = await jiti.import("./backup.ts");
const { upsertApp, entries, appList, versions } = await jiti.import("./catalog.ts");
const { putSource, search, sourceText } = await jiti.import("./library.ts");
const { admit, getRun, queue, claim, finish } = await jiti.import("./runs.ts");
const { enableRule, listRules } = await jiti.import("./rules.ts");
const backup = await jiti.import("../app-backup.ts");
test.after(async () => rm(root,{ recursive:true,force:true,maxRetries:8 }));

test("an encrypted profile snapshot carries entries and FTS across a project move without reactivating work",async () => {
  const before = join(root,"previous project"), after = join(root,"new project");
  await mkdir(before); await mkdir(after);
  const note = "渡口预约单 · "+before;
  const doc = write(db => putSource(db,{kind:"file",title:"准备事项",body:note,project:before,path:"note.md"}));
  const app = write(db => upsertApp(db,{
    binding:{project:before,sources:[doc.id]},
    spec:{title:"Reservation",steps:[{kind:"record",text:note,title:"Log"}]},
  }));
  const rule = await enableRule({appId:app.id,appRevision:1,trigger:{kind:"time",timezone:"UTC",time:"09:00",frequency:"daily"},
    authorize:true,inputs:{},name:"Reminder"});
  const start = () => write(db => admit(db,{appId:app.id,revision:app.revision,inputs:{},key:randomUUID()}));
  const done = start();
  write(db => claim(db,done.id,"test"));
  write(db => finish(db,done.id,"test",{output:note,proofs:[]}));
  const running = start(), queued = start();
  write(db => claim(db,running.id,"worker"));
  const password = randomUUID();
  const client = {version:1,local:{},databases:[],drafts:[]};
  const exported = await backup.exportApplicationBackup(password,client,[before]);
  const job = backup.backupJob(exported.id);
  assert.ok(exported.manifest.warnings.some(w => w.includes("Studio triggers")));
  assert.equal((await readdir(job)).some(n => n.endsWith(".sqlite")),false);
  const archive = join(job,"backup.piora");
  assert.equal((await readFile(archive)).includes(Buffer.from(note)),false);
  assert.equal(transact(db => getRun(db,running.id)).state,"running");
  assert.equal(transact(db => getRun(db,queued.id)).state,"queued");
  assert.equal(transact(db => listRules(db,true))[0].id,rule.id);
  write(db => putSource(db,{...doc,body:"after snapshot"}));
  process.env.PI_CODING_AGENT_DIR = target;
  await mkdir(target);
  await writeFile(join(target,"settings.json"),"{}");
  const id = await backup.newBackupJob();
  await cp(archive,join(backup.backupJob(id),"upload.piora"));
  await backup.previewApplicationBackup(id,password);
  const journal = await backup.prepareApplicationRestore(id,[{from:before,to:after}]);
  assert.equal(await readFile(join(target,"settings.json"),"utf8"),"{}");
  await backup.applyPendingApplicationRestore();
  await backup.applyPendingApplicationRestore();
  assert.equal(await readFile(join(journal.previous,"settings.json"),"utf8"),"{}");
  transact(db => {
    const restored = appList(db)[0];
    assert.equal(restored.binding.project,after);
    assert.equal(versions(db,app.id)[0].binding.project,after);
    assert.equal(restored.spec.steps[0].text,note,"never rewrite paths inside prose");
    assert.equal(sourceText(db,doc.id).project,after);
    assert.equal(search(db,"渡口",[doc.id])[0].text,note);
    assert.equal(entries(db,app.id).length,1);
    assert.equal(entries(db,app.id)[0].note,note);
    assert.equal(getRun(db,done.id).state,"completed");
    assert.equal(getRun(db,done.id).app.binding.project,before,"retain the historical execution context");
    for (const run of [running,queued]) {
      assert.equal(getRun(db,run.id).state,"cancelled");
      assert.equal(getRun(db,run.id).reason,"restored");
    }
    assert.deepEqual(queue(db),[]);
    assert.equal(listRules(db,true).length,0);
    assert.equal(listRules(db)[0].issue,"restored");
  });
  assert.equal(databasePath(),join(target,"piora/studio/workspace.sqlite"));
});

test("corrupt staging data and leftover sqlite journals fail before any target can be replaced",async () => {
  const staged = join(root,"invalid"), path = join(staged,"piora","studio","workspace.sqlite");
  await mkdir(join(staged,"piora","studio"),{recursive:true});
  await writeFile(path,"damaged");
  assert.throws(() => restoreStudio(staged,p => p),/database/);
  await writeFile(path+"-wal","bogus");
  assert.throws(() => restoreStudio(staged,p => p),/backup_format/);
});
