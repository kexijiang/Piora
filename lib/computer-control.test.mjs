import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { ComputerControlRuntime, compactComputerContent } = await jiti.import("./computer-control.ts");
const { default: register } = await jiti.import("../extensions/piora-computer.ts");
const { estimateToolDefinitionPromptTokens } = await jiti.import("./tool-definition-budget.ts");
const { writeRuntimePromptSettings } = await jiti.import("./prompt-runtime/settings.ts");

test("a clean profile defaults to Native and retains an explicit DSH selection across runtimes", async t => {
  const { saveBackend } = await jiti.import("./computer/backends.ts");
  const dir = mkdtempSync(join(tmpdir(), "piora-backend-selection-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(new ComputerControlRuntime().state().selected, "native");
  saveBackend("dsh");
  assert.equal(new ComputerControlRuntime().state().selected, "dsh");
  saveBackend("native");
  assert.equal(new ComputerControlRuntime().state().selected, "native");
});

test("computer schemas use a single compact model entry", () => {
  const tools = []; register({ registerTool: (tool) => tools.push(tool) });
  assert.equal(tools.length, 1); assert.ok(estimateToolDefinitionPromptTokens(tools) < 600);
  const schema = tools[0].parameters.properties.input.properties;
  assert.equal(schema.frameId.type, "string");
  assert.deepEqual([schema.x.minimum, schema.y.maximum], [0, 1000]);
  assert.equal(schema.use_vision.type, "boolean");
});

test("image blocking stops desktop capture before extension execution, without blocking release", async () => {
  const { ToolPermissionBridge } = await jiti.import("./rpc/tool-permission-bridge.ts");
  const runner = { hasHandlers:()=>true, emitToolCall:async()=>({block:true,reason:"reached runner"}) };
  const inner = { settingsManager:{getBlockImages:()=>true}, extensionRunner:runner };
  const bridge = new ToolPermissionBridge({ getInner:()=>inner, getAbortGeneration:()=>0, getActivePromptRunId:()=>"x" });
  bridge.installToolPermissions();
  const invoke = operation=>runner.emitToolCall({toolName:"computer_control",input:{operation}});
  assert.match((await invoke("observe")).reason,/blockImages/);
  assert.match((await invoke("click")).reason,/blockImages/);
  assert.equal((await invoke("release")).reason,"reached runner");
  assert.equal((await invoke("stop")).reason,"reached runner");
});

test("computer extension asks for app access even without tool approvals, and releases on prompt end", async t => {
  const { beginPromptRun, finishPromptRun } = await jiti.import("./prompt-run-registry.ts");
  const { getComputerControl } = await jiti.import("./computer-control.ts");
  const sessionId = "desktop-tool-smoke";
  const dir = mkdtempSync(join(tmpdir(), "piora-window-ext-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const runtime = getComputerControl();
  const tools = [];
  register({registerTool:tool=>tools.push(tool)});
  const identity = beginPromptRun(sessionId,{uiLocale:"zh-CN"});
  t.after(()=>finishPromptRun(identity,"destroy"));
  const approvals=[];
  const ctx={ hasUI:true, sessionManager:{getSessionId:()=>sessionId}, model:{provider:"deepseek", id:"deepseek-flash", input:["text","image"]},
    ui:{confirm:async(...args)=>{approvals.push(args);return false;}} };
  t.mock.method(runtime,"windowCall",async(owner, operation, input, ask)=>{
    assert.equal(owner,identity.runId);
    assert.equal(operation,"observe");
    assert.equal(await ask(input.app,"app-id"),false);
    return {content:[],details:{}};
  });
  const call=()=>tools[0].execute("t1",{operation:"observe",input:{app:"Lab"}},new AbortController().signal,undefined,ctx);
  await call();
  assert.match(approvals[0][0],/Lab/);
  assert.match(approvals[0][1],/deepseek\/deepseek-flash/);
  assert.ok(approvals[0][2].signal);
  ctx.hasUI=false;
  await call();
  assert.equal(approvals.length,1);
  await assert.rejects(runtime.select("dsh"),/Release/);
  assert.equal(runtime.state().claimed,true);
  await finishPromptRun(identity,"idle");
  assert.equal(runtime.state().claimed,false);
});

test("enabled computer tools enter new coding sessions and announce desktop access only while selected", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "piora-computer-ext-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  const { buildSessionCapabilityCatalog, createSessionCapabilityPolicy } = await jiti.import("./session-capabilities.ts");
  const tools = []; let beforeStart;
  register({ registerTool: (tool) => tools.push(tool), on: (event, handler) => { if (event === "before_agent_start") beforeStart = handler; } });
  const catalog = buildSessionCapabilityCatalog(tools, "normal");
  assert.ok(createSessionCapabilityPolicy(undefined, catalog, "normal").enabledCapabilityIds.includes("tool:computer_control"));
  assert.deepEqual(createSessionCapabilityPolicy({ preset: "custom", enabledCapabilityIds: [] }, catalog, "normal").enabledCapabilityIds, []);
  assert.deepEqual(createSessionCapabilityPolicy(undefined, [], "normal").enabledCapabilityIds, []);

  const event = { systemPrompt: "CUSTOM", systemPromptOptions: { selectedTools: ["computer_control"], appendSystemPrompt: "" } };
  assert.equal(beforeStart(event), undefined);
  assert.match(event.systemPromptOptions.appendSystemPrompt, /<piora_runtime>/);
  assert.match(event.systemPromptOptions.appendSystemPrompt, /- computer_control:.*operation="help"/);

  const unselected = { systemPrompt: "CUSTOM", systemPromptOptions: { selectedTools: [], appendSystemPrompt: "" } };
  assert.equal(beforeStart(unselected), undefined);
  assert.equal(unselected.systemPromptOptions.appendSystemPrompt, "");

  writeRuntimePromptSettings({ extensions: { computer: false } }, dir);
  const disabled = { systemPrompt: "CUSTOM", systemPromptOptions: { selectedTools: ["computer_control"], appendSystemPrompt: "" } };
  assert.equal(beforeStart(disabled), undefined);
  assert.equal(disabled.systemPromptOptions.appendSystemPrompt, "");
});
test("desktop output is bounded and cannot forward arbitrary MCP resource blocks", () => {
  const content = compactComputerContent([{ type: "text", text: "x".repeat(20000) }, { type: "resource", resource: { uri: "file:///private" } }, { type: "image", data: "abc", mimeType: "image/png" }, { type: "image", data: "def", mimeType: "image/png" }]);
  assert.equal(content.length, 2); assert.ok(content[0].text.length < 12100);
});
test("one owner controls the desktop; emergency stop persists until manually resumed", async () => {
  const runtime = new ComputerControlRuntime();
  runtime.claim("one"); assert.throws(() => runtime.claim("two"), /Another task/);
  await runtime.release("two"); assert.throws(() => runtime.claim("two"), /Another task/);
  await runtime.stop(); assert.equal(runtime.state().stopped, true);
  await assert.rejects(() => runtime.connect(), /stopped/);
  runtime.resume(); assert.equal(runtime.state().stopped, false);
});

test("desktop calls forward exact operation arguments and propagate backend failure", async (context) => {
  const runtime = new ComputerControlRuntime();
  const connect = context.mock.method(runtime, "connect", async () => {});
  const calls = [];
  runtime.client = { callTool: async (input) => { calls.push(input); return { isError: true, content: [{ type: "text", text: "target missing" }] }; } };
  runtime.tools = [{ name: "Click", inputSchema: { type: "object" } }];
  runtime.claim("one");
  runtime.uiaObserved = true; runtime.visualObserved = true;
  const result = await runtime.call("one", "Click", { loc: [10, 20] });
  assert.equal(connect.mock.callCount(), 1);
  assert.deepEqual(calls, [{ name: "Click", arguments: { loc: [10, 20] } }]);
  assert.equal(result.isError, true);
  await runtime.release("one");
});

test("failed desktop actions disconnect and are never automatically replayed", async (context) => {
  const runtime = new ComputerControlRuntime(); let calls = 0;
  const connect = context.mock.method(runtime, "connect", async () => {});
  runtime.client = { callTool: async () => { calls++; throw new Error("timeout"); } };
  runtime.tools = [{ name: "Click", inputSchema: { type: "object" } }];
  runtime.claim("one");
  runtime.uiaObserved = true; runtime.visualObserved = true;
  await assert.rejects(() => runtime.call("one", "Click", {}), /timeout/);
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(calls, 1); assert.equal(runtime.state().connected, false);
  runtime.claim("two");
});

test("coordinate actions require UIA inspection and a fresh visual observation", async (context) => {
  const runtime = new ComputerControlRuntime(); let calls = 0;
  context.mock.method(runtime, "connect", async () => {});
  runtime.client = { callTool: async () => { calls++; return { content: [] }; } };
  runtime.tools = [{ name: "Click", inputSchema: { type: "object" } }];
  await assert.rejects(() => runtime.call("one", "Click", { loc: [10, 20] }), /Inspect UIA controls/);
  assert.equal(calls, 0);
});

test("UIA mutations require a current observation of the same window", async (context) => {
  const runtime = new ComputerControlRuntime(); const calls = [];
  context.mock.method(runtime, "connect", async () => {});
  runtime.uia.call = async (name, input) => { calls.push({ name, input }); return { content: [{ type: "text", text: "{}" }], isError: false }; };
  await assert.rejects(() => runtime.call("one", "uia_invoke", { hwnd: 10, selector: "btn-save-abcd", action: "invoke" }), /Inspect or find/);
  await runtime.call("one", "uia_inspect", { hwnd: "0xa" });
  await runtime.call("one", "uia_invoke", { hwnd: 10, selector: "btn-save-abcd", action: "invoke" });
  await assert.rejects(() => runtime.call("one", "uia_set_value", { hwnd: 11, selector: "txt-name-abcd", value: "hello" }), /Inspect or find/);
  assert.deepEqual(calls.map(({ name }) => name), ["uia_inspect", "uia_invoke"]);
});

test("screenshot fallback requires target UIA inspection and display inventory", async (context) => {
  const runtime = new ComputerControlRuntime(); const calls = [];
  context.mock.method(runtime, "connect", async () => {});
  runtime.uia.call = async () => ({ content: [{ type: "text", text: "{}" }], isError: false });
  const client = { callTool: async ({ name }) => { calls.push(name); return { content: name === "Screenshot" ? [{ type: "image", data: "abc", mimeType: "image/png" }] : [] }; } };
  const tools = ["DisplayInventory", "Screenshot"].map((name) => ({ name, inputSchema: { type: "object" } }));
  runtime.client = client; runtime.tools = tools;
  await runtime.call("one", "uia_inspect", { hwnd: 10 });
  await assert.rejects(() => runtime.call("one", "Screenshot", {}), /DisplayInventory/);
  runtime.client = client; runtime.tools = tools;
  await runtime.call("one", "uia_inspect", { hwnd: 10 });
  await runtime.call("one", "DisplayInventory", {});
  const screenshot = await runtime.call("one", "Screenshot", {});
  assert.equal(screenshot.content[0].type, "image");
  assert.deepEqual(calls, ["DisplayInventory", "Screenshot"]);
});

test("desktop connection enforces host support before opening the backend", async (context) => {
  const runtime = new ComputerControlRuntime();
  const open = context.mock.method(runtime, "open", async () => {});
  if (process.platform === "win32") {
    await runtime.connect();
    assert.equal(open.mock.callCount(), 1);
  } else {
    await assert.rejects(() => runtime.connect(), /Windows only/);
    assert.equal(open.mock.callCount(), 0);
  }
});
