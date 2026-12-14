import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const parent = join(tmpdir(),"piora-studio-journal-");
const home = mkdtempSync(parent);
process.env.PI_CODING_AGENT_DIR = home;
const jiti = createJiti(import.meta.url);
const { write, read, transact } = await jiti.import("./database.ts");
const { upsertApp } = await jiti.import("./catalog.ts");
const { getRun, queue, claim, finish, control } = await jiti.import("./runs.ts");
const { enableRule, tickRules } = await jiti.import("./rules.ts");
const { render } = await jiti.import("./template.ts");
const { templates } = await jiti.import("./templates.ts");
const { checkExecution, describeExecution, newestFinished } = await jiti.import("./harmony.ts");
const { scenarioInputs } = await jiti.import("./scenario-inputs.ts");
test.beforeEach(() => { process.env.PI_CODING_AGENT_DIR = join(home,randomUUID()); });
test.after(() => {
  assert.ok(home.startsWith(parent) && home.length === parent.length + 6);
  rmSync(home,{ recursive:true, force:true, maxRetries:5 });
});

const now = Date.parse("2026-09-07T05:00:00Z");
const stamp = at => new Date(now + at).toISOString();
const spec = templates("zh-CN").find(t => t.icon === "device");
const create = (value = spec) => write(db => upsertApp(db,{spec:value}));
const request = (app, inputs = {}) => ({
  name:"新记录", authorize:true, appId:app.id, appRevision:app.revision, inputs, trigger:{kind:"harmony"},
});
const record = (end, passed = true) => ({
  id:randomUUID(), serial:"synthetic", flowHash:randomUUID(), status:passed ? "passed" : "failed",
  startedAt:stamp(end - 500), completedAt:stamp(end), updatedAt:stamp(end),
  steps:[{index:0,action:"wait_idle",status:passed ? "passed" : "failed",durationMs:100}],
});
const inspect = (...records) => async () => newestFinished(records);
const saved = rule => transact(db => read(db,"rules",rule.id));
const queued = () => transact(db => queue(db).map(id => getRun(db,id)));
const cancel = run => write(db => control(db,run.id,run.revision,"cancel"));
const resolve = run => render(run.app.spec.steps[0].text,run,() => []);

test("a failed new journal cannot reuse an earlier success in the built-in Harmony review",async () => {
  const app = create(), old = record(-1000), next = record(1000,false);
  const rule = await enableRule(request(app),now,inspect(old));
  assert.deepEqual(rule.scenario,{fields:["场景记录"],through:now});
  assert.deepEqual(rule.inputs,{});
  await tickRules(now+50,inspect(old));
  assert.deepEqual(queued(),[]);
  await Promise.all([tickRules(now+2000,inspect(next,old)),tickRules(now+2000,inspect(next,old))]);
  assert.equal(queued().length,1);
  const [row] = queued();
  assert.equal(row.event,next.id);
  assert.equal(row.inputs.场景记录,next.id);
  const run = write(db => claim(db,row.id,"runner",now+3000));
  const target = resolve(run);
  assert.equal(target,next.id);
  const selected = [old,next].find(r => r.id === target);
  const failed = write(db => finish(db,row.id,"runner",checkExecution(selected),now+3100));
  assert.equal(failed.state,"failed");
  assert.equal(failed.cursor,0);
  assert.equal(failed.attempts[0].error,"scenarioIncomplete");
  assert.equal(failed.attempts[0].proofs[0].detail,next.id);
  assert.equal(failed.attempts[0].proofs[0].digest,next.flowHash);
  assert.equal(saved(rule).observed,next.id);
  assert.equal(saved(rule).scenario.through,now+1000);
});

test("latest completion wins, including long-running scenarios outside the picker, without rolling back on deletion",async () => {
  const app = create();
  const rule = await enableRule(request(app),now,inspect());
  const long = {...record(2100),startedAt:stamp(-60000)};
  const earlier = Array.from({length:80},(_,i) => record(1000+i));
  const active = {...record(3200),status:"running",completedAt:undefined};
  await tickRules(now+3500,inspect(active,...earlier,long));
  const [first] = queued();
  assert.equal(resolve(first),long.id);
  cancel(first);
  await tickRules(now+65000,inspect(active,...earlier));
  await tickRules(now+66000,inspect());
  await tickRules(now+67000,inspect({...long,id:randomUUID()}));
  assert.deepEqual(queued(),[]);
  assert.equal(saved(rule).observed,long.id);
  const next = record(68000);
  await tickRules(now+69000,inspect(active,next));
  assert.equal(queued().length,1);
  assert.equal(resolve(queued()[0]),next.id);
});

test("queued reviews wait for an unfinished run and merge only newer observations within a minute",async () => {
  const app = create();
  const rule = await enableRule(request(app),now,inspect());
  const a = record(1000), b = record(3000), c = record(4000,false);
  await tickRules(now+2000,inspect(a));
  const [first] = queued();
  await tickRules(now+3200,inspect(b));
  assert.equal(saved(rule).issue,"unfinished");
  cancel(first);
  await tickRules(now+5200,inspect(c,b,a));
  assert.deepEqual(queued(),[]);
  await tickRules(now+65000,inspect(c,b,a));
  const [next] = queued();
  assert.equal(resolve(next),c.id);
  assert.equal(saved(rule).issue,undefined);
  cancel(next);
  await tickRules(now+130000,inspect(c,b,a));
  assert.deepEqual(queued(),[]);
});

test("a direct event or whole text slots can follow the journal, while ordinary inputs remain fixed",async () => {
  const extra = {name:"版本",kind:"text",required:true};
  const same = { ...spec.steps[0], text:"{{@event}}" };
  const variants = { ...spec, fields:[...spec.fields,extra,{name:"场景二",kind:"multiline"}],
    steps:[same,spec.steps[0],spec.steps[0],{...same,text:" {{场景二}} "}] };
  assert.deepEqual(scenarioInputs(variants),["场景记录","场景二"]);
  const app = create(variants);
  await assert.rejects(enableRule(request(app),now,inspect()),/required/);
  await assert.rejects(enableRule(request(app,{版本:"3",场景记录:"fixed"}),now,inspect()),/Unexpected input field/);
  await enableRule(request(app,{版本:"3"}),now,inspect());
  const ready = record(3000);
  await tickRules(now+3100,inspect(ready));
  const [run] = queued();
  assert.deepEqual(run.inputs,{版本:"3",场景记录:ready.id,场景二:ready.id});
  assert.ok(run.app.spec.steps.every(s => render(s.text,run,() => []).trim() === ready.id));
  assert.deepEqual(scenarioInputs(templates("en").find(t=>t.icon==="device")),["Scenario ID"]);
});

test("fixed IDs and computed references remain manual, with no grant to certify a different trigger",async () => {
  for(const text of ["fixed-id","prefix-{{场景记录}}","{{@date}}","{{@event}}{{场景记录}}"]) {
    const app = create({...spec,steps:[{...spec.steps[0],text}]});
    assert.equal(scenarioInputs(app.spec),null);
    await assert.rejects(enableRule(request(app,{场景记录:"earlier"}),now,inspect()),/scenarioBinding/);
  }
  const numeric = create({...spec,fields:[{...spec.fields[0],kind:"number"}]});
  await assert.rejects(enableRule(request(numeric,{场景记录:"1"}),now,inspect()),/scenarioBinding/);
  const timed = await enableRule({...request(create(),{场景记录:"manual"}),
    trigger:{kind:"time",time:"06:00",timezone:"UTC",frequency:"daily"}},now);
  assert.deepEqual(timed.inputs,{场景记录:"manual"});
  assert.equal(timed.scenario,undefined);
  const app = create({...spec,fields:[],steps:[{...spec.steps[0],text:"{{@event}}"}]});
  const direct = await enableRule(request(app),now,inspect());
  assert.deepEqual(direct.scenario.fields,[]);
  const result = record(1000);
  await tickRules(now+2000,inspect(result));
  assert.equal(resolve(queued()[0]),result.id);
});

test("pre-mapping grants pause for review and resume only after a fresh baseline",async () => {
  const app = create(), old = record(-100), later = record(1000);
  const rule = await enableRule(request(app),now,inspect(old));
  const legacy = {...rule,inputs:{场景记录:old.id}};
  delete legacy.scenario;
  write(db=>db.prepare("UPDATE rules SET data=? WHERE id=?").run(JSON.stringify(legacy),rule.id));
  await tickRules(now+2000,inspect(later));
  const paused = saved(rule);
  assert.equal(paused.enabled,false);
  assert.equal(paused.issue,"scenarioReview");
  assert.deepEqual(queued(),[]);
  const fresh = await enableRule({...request(app),id:rule.id,revision:paused.revision},now+3000,inspect(later));
  assert.equal(fresh.enabled,true);
  assert.deepEqual(fresh.inputs,{});
  await tickRules(now+4000,inspect(later));
  assert.deepEqual(queued(),[]);
  const next = record(5000);
  await tickRules(now+6000,inspect(next));
  assert.equal(resolve(queued()[0]),next.id);
});

test("the picker and the receipt agree on incomplete timestamps and individual step failures",()=>{
  const done = record(1000);
  assert.equal(describeExecution(done).status,"passed");
  for(const delta of [{completedAt:undefined},{completedAt:"bad"},{startedAt:stamp(5000)},{steps:[]},
    {steps:[{...done.steps[0],status:"not-run"}]}]) {
    const row = {...done,...delta};
    assert.equal(describeExecution(row).status,"incomplete");
    assert.equal(checkExecution(row).error,"scenarioIncomplete");
  }
  const interrupted = {...done,status:"interrupted",completedAt:undefined};
  assert.equal(describeExecution(interrupted).status,"interrupted");
  assert.equal(newestFinished([interrupted]).at,now+1000);
  assert.equal(describeExecution(record(1100,false)).status,"failed");
  assert.equal(describeExecution({...done,status:"running"}).status,"running");
});

test("the local journal is read once per poll and each app claims independently after a read failure", async t => {
  const dir = process.env.PI_CODING_AGENT_DIR;
  const options = { PIORA_HARMONY_CONFIG_PATH:join(dir,"harmony.json"), PI_DESKTOP_TOKEN:randomUUID(), PIORA_HARMONY_WORKBENCH:"1" };
  const previous = Object.keys(options).map(k => [k, process.env[k]]);
  Object.assign(process.env, options);
  const { getHarmonyDeviceManager, resetHarmonyDeviceManagerForTests } = await jiti.import("../harmony/index.ts");
  t.after(async () => {
    await resetHarmonyDeviceManagerForTests();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  let error = false;
  const records = [];
  const list = t.mock.method(getHarmonyDeviceManager(), "listExecutions", () => {
    if (error) throw new Error("synthetic read error");
    return records;
  });
  const a = await enableRule(request(create()),now);
  const b = await enableRule(request(create()),now);
  assert.equal(list.mock.callCount(),2);
  error = true;
  await tickRules(now+1000);
  assert.equal(list.mock.callCount(),3);
  assert.match(saved(a).issue,/synthetic read error/);
  assert.match(saved(b).issue,/synthetic read error/);
  assert.deepEqual(queued(),[]);
  error = false;
  const later = record(1500);
  records.push(later);
  await tickRules(now+2000);
  assert.equal(list.mock.callCount(),4);
  const jobs = queued();
  assert.equal(jobs.length,2);
  assert.deepEqual(new Set(jobs.map(r=>r.ruleId)),new Set([a.id,b.id]));
  assert(jobs.every(r=>r.event===later.id && resolve(r)===later.id));
  assert.equal(saved(a).issue,undefined);
  assert.equal(saved(b).issue,undefined);
  await tickRules(now+3000);
  assert.equal(list.mock.callCount(),5);
  assert.equal(queued().length,2);
});
