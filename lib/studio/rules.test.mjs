import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-studio-rules-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { write, transact } = await jiti.import("./database.ts");
const { upsertApp, editEntry } = await jiti.import("./catalog.ts");
const { getRun, recentRuns, control } = await jiti.import("./runs.ts");
const { listRules, nextTick, parseTrigger, enableRule, disableRule, tickRules } = await jiti.import("./rules.ts");
test.beforeEach(() => { process.env.PI_CODING_AGENT_DIR = join(root, randomUUID()); });
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
const create = () => write(db => upsertApp(db, { spec: { title: "Check", steps: [{ kind: "text", text: "{{@event}}", title: "Test" }] } }));
const input = (app, trigger) => ({ appId: app.id, appRevision: app.revision, name: "Example", inputs: {}, authorize: true, trigger });
const daily = { kind: "time", frequency: "daily", time: "08:15", timezone: "Asia/Shanghai" };
const runs = () => transact(db => recentRuns(db));
const current = () => transact(db => listRules(db))[0];
const stop = r => write(db => control(db, r.id, r.revision, "cancel"));

test("a trigger cannot close an indirect entry-change loop, even across simultaneous enables", async () => {
  const a = create(), b = create(), c = create();
  const watch = (app, source) => enableRule(input(app, { kind:"entries", appId:source.id }));
  const first = await watch(b,a);
  const results = await Promise.allSettled([watch(c,b),watch(a,c)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length,1);
  assert.match(results.find(r => r.status === "rejected").reason.message,/form a loop/);
  assert.equal(transact(db => listRules(db,true)).length,2);
  write(db => disableRule(db,first.id,first.revision));
  await (results[0].status === "rejected" ? watch(c,b) : watch(a,c));
  assert.equal(transact(db => listRules(db,true)).length,2);
});
test("removing a source also suspends schedules and prevents partial execution with missing sources", async () => {
  const { putSource,deleteSource } = await jiti.import("./library.ts");
  const { sourceAction } = await jiti.import("./sources.ts");
  const { admit } = await jiti.import("./runs.ts");
  const signal = new AbortController().signal;
  const source = write(db => putSource(db,{ kind:"note", title:"Notes", body:"Only for selected searches" }));
  const app = write(db => upsertApp(db,{binding:{sources:[source.id]},spec:{
    title:"Reference",steps:[{kind:"record",text:"",title:"First"},{kind:"search",text:"Notes",title:"Second"}],
  }}));
  for (const sources of [undefined,[]]) {
    await assert.rejects(sourceAction("source.ask",{ query:"Notes",sources },signal),/Select reference/);
  }
  const props = input(app, daily);
  const schedule = await enableRule(props);
  write(db => deleteSource(db,source.id,source.revision));
  assert.equal(current().id,schedule.id);
  assert.equal(current().enabled,false);
  assert.equal(current().issue,"sourceDeleted");
  await assert.rejects(enableRule(props),/sourceDeleted/);
  await assert.rejects(sourceAction("source.ask",{query:"Notes",sources:[source.id]},signal),/sourceDeleted/);
  assert.throws(() => write(db => admit(db,{appId:app.id,revision:app.revision,inputs:{},key:randomUUID()})),/sourceDeleted/);
  assert.equal(runs().length,0);
});

test("daily, weekday and hourly triggers respect timezone; delayed ticks coalesce, duplicate ticks have a single receipt", async () => {
  const now = Date.parse("2026-12-12T00:04:15Z");
  const due = Date.parse("2026-12-12T00:15:00Z");
  assert.equal(nextTick(daily, now), due);
  assert.equal(nextTick({ ...daily, frequency: "hourly" }, due), due + 3600000);
  assert.equal(nextTick({ ...daily, frequency: "weekdays" }, now), due + 2 * 86400000);
  assert.throws(() => parseTrigger({ ...daily, time: "38:77" }));
  const data = input(create(), daily);
  await assert.rejects(enableRule({ ...data, authorize: false }));
  await enableRule(data, now);
  await tickRules(due - 1);
  assert.equal(runs().length, 0);
  await Promise.all([tickRules(due + 3 * 86400000), tickRules(due + 3 * 86400000)]);
  assert.equal(runs().length, 1);
  assert.equal(current().next, due + 4 * 86400000);
  assert.equal(transact(db => getRun(db, runs()[0].id)).event, new Date(due).toISOString());
  stop(runs()[0]);
  const first = current();
  write(db => disableRule(db, first.id, first.revision));
  await tickRules(due + 5 * 86400000);
  assert.equal(runs().length, 1);
});
test("event baseline, unfinished work, daily limit, disabled while observing, and reauthorization after a new app version", async () => {
  const app = create(), now = new Date(2026, 11, 13, 10).getTime();
  let mark = "A";
  const inspect = async () => ({ stamp: mark, event: "update " + mark });
  const props = { ...input(app, { kind: "file", path: "notes.md" }), dayLimit: 1 };
  await enableRule(props, now, inspect);
  await tickRules(now, inspect);
  assert.equal(runs().length, 0);
  mark = "B";
  await tickRules(now + 100, inspect);
  assert.equal(runs().length, 1);
  mark = "C";
  await tickRules(now + 100000, inspect);
  assert.equal(current().issue, "unfinished");
  stop(runs()[0]);
  await tickRules(now + 110000, inspect);
  assert.equal(current().issue, "dailyLimit");
  const rule = current();
  await tickRules(now + 86400000, async () => {
    write(db => disableRule(db, rule.id, rule.revision));
    return inspect();
  });
  assert.equal(runs().length, 1);
  await enableRule({ ...props, id: rule.id, revision: current().revision }, now, inspect);
  write(db => upsertApp(db, app));
  assert.equal(current().enabled, false);
  assert.equal(current().issue, "appChanged");
  await assert.rejects(enableRule(props, now, inspect), { status: 409 });
});
test("an entry written in a different app triggers a job with no automatic transfer of record contents", async () => {
  const app = create(), second = create();
  await assert.rejects(enableRule(input(app, { kind: "entries", appId: app.id })));
  await enableRule(input(app, { kind: "entries", appId: second.id }));
  write(db => editEntry(db, { appId: second.id, appRevision: second.revision, values: {}, note: "private" }));
  await tickRules();
  const run = transact(db => getRun(db, runs()[0].id));
  assert.equal(run.event, second.spec.title);
  assert.ok(!JSON.stringify(run).includes("private"));
});
