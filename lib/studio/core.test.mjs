import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-studio-store-"));
process.env.PI_CODING_AGENT_DIR = root;
const jiti = createJiti(import.meta.url);
const { write, transact } = await jiti.import("./database.ts");
const { upsertApp, editEntry, entries, versions, setFlag } = await jiti.import("./catalog.ts");
const { admit, getRun, claim, finish, recover, control, renew, linkSession, LEASE_MS } = await jiti.import("./runs.ts");
const { StudioRunner } = await jiti.import("./runner.ts");
const { parseInputs, parseSpec, portable, parsePortable } = await jiti.import("./validation.ts");
const { render, calculate } = await jiti.import("./template.ts");
test.beforeEach(() => { process.env.PI_CODING_AGENT_DIR = join(root, randomUUID()); });
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const record = { title: "Save", kind: "record", text: "{{book}}" };
const ask = { title: "Ready?", kind: "confirm", text: "Check {{@last}}" };
const spec = (steps = [record, ask]) => ({
  title: "Book", description: "Track chapters", icon: "book",
  fields: [{ name: "book", kind: "text", required: true }, { name: "words", kind: "number", initial: "500" }], steps,
});
const create = (steps, binding) => write(db => upsertApp(db, { spec: spec(steps), binding }));
const request = (app, inputs = { book: "A" }) => ({ appId: app.id, revision: app.revision, key: randomUUID(), inputs });
const peek = key => transact(db => getRun(db, key));
const expectConflict = err => err.status === 409;
const done = { proofs: [], output: "one" };
const { usedBudget } = await jiti.import("./runs.ts");
const { phoneCommand } = await jiti.import("./phone/access.ts");
const { matches } = await jiti.import("./conditions.ts");

test("conditions choose an input branch and an answer branch without spending budget or recording skipped actions", () => {
  const model = {title:"model",kind:"prompt",text:"{{book}}"};
  const app = create([
    {...model,when:{slot:"words",op:"gt",value:"500"}},
    {...record,when:{slot:"@1",op:"present"}},
    {...ask,text:"Was this checked? {{@1}} {{@last}}"},
    {...model,when:{slot:"@3",op:"eq",value:"ok"}},
    {...record,when:{slot:"@last",op:"contains",value:"accepted"}},
    {...model,when:{slot:"@last",op:"eq",value:"rejected"}},
  ],{budget:1});
  const {id} = write(db => admit(db,request(app)));
  const start = write(db => claim(db,id,"one"));
  assert.equal(start.cursor,2);
  assert.equal(render("{{@1}}|{{@2}}|{{@last}}",start,()=>[]),"||");
  assert.equal(usedBudget(start),0);
  const waiting = write(db => finish(db,id,"one",{...done,wait:true}));
  write(db => control(db,id,waiting.revision,"answer","ok"));
  const chosen = write(db => claim(db,id,"two"));
  assert.equal(chosen.cursor,3);
  assert.equal(usedBudget(chosen),1);
  write(db => finish(db,id,"two",{...done,output:"accepted"}));
  const target = write(db => claim(db,id,"three"));
  assert.equal(target.cursor,4);
  write(db => finish(db,id,"three",{...done,output:"saved"}));
  assert.equal(write(db => claim(db,id,"four")),undefined);
  const complete = peek(id);
  assert.equal(complete.state,"completed");
  assert.deepEqual(complete.attempts.map(a => a.state),["skipped","skipped","done","done","done","skipped"]);
  assert.equal(render("{{@last}}|{{@6}}",complete,()=>[]),"saved|");
  assert.equal(usedBudget(complete),1);
  assert.equal(transact(db => entries(db,app.id)).length,1);
  const {runs} = phoneCommand({ apps:[{id:app.id,revision:1}] },{action:"overview"},{});
  assert.equal(runs[0].preview,"saved");
  assert.deepEqual(runs[0].skipped,[0,1,5]);
});

test("all skipped completes without a worker or write; comparisons are strict and invalid references fail at save", () => {
  const app = create([{...record,when:{slot:"book",op:"eq",value:"Z"}}]);
  const r = write(db => admit(db,request(app)));
  assert.equal(write(db => claim(db,r.id,"a")),undefined);
  assert.equal(peek(r.id).state,"completed");
  assert.deepEqual(transact(db => entries(db,app.id)),[]);
  for (const [op,text,value,expected] of [
    ["gt","", "-1",false],["gte","7.5","7.5",true],["lt","1","10",true],["lte","10","1",false],
    ["eq"," X ","X",true],["eq","a","A",false],["neq","A","a",true],["empty"," ",undefined,true],
    ["present","",undefined,false],["contains","a.b",".",true],["excludes","ok",".*",true],
  ]) assert.equal(matches({op,value},text),expected);
  for (const when of [{slot:"@last",op:"present"},{slot:"@1",op:"empty"},{slot:"@rows",op:"empty"},
    {slot:"book",op:"code",value:"alert(1)"},{slot:"book",op:"lt",value:"20"},{slot:"words",op:"lte",value:"n/a"}]) {
    assert.throws(() => create([{...record,when}]));
  }
  assert.throws(() => create([{kind:"calculate",text:"{{words}}",title:"total",column:"total",when:{slot:"book",op:"empty"}}]));
});

test("portability excludes grants and rejects scripted steps, missing fields, invalid dates and prototype keys", () => {
  const app = create(undefined, { project: "private", model: "private/key" });
  const exported = portable(app.spec);
  assert.ok(!exported.includes("private"));
  assert.deepEqual(parsePortable(JSON.parse(exported)), spec());
  assert.throws(() => parseSpec(spec([{ kind: "script", text: "x", title: "!" }])));
  assert.throws(() => parseSpec(spec([ask])), /Unknown/);
  assert.throws(() => parseSpec({ ...spec(), fields: [{ name: "__proto__", kind: "text" }] }));
  assert.throws(() => parseInputs(app.spec.fields, {}), /required/);
  assert.throws(() => parseInputs(app.spec.fields, { book: "abc", words: "Infinity" }));
  assert.throws(() => parseInputs([{ name: "due", kind: "date" }], { due: "2026-02-30" }));
});
test("templates are single-pass and calculations use bounded decimal arithmetic", () => {
  const run = { inputs: { name: "{{words}}", words: "12" }, started: Date.now(), attempts: [] };
  assert.equal(render("{{ name }} + {{words}}", run, () => []), "{{words}} + 12");
  assert.equal(calculate(render("2 * ({{words}} - 5) / -2", run, () => [], true)), "-7");
  assert.equal(calculate("1 + 1 * 3 + 0.1 + 0.2"), "4.3");
  for (const expr of ["1 / 0", "1 * exit()", "1 2", "0x3", " ".repeat(1200), "(".repeat(50)]) assert.throws(() => calculate(expr));
  assert.throws(() => render("{{name}}", run, () => [], true));
});
test("idempotent requests, version snapshots, transaction rollback and stale updates", () => {
  const app = create(), req = request(app);
  const run = write(db => admit(db, req));
  const next = write(db => upsertApp(db, { ...app, spec: { ...app.spec, title: "Next" } }));
  assert.equal(next.revision, 2);
  assert.equal(transact(db => versions(db, app.id)).length, 2);
  assert.equal(write(db => admit(db, req)).id, run.id);
  assert.throws(() => write(db => admit(db, { ...req, inputs: { book: "B" } })), expectConflict);
  assert.throws(() => write(db => admit(db, request(app))), expectConflict);
  assert.equal(peek(run.id).app.spec.title, "Book");
  write(db => claim(db, run.id, "one"));
  assert.throws(() => write(db => { finish(db, run.id, "one", done); throw new Error("rollback"); }));
  assert.equal(peek(run.id).state, "running");
  assert.deepEqual(transact(db => entries(db, app.id)), []);
  write(db => finish(db, run.id, "one", done));
  assert.equal(write(db => finish(db, run.id, "one", done)), undefined);
  const [entry] = transact(db => entries(db, app.id));
  assert.equal(entry.values.words, "500");
  const edit = { ...entry, appRevision: next.revision, note: "updated" };
  write(db => editEntry(db, edit));
  assert.throws(() => write(db => editEntry(db, edit)), expectConflict);
  write(db => setFlag(db, { ...next, flag: "archived", value: true }));
  assert.throws(() => write(db => admit(db, request(next))), expectConflict);
});
test("restart fences late results, persists links and requires explicit retry; a confirmed step is never replayed", () => {
  const app = create(), run = write(db => admit(db, request(app), "manual", undefined, 0));
  assert.ok(write(db => claim(db, run.id, "a", 10)));
  assert.equal(write(db => claim(db, run.id, "b", 11)), undefined);
  write(db => finish(db, run.id, "a", done, 20));
  write(db => claim(db, run.id, "a", 30));
  write(db => linkSession(db, run.id, "a", { sessionId: "test" }, 31));
  const now = 32 + LEASE_MS;
  assert.equal(write(db => recover(db, now)), 1);
  assert.equal(write(db => renew(db, run.id, "a", now)), false);
  assert.equal(peek(run.id).state, "interrupted");
  assert.equal(peek(run.id).attempts[1].sessionId, "test");
  assert.equal(write(db => claim(db, run.id, "b", now)), undefined);
  write(db => control(db, run.id, peek(run.id).revision, "retry", "", now));
  write(db => claim(db, run.id, "b", now + 1));
  assert.equal(write(db => finish(db, run.id, "a", done, now + 2)), undefined);
  const wait = write(db => finish(db, run.id, "b", { ...done, wait: true }, now + 4));
  assert.equal(wait.state, "waiting");
  write(db => control(db, run.id, wait.revision, "answer", "checked", now + 10));
  assert.throws(() => write(db => control(db, run.id, wait.revision, "answer", "duplicate")), expectConflict);
  assert.equal(peek(run.id).state, "completed");
  assert.equal(peek(run.id).attempts.at(-1).output, "checked");
  assert.equal(transact(db => entries(db, app.id)).length, 1);
});
test("pause at checkpoint and budget limit count model attempts including failed retries", () => {
  const app = create([record, { kind: "prompt", title: "check", text: "hello" }], { budget: 1 });
  const run = write(db => admit(db, request(app)));
  const first = write(db => claim(db, run.id, "one"));
  write(db => control(db, run.id, first.revision, "pause"));
  assert.equal(write(db => finish(db, run.id, "one", done)).state, "paused");
  write(db => control(db, run.id, peek(run.id).revision, "resume"));
  write(db => claim(db, run.id, "two"));
  const failed = write(db => finish(db, run.id, "two", { ...done, error: "test" }));
  write(db => control(db, run.id, failed.revision, "retry"));
  assert.equal(write(db => claim(db, run.id, "three")), undefined);
  assert.equal(peek(run.id).reason, "budget");
  assert.throws(() => write(db => control(db, run.id, peek(run.id).revision, "resume")), expectConflict);
  write(db => control(db, run.id, peek(run.id).revision, "extend"));
  const last = write(db => claim(db, run.id, "three"));
  write(db => control(db, run.id, last.revision, "cancel"));
  assert.equal(write(db => finish(db, run.id, "three", done)), undefined);
  assert.equal(peek(run.id).state, "cancelled");
});
test("pausing before or after lease expiry never extends the worker's authority", () => {
  const app=create();
  for (const offset of [LEASE_MS-1,LEASE_MS]) {
    const queued=write(db=>admit(db,request(app),"manual",undefined,0));
    const run=write(db=>claim(db,queued.id,"worker",0));
    const pause=()=>write(db=>control(db,run.id,run.revision,"pause","",offset));
    if (offset < LEASE_MS) assert.equal(pause().pauseRequested,true);
    else assert.throws(pause,expectConflict);
    assert.equal(write(db=>finish(db,run.id,"worker",done,LEASE_MS)),undefined);
    assert.equal(write(db=>recover(db,LEASE_MS)),1);
    assert.equal(peek(run.id).state,"interrupted");
    assert.equal(transact(db=>entries(db,app.id)).length,0);
  }
});

test("confirmations preserve both the entire reviewed question and the answer",()=>{
  const question="前文".repeat(1300)+"\n最后的验收要求";
  const app=create([{...ask,text:question}]);
  const queued=write(db=>admit(db,request(app)));
  const run=write(db=>claim(db,queued.id,"worker"));
  const waiting=write(db=>finish(db,run.id,"worker",{output:question,wait:true,proofs:[]}));
  write(db=>control(db,run.id,waiting.revision,"answer","收到"));
  const attempt=peek(run.id).attempts[0];
  assert.equal(attempt.proofs[0].detail,question);
  assert.equal(attempt.output,"收到");
  assert.throws(()=>parseSpec({...spec(),title:"Invalid\nname"}),/single line/);
});

test("a failed record commit rolls back and immediately unblocks the remaining queue", async()=>{
  const app=create([record]);
  const first=write(db=>admit(db,request(app)));
  const second=write(db=>admit(db,request(app)));
  const runner=new StudioRunner(async({run})=>run.id===first.id ? {output:"bad\0note",proofs:[]} : done);
  runner.start();
  try {
    for (let i=0;i<100 && peek(second.id).state!=="completed";i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(peek(first.id).state,"failed");
    assert.match(peek(first.id).attempts[0].error,/Invalid text/);
    assert.equal(peek(second.id).state,"completed");
    assert.deepEqual(transact(db=>entries(db,app.id)).map(row=>row.runId),[second.id]);
  } finally {runner.stop();}
});

test("two independent runners only consume a queued step once", async () => {
  const app = create([record, record]), run = write(db => admit(db, request(app)));
  let executed = 0;
  const execute = async ({ run: stepRun }) => {
    assert.equal(stepRun.id, run.id);
    assert.equal(stepRun.cursor, executed++);
    await new Promise(r => setTimeout(r, 15));
    return done;
  };
  const a = new StudioRunner(execute), b = new StudioRunner(execute);
  a.start(); b.start();
  try {
    for (let i = 0; i < 100 && peek(run.id).state !== "completed"; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(peek(run.id).state, "completed");
    assert.equal(executed, 2);
    assert.equal(transact(db => entries(db, app.id)).length, 2);
  } finally { a.stop(); b.stop(); }
});
