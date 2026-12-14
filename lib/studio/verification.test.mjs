import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";

const root=mkdtempSync(join(tmpdir(),"piora-studio-verification-"));
process.env.PI_CODING_AGENT_DIR=root;
const jiti=createJiti(import.meta.url);
const { checkLimit,checkedCommand,checkInstruction,verified,presets }=await jiti.import("./verification/checks.ts");
const { checkObserver }=await jiti.import("./verification/observe.ts");
const { parseSpec,portable,parsePortable }=await jiti.import("./validation.ts");
const { captureAgent }=await jiti.import("./agent.ts");
const { write,transact }=await jiti.import("./database.ts");
const { upsertApp }=await jiti.import("./catalog.ts");
const { admit,claim,finish,getRun,control }=await jiti.import("./runs.ts");
test.beforeEach(()=>{process.env.PI_CODING_AGENT_DIR=join(root,randomUUID());});
test.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5}));

const checks=["node --test proof.test.mjs","git diff --check"];
const step={kind:"agent",title:"Test",text:"Try it",checks};
const record={kind:"record",title:"Record",text:"{{@last}}"};
const spec={title:"Delivery",fields:[],steps:[step,record]};
const start=(id,command=checks[0],toolName="bash")=>({
  type:"tool_execution_start",toolCallId:id,toolName,args:{command,timeout:60},
});
const end=(id,code=0,toolName="bash",isError=false)=>({
  type:"tool_execution_end",toolCallId:id,toolName,isError,
  result:{structuredContent:{exit_code:code,output:"Do not retain this"},content:[{type:"text",text:"exit 0"}]},
});
const check=(test,id="a",command=checks[0],code=0,tool="bash")=>{
  test.observe(start(id,command,tool));
  test.observe(end(id,code,tool));
};
const complete=(test)=>{check(test);check(test,"b",checks[1],0,"powershell");};
const probe=(...events)=>{
  const test=checkObserver(checks);
  for (const event of events) test.observe(event);
  return test.snapshot();
};

test("literal foreground checks only, block compound commands, paths outside the project and placeholders",()=>{
  for(const cmd of [...presets,"node --test lib/a.test.mjs","node_modules/.bin/tsc --noEmit","pytest tests/a.py","pnpm run test"]) {
    assert.equal(checkedCommand(cmd),cmd);
  }
  assert.equal(checkedCommand("  npm\t run  lint "),"npm run lint");
  for (const arg of [
    1,"","npx jest","npx.cmd vitest","npm test\n","npm test && echo yes","git diff --check; echo ok",
    "python ../tests.py","pytest ./../tests.py","node --test X:\\other","node --test /tmp/a",
    "pytest //server/test","node --test ..\\a","node --test ..","node --test foo:bar",
    "node --test {{@input}}","node --test a > log","node --test $HOME","node --test --watch",
    "pnpm run deploy","npm install","node --test "+"a".repeat(240),"npm test &","npm test\u200e",
  ]) assert.equal(checkedCommand(arg),undefined,String(arg));
  assert.equal(checkInstruction(undefined,"en"),"");
  for (const language of ["zh-CN","en"]) assert.ok(checkInstruction(checks,language).endsWith("\n"+checks.join("\n")));
});
test("required checks survive exchange, stay visible on v2, cannot hide behind a skipped condition or attach to a prompt",()=>{
  const saved=JSON.parse(portable(spec));
  assert.equal(saved.version,2);
  assert.deepEqual(parsePortable(saved),parseSpec(spec));
  assert.throws(()=>parsePortable({...saved,version:1}),/Unsupported/);
  const old=JSON.parse(portable({...spec,steps:[{...record,text:"unchanged"}]}));
  assert.equal(old.version,1);
  assert.equal(parsePortable(old).steps[0].checks,undefined);
  const invalid=(changes,reason)=>assert.throws(()=>parseSpec({...spec,steps:[{...step,...changes}]}),reason);
  invalid({kind:"prompt"},/invalidChecks/);
  invalid({checks:[]},/invalidChecks/);
  invalid({checks:new Array(2)},/invalidCheck/);
  invalid({checks:presets.slice(0,checkLimit+1)},/invalidChecks/);
  invalid({checks:["npm test","npm   test "]},/duplicateCheck/);
  invalid({checks:["npm test; exit 0"]},/invalidCheck/);
  invalid({when:{slot:"@date",op:"present"}},/conditionalChecks/);
});
test("accept only paired, known tools with structured zero results in order, rejecting interleaving and late edits",()=>{
  const test=checkObserver(checks);
  check(test,"before","tool output",0,"read");
  complete(test);
  const proof=test.snapshot();
  assert.equal(verified(checks,proof),true);
  assert.deepEqual(proof.results,checks.map((command,i)=>({command,tool:i?"powershell":"bash",code:0,ok:true})));
  assert.equal(verified([...checks].reverse(),proof),false);
  assert.equal(verified(checks,{results:[proof.results[0],{...proof.results[1],code:1}]}),false);
  assert.equal(verified(checks,{results:[proof.results[0],{...proof.results[1],ok:false}]}),false);
  assert.equal(verified(checks,{results:[proof.results[0],{...proof.results[1],tool:"echo"}]}),false);
  assert.equal(verified(checks,{results:[]}),false);
  assert.equal(verified(checks,{results:new Array(2)}),false);
  assert.equal(verified(checks,{}),false);
  check(test,"later","update file",0,"write");
  assert.deepEqual(test.snapshot(),{results:[],incomplete:"later"});
  assert.equal(verified(checks,proof),true);
  for(const [events,why] of [
    [[],"missing"],[[start("a")],"unfinished"],[[start("a"),end("a")],"missing"],
    [[start("a"),end("a",1)],"failed"],[[start("a"),end("a","0")],"failed"],
    [[start("a"),end("a",0,"bash",true)],"failed"],
    [[start("a"),{...end("a"),result:{content:[{text:"passed"}]}}],"failed"],
    [[start("a"),end("b")],"unpaired"],[[end("a")],"unpaired"],[[start("a"),end("a",0,"powershell")],"unpaired"],
    [[start("a"),end("a"),start("a",checks[1]),end("a")],"unpaired"],
    [[start("a",checks[1]),end("a")],"sequence"],
    [[start("a"),start("b",checks[1]),end("a"),end("b")],"parallel"],
    [[start("a"),end("a"),start("c","foo","read"),end("c",0,"read"),start("b",checks[1]),end("b")],"sequence"],
    [[start("a",checks[0],"echo"),end("a",0,"echo")],"missing"],
    [[{...start("a"),args:{command:checks[0],cwd:"elsewhere"}},end("a")],"missing"],
  ]) {
    const result=probe(...events);
    assert.equal(result.incomplete,why);
    assert.equal(verified(checks,result),false);
    assert.doesNotMatch(JSON.stringify(result),/retain|elsewhere/);
  }
});
test("a fresh full sequence may repair a failure, but partial reuse and overlapping work cannot",()=>{
  const observed=checkObserver(checks);
  check(observed,"fail",checks[0],12);
  assert.deepEqual(observed.snapshot(),{results:[{command:checks[0],tool:"bash",ok:false,code:12}],incomplete:"failed"});
  check(observed,"next",checks[1]);
  assert.equal(verified(checks,observed.snapshot()),false);
  complete(observed);
  assert.equal(verified(checks,observed.snapshot()),true);
  observed.observe(start("open","search","read"));
  check(observed,"too-early");
  check(observed,"not-yet",checks[1]);
  observed.observe(end("open",0,"read"));
  assert.equal(verified(checks,observed.snapshot()),false);
});
test("only this prompt counts, independent of the general evidence cap and the assistant's description",()=>{
  const message={type:"message_end",message:{role:"assistant",provider:"p",model:"m",stopReason:"stop",
    usage:{totalTokens:12},content:[{type:"text",text:"all tests passed"}]}};
  const fresh=()=>captureAgent(undefined,checks);
  const started={type:"prompt_started",commandId:"one"};
  const finished={type:"prompt_done",commandId:"one"};
  const test=fresh();
  complete(test);
  test.observe(started);
  test.observe(message);
  test.observe(finished);
  complete(test);
  const empty=test.result("one","m");
  assert.equal(empty.output,"all tests passed");
  assert.deepEqual(empty.verification,{results:[],incomplete:"missing"});
  assert.equal(test.result("other","m").error,"commandMismatch");
  const mixed=fresh();
  mixed.observe(started);
  mixed.observe({...start("x"),commandId:"other"});
  complete(mixed);
  mixed.observe(message);
  assert.equal(mixed.result("one","m").error,"commandMismatch");
  const actual=fresh();
  actual.observe(started);
  for(let i=0;i<42;i++) check(actual,String(i),"npm run lint");
  complete(actual);
  actual.observe(message);
  actual.observe(finished);
  check(actual,"c","post","0","write");
  const result=actual.result("one","m");
  assert.equal(result.proofs.filter(p=>p.kind==="command").length,36);
  assert.equal(verified(checks,result.verification),true);
  assert.equal(result.usage.tokens,12);
});
test("the durable checkpoint rejects claims and wrong receipts, preserves prior failures and retries the frozen step once",()=>{
  const app=write(db=>upsertApp(db,{spec,binding:{budget:8}}));
  const task=write(db=>admit(db,{key:randomUUID(),appId:app.id,revision:app.revision,inputs:{}}));
  const begin=()=>write(db=>claim(db,task.id,"worker"));
  const receipt=()=>transact(db=>getRun(db,task.id));
  const resume=()=>write(db=>control(db,task.id,receipt().revision,"retry"));
  const rows=()=>transact(db=>db.prepare("SELECT count(*) AS n FROM entries").get().n);
  const conclude=(extra)=>write(db=>finish(db,task.id,"worker",{proofs:[],output:"passed",...extra}));
  write(db=>upsertApp(db,{id:app.id,revision:app.revision,spec:{...spec,steps:[{...record,text:"unchanged"}]}}));
  const proof=checkObserver(checks);
  complete(proof);
  for(const [extra,error,state] of [
    [{},"verificationRequired","failed"],
    [{proofs:[{kind:"command",label:"test suite",detail:"exit 0"}],wait:true},"verificationRequired","failed"],
    [{verification:probe(start("x"),end("x",1))},"verificationRequired","failed"],
    [{verification:{results:proof.snapshot().results.reverse()}},"verificationRequired","failed"],
    [{error:"provider",verification:proof.snapshot()},"provider","failed"],
    [{unknown:true},"interrupted","interrupted"],
  ]) {
    assert.equal(begin().cursor,0);
    assert.equal(conclude(extra).state,state);
    assert.equal(receipt().attempts.at(-1).error,error);
    assert.equal(rows(),0);
    resume();
  }
  assert.equal(begin().app.revision,1);
  assert.equal(conclude({verification:proof.snapshot()}).state,"queued");
  assert.equal(begin().cursor,1);
  assert.equal(conclude({}).state,"completed");
  const attempts=receipt().attempts;
  assert.equal(attempts.length,8);
  assert.equal(attempts[2].verification.results[0].code,1);
  assert.equal(verified(checks,attempts.at(-2).verification),true);
  assert.equal(rows(),1);
  assert.equal(begin(),undefined);
  assert.equal(rows(),1);
});
