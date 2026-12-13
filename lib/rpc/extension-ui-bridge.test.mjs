import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { ExtensionUiBridge } = await jiti.import("./extension-ui-bridge.ts");

function createBridge(overrides = {}) {
  const events = [];
  const phases = [];
  let alive = true;
  let stopping = false;
  let abortGeneration = 0;

  const bridge = new ExtensionUiBridge({
    isAlive: () => alive,
    isStopping: () => stopping,
    getAbortGeneration: () => abortGeneration,
    getInner: () => ({ agent: {}, navigateTree: async () => ({ cancelled: false }), reload: async () => {}, extensionRunner: {} }),
    getPermissionParentUi: () => undefined,
    getSubagentUiSignal: () => new AbortController().signal,
    getChatCommandActivity: () => ({
      commandId: "cmd_test",
      phase: (p) => phases.push(p),
      fail: () => {},
    }),
    emit: (event) => events.push(event),
    applyForcedEmptySystemPrompt: () => {},
    ...overrides,
  });

  return {
    bridge,
    events,
    phases,
    setAlive: (v) => { alive = v; },
    setStopping: (v) => { stopping = v; },
    bumpAbort: () => { abortGeneration += 1; },
  };
}

test("ExtensionUiBridge resolves confirm responses and releases tool approvals in bulk", async () => {
  const { bridge, events } = createBridge();
  const ui = bridge.createExtensionUiContext();

  const regularConfirm = ui.confirm("Normal", "Proceed?");
  const approval = bridge.requestExtensionUi(
    { method: "confirm", toolApproval: true, title: "bash", message: "Run ls" },
    "deny",
    (response) => ("confirmed" in response && response.confirmed ? "once" : "deny"),
  );

  assert.equal(bridge.hasPendingApproval(), true);
  assert.equal(bridge.getPendingUiRequests().length, 2);

  // Bulk release resolves only toolApproval prompts, leaving ordinary confirms open.
  bridge.releaseToolApprovals();
  assert.equal(await approval, "once");
  assert.equal(bridge.getPendingUiRequests().length, 1);

  const remaining = bridge.getPendingUiRequests()[0];
  const response = { type: "extension_ui_response", id: remaining.id, confirmed: true };
  assert.equal(bridge.resolveExtensionUiResponse(response), "answered");
  assert.equal(await regularConfirm, true);
  assert.equal(bridge.resolveExtensionUiResponse(response), "unavailable");
  assert.equal(bridge.hasPendingApproval(), false);
  assert.ok(events.some((e) => e.method === "close" && e.reason === "answered"));
});

test("ExtensionUiBridge cancels pending requests via AbortSignal and destroy", async () => {
  const { bridge } = createBridge();
  const ui = bridge.createExtensionUiContext();
  const controller = new AbortController();

  const abortedPrompt = ui.input("Name?", undefined, { signal: controller.signal });
  controller.abort();
  assert.equal(await abortedPrompt, undefined);

  const pendingOnDestroy = ui.select("Pick", ["a", "b"]);
  bridge.cancelAllForDestroy();
  assert.equal(await pendingOnDestroy, undefined);
  assert.equal(bridge.hasPendingApproval(), false);
});

test("ExtensionUiBridge renders custom headless TUI, forwards input, and disposes on done", async () => {
  const { bridge, events } = createBridge();
  const ui = bridge.createExtensionUiContext();
  let disposed = false;

  const resultPromise = ui.custom((_tui, _theme, _kb, done) => {
    let text = "initial";
    return {
      render: () => [text],
      handleInput: (data) => {
        text = `got:${data}`;
        if (data === "enter") done("selected");
      },
      dispose: () => { disposed = true; },
    };
  });

  await new Promise((resolve) => setImmediate(resolve));
  const pending = bridge.getPendingUiRequests();
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].lines, ["initial"]);

  bridge.handleExtensionUiInput(pending[0].id, "x");
  assert.deepEqual(bridge.getPendingUiRequests()[0].lines, ["got:x"]);

  bridge.handleExtensionUiInput(pending[0].id, "enter");
  assert.equal(await resultPromise, "selected");
  assert.equal(disposed, true);
  assert.equal(bridge.hasPendingApproval(), false);
  assert.ok(events.some((e) => e.method === "custom" && e.closed === true));
});

test("a question starts its own clock only at the front, stale card presence cannot pause its successor", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
  const { bridge,events } = createBridge();
  const ui = bridge.createExtensionUiContext();
  const ask = title => bridge.requestExtensionUi({method:"request_user_input",title,questions:[]},
    "cancelled", result => result.answers, 300, undefined,"timeout");
  const command = ui.confirm("Run","Please check",{timeout:5000});
  const first = ask("First");
  const next = ask("Second");
  const short = ui.input("Short extension deadline","",{timeout:60});
  const [op,a,b,input] = bridge.getPendingUiRequests();
  assert.equal(a.paused,true);
  assert.equal(a.expiresAt,undefined);
  assert.equal(b.paused,true);
  assert.equal(b.expiresAt,undefined);
  t.mock.timers.tick(500);
  assert.equal(await short,undefined,"ordinary extension expiry still applies");
  assert.ok(events.some(e=>e.method==="close" && e.id===input.id && e.reason==="timeout"));
  assert.deepEqual(bridge.getPendingUiRequests().map(r=>r.id),[op.id,a.id,b.id]);
  assert.equal(bridge.resolveExtensionUiResponse({id:op.id,confirmed:false}),"answered");
  assert.equal(await command,false);
  assert.equal(bridge.getPendingUiRequests()[0].expiresAt,1800);
  t.mock.timers.tick(120);
  bridge.setUserInputPresented(false,a.id);
  t.mock.timers.tick(2500);
  assert.equal(bridge.getPendingUiRequests()[0].expiresAt,undefined);
  assert.equal(bridge.getPendingUiRequests()[1].expiresAt,undefined);
  bridge.setUserInputPresented(true,a.id);
  assert.equal(bridge.getPendingUiRequests()[0].expiresAt,Date.now()+180);
  const answers = { choice:["b"] };
  assert.equal(bridge.resolveExtensionUiResponse({id:a.id,answers}),"answered");
  assert.deepEqual(await first,answers);
  const last = bridge.getPendingUiRequests()[0];
  assert.equal(last.id,b.id);
  assert.equal(last.expiresAt,Date.now()+300);
  bridge.setUserInputPresented(false,a.id);
  t.mock.timers.tick(299);
  assert.equal(bridge.hasPendingApproval(),true);
  t.mock.timers.tick(1);
  assert.equal(await next,"timeout");
  assert.equal(bridge.hasPendingApproval(),false);
  assert.equal(bridge.resolveExtensionUiResponse({id:b.id,answers}),"unavailable");
  assert.equal(events.filter(e=>e.method==="close").length,4);
});

test("when a question is released in the background it stays paused until presented", async t => {
  t.mock.timers.enable({apis:["Date","setTimeout"],now:500});
  const { bridge } = createBridge();
  const approval = bridge.requestExtensionUi(
    {method:"confirm",toolApproval:true,title:"read",message:"Review"},false,r=>r.confirmed);
  const pending = bridge.requestExtensionUi(
    {method:"request_user_input",title:"Later",questions:[]},"cancelled",()=>"ok",300);
  bridge.setUserInputPresented(false);
  bridge.releaseToolApprovals();
  assert.equal(await approval,true);
  t.mock.timers.tick(5000);
  const [question] = bridge.getPendingUiRequests();
  assert.equal(question.paused,true);
  assert.equal(question.expiresAt,undefined);
  bridge.setUserInputPresented(true,question.id);
  assert.equal(bridge.getPendingUiRequests()[0].expiresAt,Date.now()+300);
  bridge.cancelAllForDestroy();
  assert.equal(await pending,"cancelled");
  assert.equal(bridge.getPendingUiRequests().length,0);
});
