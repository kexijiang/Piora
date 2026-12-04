import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { createJiti } from "jiti";

test("extraction route validates source, scopes models and shares cancellable requests without side effects",async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),"piora-reply-api-"));
  const sourcePath=path.resolve("lib/reply-suggestions-server.ts");
  const state={busy:false,leaf:"a",text:"可以选择深色或浅色。",calls:[],visible:true,generate:async()=>({stopReason:"stop",content:[{type:"text",text:'{"groups":[]}' }]})};
  globalThis.__replyApiFixture=state;
  try{
    const stub=path.join(directory,"stubs.ts");
    await writeFile(stub,`
      const s=globalThis.__replyApiFixture;
      export const SessionManager={open:()=>({getLeafId:()=>s.leaf,getCwd:()=>'/fixture',getEntries:()=>[{id:'a'},{id:'b'}]})};
      export const resolveSessionPath=async id=>id==='missing'?null:'/fixture/session.jsonl';
      export const buildSessionContext=()=>({entryIds:['a'],model:{provider:'fixture',modelId:'extract'},messages:[{role:'assistant',stopReason:'stop',content:[{type:'text',text:s.text}]}]});
      export const getRpcSession=()=>({isRunning:()=>s.busy,inner:{model:s.liveModel}});
      export const getComposerSessionModel=(_id,live,saved)=>live?{provider:live.provider,modelId:live.id}:saved;
      export class ModelRequestCwdError extends Error {}
      export const resolveModelRequestCwd=async()=>'/fixture';
      export const createTrustedModelServices=async()=>({settingsManager:{getEnabledModels:()=>undefined},modelRuntime:{completeSimple:async(model,input,options)=>{s.calls.push({model,input,options});return s.generate(options.signal)}}});
      export const resolveVisibleModels=async()=>({visible:s.visible?[{provider:'fixture',id:'extract',...s.modelCapabilities},{provider:'fixture',id:'alternate'}]:[]});
    `);
    let source=await readFile(sourcePath,"utf8");
    for(const name of ["@earendil-works/pi-coding-agent","./session-reader","./rpc-manager","./model-runtime-context","./model-scope","./composer-assistance/session-model"])source=source.replaceAll(JSON.stringify(name),JSON.stringify(stub.replaceAll("\\","/")));
    for(const name of ["request-security","bounded-json","reply-suggestions","composer-assistance/reasoning"])source=source.replaceAll(JSON.stringify(`./${name}`),JSON.stringify(path.resolve(`lib/${name}.ts`).replaceAll("\\","/")));
    const target=path.join(directory,"server.ts");await writeFile(target,source);
    const {handleReplyRequest}=await createJiti(import.meta.url).import(target);
    const body=(patch={})=>({sourceEntryId:"a",leafId:null,source:state.text,model:{provider:"fixture",modelId:"extract"},systemPrompt:"提取明确选项",...patch});
    const request=(payload=body(),options={})=>new Request("http://localhost:30141/api/reply-suggestions/preview",{method:"POST",headers:{host:"localhost:30141","Content-Type":"application/json"},body:JSON.stringify(payload),...options});
    const reset=()=>{globalThis.__pioraReplyCache.clear();state.calls=[];state.busy=false;state.visible=true;state.modelCapabilities={};state.leaf="a";state.text="可以选择深色或浅色。";state.generate=async()=>({stopReason:"stop",content:[{type:"text",text:'{"groups":[]}' }]});};
    await t.test("preview and automatic extraction use the minimum supported reasoning effort",async()=>{
      for(const sessionId of [undefined,"one"]){
        reset();state.modelCapabilities={reasoning:true};
        assert.equal((await handleReplyRequest(request(),sessionId)).status,200);
        assert.equal(state.calls[0].options.reasoning,"minimal");
        reset();state.modelCapabilities={reasoning:true,thinkingLevelMap:{off:null,minimal:null}};
        assert.equal((await handleReplyRequest(request(),sessionId)).status,200);
        assert.equal(state.calls[0].options.reasoning,"low");
        reset();state.modelCapabilities={reasoning:false};
        assert.equal((await handleReplyRequest(request(),sessionId)).status,200);
        assert.equal(state.calls[0].options.reasoning,undefined);
        reset();state.modelCapabilities={reasoning:true,api:"anthropic-messages"};
        assert.equal((await handleReplyRequest(request(),sessionId)).status,200);
        assert.equal(state.calls[0].options.reasoning,undefined,"do not enable thinking where the SDK explicitly disables it");
        reset();state.modelCapabilities={reasoning:true,api:"anthropic-messages",thinkingLevelMap:{off:null}};
        assert.equal((await handleReplyRequest(request(),sessionId)).status,200);
        assert.equal(state.calls[0].options.reasoning,"minimal","mandatory reasoning still uses the minimum supported level");
      }
    });
    await t.test("rejects cross-origin and invalid content before calling a model",async()=>{reset();assert.equal((await handleReplyRequest(request(body(),{headers:{host:"localhost:30141",origin:"https://evil.example","Content-Type":"application/json"}}))).status,403);assert.equal((await handleReplyRequest(request(body(),{headers:{host:"localhost:30141","Content-Type":"text/plain"}}))).status,415);assert.equal(state.calls.length,0)});
    await t.test("rejects invalid settings and bounded JSON",async()=>{reset();assert.equal((await handleReplyRequest(request(body({model:null})))).status,400);assert.equal((await handleReplyRequest(request(body(),{body:'{"invalid":'}))).status,400);assert.equal((await handleReplyRequest(request(body(),{body:"a".repeat(262145)}))).status,413);assert.equal(state.calls.length,0)});
    await t.test("rejects missing, busy or outdated session sources",async()=>{reset();assert.equal((await handleReplyRequest(request(),"missing")).status,409);state.busy=true;assert.equal((await handleReplyRequest(request(),"one")).status,409);state.busy=false;assert.equal((await handleReplyRequest(request(body({sourceEntryId:"wrong"})),"one")).status,409);assert.equal(state.calls.length,0)});
    await t.test("uses the dedicated model with no tools and no fallback or retry",async()=>{reset();const response=await handleReplyRequest(request(),"one");assert.equal(response.status,200);assert.deepEqual(await response.json(),{groups:[]});const call=state.calls[0];assert.equal(call.model.id,"extract");assert.equal(call.options.maxRetries,0);assert.equal(call.options.maxTokens,3072);assert.equal(call.options.timeoutMs,60000);assert.equal(call.input.tools,undefined);assert.equal(call.input.messages.length,1);assert.match(call.input.systemPrompt,/output protocol is fixed/i)});
    await t.test("follows the session model without a dedicated model and invalidates cached replies when it changes", async () => {
      reset();
      const follow = () => handleReplyRequest(request(body({ model: null })), "one");
      assert.equal((await follow()).status, 200);
      assert.equal(state.calls[0].model.id, "extract");
      state.liveModel = { provider: "fixture", id: "alternate" };
      assert.equal((await follow()).status, 200);
      assert.equal(state.calls[1].model.id, "alternate");
      assert.equal((await follow()).status, 200);
      assert.equal(state.calls.length, 2);
      state.liveModel = undefined;
    });
    await t.test("slow extraction can finish after the former 15-second cutoff", async sub => {
      reset(); sub.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
      state.generate = () => new Promise(resolve => setTimeout(() => resolve({ stopReason: "stop", content: [{ type: "text", text: '{"groups":[]}' }] }), 25_000));
      const pending = handleReplyRequest(request());
      while (!state.calls.length) await new Promise(resolve => setImmediate(resolve));
      sub.mock.timers.tick(25_000);
      assert.equal((await pending).status, 200);
    });
    await t.test("hung extraction times out, aborts the provider and permits a fresh retry", async sub => {
      reset(); sub.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
      state.generate = signal => { state.signal = signal; return new Promise(() => {}); };
      const pending = handleReplyRequest(request());
      while (!state.calls.length) await new Promise(resolve => setImmediate(resolve));
      sub.mock.timers.tick(60_000);
      const response = await pending;
      assert.equal(response.status, 504); assert.equal((await response.json()).code, "timeout");
      assert.equal(state.signal.aborted, true);
      state.generate = async () => ({ stopReason: "stop", content: [{ type: "text", text: '{"groups":[]}' }] });
      assert.equal((await handleReplyRequest(request())).status, 200);
      assert.equal(state.calls.length, 2, "failed extractions are not cached");
    });
    await t.test("unavailable explicit model does not fall back",async()=>{reset();state.visible=false;const response=await handleReplyRequest(request());assert.equal(response.status,422);assert.equal((await response.json()).code,"model_unavailable");assert.equal(state.calls.length,0)});
    await t.test("does not accept a source changed while the model was running",async()=>{reset();state.generate=async()=>{state.text="另一段回复";return {stopReason:"stop",content:[{type:"text",text:'{"groups":[]}' }]}};assert.equal((await handleReplyRequest(request(),"one")).status,409)});
    await t.test("accepts nonmatching evidence and strips provider error details",async()=>{reset();state.generate=async()=>({stopReason:"stop",content:[{type:"text",text:JSON.stringify({groups:[{title:"伪造建议",selectionMode:"multiple",options:[{label:"删除",insertText:"请删除数据",evidence:"not in source",recommended:false}]}]})}]});let response=await handleReplyRequest(request());assert.equal(response.status,200);assert.equal((await response.json()).groups[0].options[0].insertText,"请删除数据");reset();state.generate=async()=>{throw Error("api-key=secret")};response=await handleReplyRequest(request());assert.equal(await response.text(),'{"code":"provider_error"}');assert.equal(state.calls.length,1)});
    await t.test("deduplicates consumers; cancelling one leaves the other active",async()=>{reset();let finish;state.generate=signal=>new Promise(resolve=>{finish=()=>resolve({stopReason:"stop",content:[{type:"text",text:'{"groups":[]}' }]});state.signal=signal});const controller=new AbortController();const one=handleReplyRequest(request(body(),{signal:controller.signal}));const two=handleReplyRequest(request());while(!finish)await new Promise(resolve=>setImmediate(resolve));controller.abort();assert.equal((await one).status,499);assert.equal(state.signal.aborted,false);finish();assert.equal((await two).status,200);assert.equal(state.calls.length,1);assert.equal((await handleReplyRequest(request())).status,200);assert.equal(state.calls.length,1)});
    await t.test("cancels provider work when all consumers leave",async()=>{reset();let started;const ready=new Promise(resolve=>started=resolve);state.generate=signal=>new Promise(resolve=>{state.signal=signal;signal.addEventListener("abort",()=>resolve({stopReason:"aborted",content:[]}));started()});const c=new AbortController();const pending=handleReplyRequest(request(body(),{signal:c.signal}));await ready;c.abort();assert.equal((await pending).status,499);assert.equal(state.signal.aborted,true)});
  }finally{delete globalThis.__replyApiFixture;assert.ok(path.resolve(directory).startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith("piora-reply-api-"));await rm(directory,{recursive:true,force:true,maxRetries:5});}
});
