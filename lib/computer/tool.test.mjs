import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { default: register } = await jiti.import("../../extensions/piora-computer.ts");
const { getComputerControl } = await jiti.import("../computer-control.ts");
const { NativeDesktopBackend } = await jiti.import("./native.ts");
const { beginPromptRun, finishPromptRun } = await jiti.import("../prompt-run-registry.ts");
const { writeRuntimePromptSettings } = await jiti.import("../prompt-runtime/settings.ts");
const { writeConfiguredImageInput } = await jiti.import("../model-capabilities.ts");

const model = { provider: "fixture", id: "vision", input: ["text", "image"] };
const both = ["computer_control", "browser"];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "piora-computer-guidance-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  const runtime = getComputerControl();
  let selected = "native", tool, hook;
  t.mock.method(runtime, "state", () => ({ selected }));
  register({
    registerTool: definition => { tool = definition; },
    on: (event, handler) => { if (event === "before_agent_start") hook = handler; },
  });
  function prompt(selectedTools = both, hiddenTools = [], appendSystemPrompt = "") {
    const options = { selectedTools, hiddenTools, appendSystemPrompt };
    assert.equal(hook({ systemPromptOptions: options }, { model }), undefined);
    return options.appendSystemPrompt;
  }
  return { runtime, prompt, tool, dir, select: backend => { selected = backend; } };
}

test("computer guidance follows the active tools, backend and prompt settings on each turn", t => {
  const { prompt, select, dir } = fixture(t);
  const native = prompt();
  assert.match(native, /browser DOM snapshot refs.*unless a desktop window/);
  assert.match(native, /prefer invoke\(ref\).*UIA/);
  assert.match(native, /focus.*before typing.*observe again.*verify before zoom/);
  assert.ok(native.length < 560);
  assert.equal(prompt(both, [], native), native);
  assert.doesNotMatch(prompt(["computer_control"]), /browser/);
  assert.doesNotMatch(prompt(both, ["browser"]), /browser/);
  assert.equal(prompt(both, ["computer_control"]), "");
  select("dsh");
  const dsh = prompt();
  assert.match(dsh, /DSH.*image coordinates.*No invoke/);
  assert.doesNotMatch(dsh, /Native|UIA/);
  writeRuntimePromptSettings({ mergeCompact: false, extensions: { browser: false } }, dir);
  const expanded = prompt();
  assert.match(expanded, /<piora_capability name="computer_control">\n.*DSH/);
  assert.doesNotMatch(expanded, /browser|piora_runtime/);
  select("legacy");
  assert.match(prompt(), /Windows-MCP.*operation="help".*UIA/);
  assert.doesNotMatch(prompt(), /frameId|observe|invoke/);
  writeRuntimePromptSettings({ extensions: { computer: false } }, dir);
  assert.equal(prompt(), "");
});

test("window help, missing image support and unsupported DSH invoke leave desktop ownership untouched", async t => {
  const { runtime, prompt, select, tool, dir } = fixture(t);
  const sessionId = "computer-guidance";
  const identity = beginPromptRun(sessionId);
  const claim = t.mock.method(runtime, "claim");
  const windowCall = t.mock.method(runtime, "windowCall", async () => ({ content: [], details: {} }));
  const execute = operation => tool.execute(operation, { operation }, undefined, undefined, {
    sessionManager: { getSessionId: () => sessionId }, model, hasUI: false,
  });
  const help = async () => JSON.parse((await execute("help")).content[0].text);
  try {
    assert.match((await help()).invoke, /current controls/);
    select("dsh");
    const dsh = await help();
    assert.equal(dsh.backend, "dsh");
    assert.equal(dsh.invoke, undefined);
    assert.doesNotMatch(dsh.actions, /invoke/);
    await assert.rejects(execute("invoke"), /DSH.*image coordinates/);
    writeConfiguredImageInput(model.provider, model.id, false, dir);
    assert.match(prompt(), /requires image input/);
    assert.doesNotMatch(prompt(), /browser|operation="observe"/);
    await assert.rejects(execute("observe"), /vision-capable/);
    assert.equal(claim.mock.callCount(), 0);
    assert.equal(windowCall.mock.callCount(), 0);
    writeConfiguredImageInput(model.provider, model.id, true, dir);
    await execute("observe");
    assert.deepEqual(claim.mock.calls[0].arguments, [identity.runId, sessionId, "fixture/vision"]);
    assert.equal(windowCall.mock.callCount(), 1);
  } finally {
    await finishPromptRun(identity, "destroy");
  }
});

test("changing the receiving model cannot reuse window consent for the same prompt", async t => {
  const { runtime, tool } = fixture(t);
  const sessionId = "computer-recipient";
  const identity = beginPromptRun(sessionId);
  const backend = NativeDesktopBackend.prototype;
  const target = { appId: "lab", appName: "Lab", windowId: "one", title: "Private" };
  const confirmations = [];
  let reads = 0;
  t.mock.method(backend, "connect", async () => {});
  t.mock.method(backend, "connected", () => true);
  t.mock.method(backend, "list", async () => [target]);
  t.mock.method(backend, "windows", async () => { reads++; return [target, { ...target, windowId: "two" }]; });
  t.mock.method(backend, "capture", async () => assert.fail("not selecting a window"));
  const execute = (operation, current) => tool.execute(operation, { operation, input: { app: "Lab" } }, undefined, undefined, {
    sessionManager: { getSessionId: () => sessionId }, model: current, hasUI: true,
    ui: { async confirm(_title, description) { confirmations.push(description); return true; } },
  });
  const backup = { ...model, id: "another" };
  try {
    assert.equal(runtime.selected, "native");
    await execute("observe", model);
    await execute("observe", model);
    assert.equal(confirmations.length, 1);
    assert.match(confirmations[0], /fixture\/vision/);
    await assert.rejects(execute("observe", backup), /release/i);
    assert.equal(reads, 2);
    await execute("release", backup);
    await execute("observe", backup);
    assert.equal(confirmations.length, 2);
    assert.match(confirmations[1], /fixture\/another/);
    assert.equal(reads, 3);
  } finally {
    await finishPromptRun(identity, "destroy");
  }
});
