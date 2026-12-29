import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import sharp from "sharp";
const jiti = createJiti(import.meta.url);
const { WindowSession } = await jiti.import("./session.ts");
const { desktopAction, point } = await jiti.import("./frames.ts");

const window = { appId:"a", appName:"Lab", title:"private title", windowId:"w1", pid:13 };
const image = await sharp({ create:{ width:2048, height:1280, channels:3, background:"white" } }).png().toBuffer();
function fixture(overrides={}, name="native") {
  const sent = [];
  let grants = 0;
  const backend = {
    connect: async()=>{}, close: async()=>{}, list: async()=>[window],
    capture: async()=>({ image, geometry:"valid", width:2048, height:1280 }),
    act: async(...args)=>sent.push(args), ...overrides,
  };
  const session = new WindowSession(name,backend, async()=>{ grants++; return true; });
  return { session, sent, grants:()=>grants, backend };
}

test("the IDE save-all prompt is mandatory and stale tabs cannot receive input", async () => {
  const editor = { ...window, appName: "devecostudio64", title: "active.ets - Studio" };
  let title = editor.title;
  const { backend, sent } = fixture({ list: async () => [editor],
    capture: async () => ({ image, geometry:"valid", width:2048, height:1280, title }) });
  const grants = [];
  const session = new WindowSession("native", backend, async (_, __, ___, kind) => { grants.push(kind); return !kind; });
  const observe = () => session.run("observe", {app:editor.appName});
  const frame = await observe();
  await assert.rejects(session.run("key", { frameId: frame.details.frameId, keys:["Ctrl+S"] }), /Save declined/);
  assert.deepEqual(grants, [undefined,"save-all"]);
  await assert.rejects(session.run("type", {frameId:frame.details.frameId,text:"A"}), /Stale/);
  title = "other.ets - Studio";
  const changed = await observe();
  assert.equal(changed.details.documentChanged, true);
  await assert.rejects(session.run("type", {frameId:changed.details.frameId,text:"A"}), /document changed/);
  assert.equal(sent.length, 0);
  await session.close();
});

test("LightEdit tab changes with an identical window title invalidate the frame before input", async () => {
  const editor = { ...window, appName:"devecostudio64", title:"DevEco Studio" };
  const tab = left => sharp(image).composite([{ left, top:54,
    input:{ create:{ width:162, height:3, channels:3, background:"#4a88c7" } } }]).png().toBuffer();
  const a = await tab(24), b = await tab(186);
  for (const name of ["native", "dsh"]) {
    let active = a;
    const {session,sent} = fixture({ list:async()=>[editor], capture: async()=>({
      image:active, geometry:"valid", width:2048, height:1280, title:editor.title
    }) }, name);
    const seen = await session.run("observe", {app:editor.appName});
    active = b;
    const input = {frameId:seen.details.frameId,text:"READY"};
    await assert.rejects(session.run("type", input), /Active document changed/);
    await assert.rejects(session.run("type", input), /Stale/);
    assert.equal(sent.length, 0);
    const again = await session.run("observe", {app:editor.appName,windowId:"w1"});
    await session.run("type", {...input,frameId:again.details.frameId});
    assert.equal(sent.length, 1);
    await session.close();
  }
});

test("typing and edit keys cannot reuse a selection lost while waiting for approval", async () => {
  for (const [operation, input, selection] of [["type",{text:"ok"},"caret"],["key",{keys:["Backspace"]},undefined]]) {
    let current = "range";
    const {session,sent} = fixture({capture:async()=>({image,geometry:"valid",width:2048,height:1280,selection:current})});
    const seen = await session.run("observe", {app:"Lab"});
    current = selection;
    const args = {frameId:seen.details.frameId,...input};
    await assert.rejects(session.run(operation,args), /selection changed or unavailable/);
    await assert.rejects(session.run(operation,args), /Stale/);
    assert.equal(sent.length,0);
    current = "range";
    const again = await session.run("observe", {app:"Lab"});
    await session.run(operation,{...input,frameId:again.details.frameId});
    assert.equal(sent.length,1);
    await session.close();
  }
});

test("a single visible centered button can invoke, ambiguous hits and text selections stay physical", async () => {
  const ref = { ref:"u1",left:940,top:590,width:170,height:100 };
  const buttons = [ref];
  const {session,sent} = fixture({capture: async () => ({image,geometry:"valid",width:2048,height:1280,
    buttons,controlIds:{u1:"id-1", u2:"id-2"},selection:"range"})});
  const click = async count => {
    const seen = await session.run("observe",{app:"Lab"});
    assert.equal(JSON.parse(seen.content[0].text).selection,"range");
    return session.run("click",{frameId:seen.details.frameId,x:500,y:500,count});
  };
  assert.equal((await click(1)).details.route,"uia");
  assert.deepEqual(sent[0][2],{kind:"invoke",ref:"u1"});
  assert.equal((await click(2)).details.route,"foreground");
  buttons.push({...ref,ref:"u2"});
  assert.equal((await click(1)).details.route,"foreground");
  assert.match(JSON.parse((await session.run("observe",{app:"Lab"})).content[0].text).recovery,/take over/);
  session.invalidateFrame();
  const fresh=await session.run("observe",{app:"Lab"});
  assert.equal(fresh.details.handback,true);
  assert.equal(fresh.details.recovery,undefined);
  await session.close();
});

test("only reveal window titles and capture after consent for the exact application", async()=>{
  let accessed = 0;
  const {backend} = fixture({windows:async()=>{accessed++;return [window];}});
  const session = new WindowSession("native",backend, async()=>false);
  const initial = await session.run("observe",{});
  assert.doesNotMatch(JSON.stringify(initial), /private title/);
  await assert.rejects(session.run("observe",{app:"Lab"}),/declined/);
  assert.equal(accessed,0);
  await session.close();
});

test("refuse ambiguous app names and multiple windows, issue frames for the selected window only",async()=>{
  const {session,backend,grants}=fixture({list:async()=>[window,{...window,appId:"b"}]});
  const choice=await session.run("observe",{app:"Lab"});
  assert.equal(choice.details.frameId,undefined);
  assert.equal(grants(),0);
  backend.windows=async()=>[window,{...window,windowId:"w2"},{...window,appId:"b",title:"other"}];
  const windows=await session.run("observe",{app:"a"});
  assert.doesNotMatch(windows.content[0].text,/other/);
  assert.equal(windows.details.frameId,undefined);
  assert.ok((await session.run("observe",{app:"a",windowId:"w2"})).details.frameId);
  assert.equal(grants(),1);
  await session.close();
});

test("a single normalized click maps through a zoom crop and returns a fresh frame",async()=>{
  const {session,sent,grants}=fixture();
  const first=await session.run("observe",{app:"Lab.exe"});
  assert.equal(first.details.verification,"fresh");
  assert.match(first.details.frameId, /^[a-f0-9]{16}$/);
  assert.equal(JSON.parse(first.content[0].text).frameId, first.details.frameId);
  assert.equal((await sharp(Buffer.from(first.content[1].data,"base64")).metadata()).width,1568);
  const zoom=await session.run("zoom",{frameId:first.details.frameId,x:1000,y:1000});
  assert.equal(zoom.details.verification,"cached");
  assert.equal(JSON.parse(zoom.content[0].text).changed,undefined);
  assert.match(JSON.parse(zoom.content[0].text).hint,/same capture/);
  assert.equal((await sharp(Buffer.from(zoom.content[1].data,"base64")).metadata()).width,1568);
  await assert.rejects(session.run("click",{frameId:first.details.frameId,x:0,y:0}),/Stale/);
  const result=await session.run("click",{frameId:zoom.details.frameId,x:0,y:0});
  assert.equal(result.details.dispatch,"sent");
  assert.equal(result.details.verification,"unchanged");
  assert.match(JSON.parse(result.content[0].text).hint,/fresh image/);
  assert.notEqual(result.details.frameId,zoom.details.frameId);
  assert.equal(result.content[1].type,"image");
  assert.deepEqual(sent[0].slice(0,3),[window,"valid",{kind:"click",button:"left",count:1,x:1024,y:640}]);
  await assert.rejects(session.run("click",{frameId:zoom.details.frameId,x:0,y:0}),/Stale/);
  assert.equal(sent.length,1);
  assert.equal(grants(),1);
  await session.close();
});

test("uncertain input or failed recapture cannot replay any action",async()=>{
  for(const failed of ["dispatch","capture"]) {
    const {session,backend}=fixture();
    const {details}=await session.run("observe",{app:"Lab"});
    let sent=0;
    backend.act=async()=>{ sent++; if (failed==="dispatch") throw new Error("timeout"); };
    backend.capture=async()=>{ throw new Error("detached"); };
    const params={ frameId:details.frameId, text:"text" };
    const result=await session.run("type",params);
    assert.equal(result.details.dispatch,failed==="dispatch"?"unknown":"sent");
    assert.equal(result.details.verification,"unknown");
    assert.equal(JSON.parse(result.content[0].text).verification,"unknown");
    assert.equal(result.isError,true);
    await assert.rejects(session.run("type",params),/Stale/);
    assert.equal(sent,1);
    await session.close();
  }
});

test("a failed refresh cannot authorize input from the earlier capture", async()=>{
  for (const operation of ["wait", "verify"]) {
    const {session,backend,sent}=fixture();
    const {details:{frameId}}=await session.run("observe",{app:"Lab"});
    backend.capture=async()=>{ throw new Error("detached"); };
    await assert.rejects(session.run(operation,{frameId,ms:0}),/detached/);
    await assert.rejects(session.run("click",{frameId,x:20,y:40}),/Stale/);
    assert.equal(sent.length,0);
    await session.close();
  }
});

test("deep zoom actually magnifies text and rejected arguments do not consume an unused frame", async()=>{
  const {session,sent}=fixture();
  let current=await session.run("observe",{app:"Lab"});
  for(let i=0;i<4;i++)current=await session.run("zoom",{frameId:current.details.frameId,x:0,y:0});
  const {frameId}=current.details;
  assert.equal((await sharp(Buffer.from(current.content[1].data,"base64")).metadata()).width,512);
  await assert.rejects(session.run("zoom",{frameId,x:0,y:0}),/maximum zoom/);
  await assert.rejects(session.run("key",{frameId,keys:["Alt+Tab"]}),/in-app/);
  await session.run("click",{frameId,x:1000,y:1000});
  assert.equal(sent.length,1);
  assert.equal(sent[0][2].x,127);
  assert.equal(sent[0][2].y,79);
  await session.close();
});

test("cancel or stop while awaiting consent disallows read and write", async()=>{
  let unblock;
  const {backend} = fixture({capture:async()=>assert.fail("cancelled capture")});
  const session = new WindowSession("native",backend, async()=>new Promise(resolve=>{unblock=resolve;}));
  const pending=session.run("observe",{app:"Lab"});
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(session.run("observe",{}),/in progress/);
  await session.close();
  unblock(true);
  await assert.rejects(pending,/abort/i);
  await assert.rejects(session.run("observe",{}),/abort/i);
});

test("invalid input and global keys are rejected, normalized endpoints are inside the window", ()=>{
  const crop={left:75,top:89,width:1500,height:900};
  assert.deepEqual(point(crop,1000,1000),{x:1574,y:988});
  for(const x of [-1,1001,0.1,"5",NaN]) assert.throws(()=>desktopAction("click",{x,y:5},crop));
  assert.deepEqual(desktopAction("key",{keys:["Shift+Right"]},crop), {kind:"key",keys:["Shift","Right"]});
  for(const keys of [["Win","R"],["Alt","Tab"],["Ctrl","Esc"],["a","b"],["Win+R"],["Alt+Tab"],["Ctrl+Esc"],["Ctrl++S"],["Ctrl+S","Enter"]]) assert.throws(()=>desktopAction("key",{keys},crop));
  assert.deepEqual(desktopAction("drag",{fromX:0,fromY:0,x:1000,y:1000},crop),{kind:"drag",fromX:75,fromY:89,x:1574,y:988});
});

test("lost helper requires explicit observation and fresh consent, never replays input", async()=>{
  let connected = false, starts = 0;
  const {session, grants, sent} = fixture({
    connected:()=>connected,
    connect:async()=>{ connected = true; starts++; },
    close:async()=>{ connected = false; },
  });
  const response = await session.run("observe", {app:"Lab"});
  connected = false;
  assert.equal(session.currentAppName(),undefined);
  await assert.rejects(session.run("click",{frameId:response.details.frameId,x:20,y:40}), /Connection lost/);
  assert.equal(starts,1);
  await session.run("observe",{app:"Lab"});
  assert.equal(starts,2);
  assert.equal(grants(),2);
  assert.equal(sent.length,0);
  await session.close();
});

test("only the consented app name is public and invalidating a frame requires a fresh observation", async()=>{
  const {session,grants,sent,backend}=fixture({
    list:async()=>[{...window,appName:"Lab\nStudio"}],
    windows:async()=>[{...window,appName:"private window title"}],
  });
  assert.equal(session.currentAppName(),undefined);
  await session.run("observe",{});
  assert.equal(session.currentAppName(),undefined);
  const {details:{frameId}}=await session.run("observe",{app:"a"});
  assert.equal(session.currentAppName(),"Lab Studio");
  session.invalidateFrame();
  await assert.rejects(session.run("click",{frameId,x:0,y:0}),/Stale/);
  assert.equal(sent.length,0);
  const next=await session.run("observe",{});
  assert.equal(next.details.verification,"fresh");
  assert.equal(grants(),1);
  backend.list=async()=>[{...window,appId:"b",appName:"C:\\private\\app.exe"}];
  backend.windows=async()=>[{...window,appId:"b"}];
  await session.run("observe",{app:"b"});
  assert.equal(session.currentAppName(),undefined);
  await session.close();
  assert.equal(session.currentAppName(),undefined);
});

const small = async background => ({
  image: await sharp({create:{width:400,height:300,channels:3,background}}).png().toBuffer(),
  width:400,height:300,geometry:"valid",
});
const before=await small("white");
const after=await small("lightblue");

test("two fast old captures deserve a late sample, never another dispatch",async t=>{
  t.mock.method(performance,"now",()=>0);
  let captures=0;
  const {session,sent}=fixture({capture:async()=>++captures<4 ? before : after},"dsh");
  const start=await session.run("observe",{app:"Lab"});
  const typed=await session.run("type",{frameId:start.details.frameId,text:"READY"});
  assert.equal(captures,4);
  assert.equal(sent.length,1);
  assert.equal(typed.details.dispatch,"sent");
  assert.equal(typed.details.verification,"unstable");
  assert.equal(JSON.parse(typed.content[0].text).changed,true);
  const crop=await session.run("zoom",{frameId:typed.details.frameId,x:350,y:400});
  assert.equal(captures,4);
  assert.equal(crop.details.verification,"cached");
  await assert.rejects(session.run("type",{frameId:crop.details.frameId,text:"READY"}),/Repeat blocked.*verify/);
  assert.equal(sent.length,1);
  const refreshed=await session.run("verify",{frameId:crop.details.frameId});
  assert.equal(refreshed.details.verification,"unchanged");
  assert.equal(captures,5);
  assert.equal(JSON.parse(refreshed.content[0].text).crop,undefined);
  const intentional=await session.run("type",{frameId:refreshed.details.frameId,text:"READY"});
  assert.equal(intentional.details.dispatch,"sent");
  assert.equal(sent.length,2);
  await session.close();
});

test("stable visual changes settle early but do not confirm typing or permit blind duplication",async()=>{
  let captures=0;
  const {session,sent}=fixture({capture:async()=>++captures===1 ? before : after});
  const start=await session.run("observe",{app:"Lab"});
  const typed=await session.run("type",{frameId:start.details.frameId,text:"private input"});
  assert.equal(captures,3);
  assert.equal(typed.details.verification,"changed");
  assert.equal(JSON.parse(typed.content[0].text).verification,"changed");
  assert.doesNotMatch(JSON.stringify(typed.details)+typed.content[0].text,/private input/);
  assert.match(JSON.parse(typed.content[0].text).hint,/does not confirm success/);
  await assert.rejects(session.run("type",{frameId:typed.details.frameId,text:"private input"}),/Repeat blocked/);
  assert.equal(sent.length,1);
  await session.close();
});

test("unchanged clicks are checked in original window pixels and genuine editing keys stay repeatable",async()=>{
  const {session,sent}=fixture({capture:async()=>before});
  let current=await session.run("observe",{app:"Lab"});
  const run=async(operation,input)=>current=await session.run(operation,{frameId:current.details.frameId,...input});
  await run("click",{x:1000,y:1000});
  await run("zoom",{x:1000,y:1000});
  await assert.rejects(run("click",{x:1000,y:1000}),/Repeat blocked/);
  assert.equal(sent.length,1);
  await run("wait",{ms:0});
  await run("click",{x:1000,y:1000});
  for(let i=0;i<3;i++)await run("key",{keys:["Backspace"]});
  await run("key",{keys:["Ctrl+S"]});
  await assert.rejects(run("key",{keys:["CTRL","s"]}),/Repeat blocked/);
  assert.equal(sent.length,6);
  await session.close();
});

test("Enter aliases and reordered modifiers cannot submit twice without a fresh observation", async t => {
  const {session,sent}=fixture({capture:async()=>before});
  t.after(()=>session.close());
  const start=await session.run("observe",{app:"Lab"});
  const entered=await session.run("key",{frameId:start.details.frameId,keys:["Enter"]});
  await assert.rejects(session.run("key",{frameId:entered.details.frameId,keys:["Return"]}),/Repeat blocked/);
  const refreshed=await session.run("verify",{frameId:entered.details.frameId});
  const next=await session.run("key",{frameId:refreshed.details.frameId,keys:["Ctrl+Shift+Return"]});
  await assert.rejects(session.run("key",{frameId:next.details.frameId,keys:["shift","CTRL","enter"]}),/Repeat blocked/);
  assert.equal(sent.length,2);
});

test("UIA refs rotate across captures but duplicate invokes use the private control identity", async t => {
  let sequence=0;
  const {session,sent}=fixture({capture:async()=>{
    const first="u"+(++sequence), second="u"+(++sequence);
    return {...before, controls:`[ref=${first}] Button Submit\n[ref=${second}] Button Submit`,
      controlIds:{[first]:"private-id-one",[second]:"private-id-two"}};
  }});
  t.after(()=>session.close());
  const refs=result=>[...JSON.parse(result.content[0].text).controls.matchAll(/ref=(u\d+)/g)].map(match=>match[1]);
  const start=await session.run("observe",{app:"Lab"});
  const invoked=await session.run("invoke",{frameId:start.details.frameId,ref:refs(start)[0]});
  assert.equal(invoked.details.verification,"unchanged");
  assert.doesNotMatch(JSON.stringify(invoked),/private-id/);
  assert.notEqual(refs(start)[0],refs(invoked)[0]);
  const [same,other]=refs(invoked);
  await assert.rejects(session.run("invoke",{frameId:invoked.details.frameId,ref:same}),/Repeat blocked/);
  await session.run("invoke",{frameId:invoked.details.frameId,ref:other});
  assert.deepEqual(sent.map(entry=>entry[2].ref),[refs(start)[0],other]);
});

test("another invoke needs a fresh observation when the control identity is unavailable", async t => {
  const {session,sent}=fixture({capture:async()=>before});
  t.after(()=>session.close());
  const start=await session.run("observe",{app:"Lab"});
  const invoked=await session.run("invoke",{frameId:start.details.frameId,ref:"u1"});
  const zoom=await session.run("zoom",{frameId:invoked.details.frameId,x:500,y:500});
  await assert.rejects(session.run("invoke",{frameId:zoom.details.frameId,ref:"u4"}),/Repeat blocked/);
  assert.equal(sent.length,1);
  const fresh=await session.run("verify",{frameId:zoom.details.frameId});
  await session.run("invoke",{frameId:fresh.details.frameId,ref:"u5"});
  assert.equal(sent.length,2);
});

test("cancelling post-action sampling disallows more captures and invalidates the source frame",async()=>{
  let captures=0;
  const stop=new AbortController();
  const {session,sent}=fixture({capture:async()=>{
    if(++captures===2)stop.abort();
    return before;
  }});
  const {details:{frameId}}=await session.run("observe",{app:"Lab"});
  await assert.rejects(session.run("click",{frameId,x:10,y:10},stop.signal),/abort/i);
  await assert.rejects(session.run("click",{frameId,x:10,y:10}),/Stale/);
  assert.equal(sent.length,1);
  assert.equal(captures,2);
  await session.close();
});
