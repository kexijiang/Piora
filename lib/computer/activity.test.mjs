import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const load = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) } });
const { ComputerControlRuntime, getComputerControl } = await load.import("../computer-control.ts");

function fixture() {
  const runtime = new ComputerControlRuntime();
  runtime.selected = "native";
  runtime.tested = "native";
  runtime.claim("privateRun", "chat-1");
  const actions = [];
  const session = runtime.windowSession = {
    run: async name => { actions.push(name); return { details: {}, content: [] }; },
    invalidateFrame() { actions.push("invalidate"); },
    currentAppName() { return "Test editor"; },
    async close() { actions.push("close"); },
  };
  const call = (signal) => runtime.windowCall("privateRun", "type", { text: "SECRET" }, async () => true, signal);
  return { runtime, actions, session, call };
}

test("an interactive handoff waits for the user and never replays an old tool", async () => {
  const { runtime, actions } = fixture();
  const handoff = runtime.windowCall("privateRun", "handoff", {}, async () => true);
  assert.equal(runtime.currentActivity.phase, "paused");
  assert.equal(runtime.currentActivity.handoff, true);
  assert.deepEqual(actions, ["invalidate"]);
  await runtime.setPaused(runtime.currentActivity.controlId, false);
  assert.match((await handoff).content[0].text, /Observe again/);
  assert.equal(runtime.currentActivity.phase, "observe");
  assert.equal(runtime.currentActivity.handoff, undefined);
  const second = runtime.windowCall("privateRun", "handoff", {}, async () => true);
  const stopped = assert.rejects(second, /ended/);
  await runtime.stop();
  await stopped;
  assert.deepEqual(actions, ["invalidate", "invalidate", "close"]);
});

test("pause keeps ownership, discards queued input and requires a new observation", async () => {
  const { runtime, actions, call } = fixture();
  const updates = [];
  const unsubscribe = runtime.subscribeActivity(activity => updates.push(activity));
  await call();
  assert.equal(runtime.currentActivity.sessionId, "chat-1");
  assert.equal(runtime.currentActivity.app, "Test editor");
  assert.equal(runtime.currentActivity.steps, 1);
  const first = runtime.currentActivity.controlId;
  await runtime.setPaused(first, true);
  const pauseId = runtime.currentActivity.controlId;
  await assert.rejects(runtime.setPaused(first, false), /changed/);
  assert.throws(() => runtime.claim("other"), /Another task/);
  await assert.rejects(runtime.select("dsh"), /Release/);
  let settled = false;
  const waiting = assert.rejects(call(), /Observe/).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  await runtime.setPaused(pauseId, false);
  await waiting;
  assert.equal(runtime.currentActivity.phase, "observe");
  assert.deepEqual(actions, ["type", "invalidate"]);
  await runtime.setPaused(runtime.currentActivity.controlId, true);
  await assert.rejects(runtime.setPaused(pauseId, false), /changed/);
  await runtime.release("privateRun");
  assert.equal(updates.at(-1), null);
  assert.doesNotMatch(JSON.stringify(updates), /privateRun|SECRET/);
  unsubscribe();
});

test("interrupt a busy helper and discard its late result, never replay input", async () => {
  const { runtime, actions, session, call } = fixture();
  let complete;
  session.run = () => new Promise(resolve => { complete = resolve; });
  const pending = call();
  await runtime.setPaused(runtime.currentActivity.controlId, true);
  assert.deepEqual(actions, ["invalidate", "close"]);
  complete({ content: [{ type: "text", text: "stale" }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.currentActivity.phase, "paused");
  await runtime.setPaused(runtime.currentActivity.controlId, false);
  await assert.rejects(pending, /Observe/);
  assert.equal(runtime.windowSession, undefined);
  assert.equal(runtime.state().busy, false);
  await runtime.release("privateRun");
});

test("prompt cancellation, release and emergency stop wake paused calls safely", async () => {
  for (const end of ["cancel", "release", "stop"]) {
    const { runtime, actions, call } = fixture();
    await runtime.setPaused(runtime.currentActivity.controlId, true);
    const signal = new AbortController();
    const pending = assert.rejects(call(signal.signal), /ended|abort/i);
    if (end === "cancel") signal.abort();
    if (end === "stop") await runtime.stop();
    else await runtime.release("privateRun");
    await pending;
    assert.equal(runtime.currentActivity, null);
    assert.equal(runtime.state().claimed, false);
    assert.deepEqual(actions, ["invalidate", "close"]);
    if (end === "stop") {
      assert.throws(() => runtime.claim("second"), /stopped/);
      assert.equal(runtime.state().claimed, false);
    }
  }
});

test("previous task controls cannot pause a later task or the legacy backend", async () => {
  const { runtime } = fixture();
  const old = runtime.currentActivity.controlId;
  await runtime.release("privateRun");
  runtime.claim("next");
  await assert.rejects(runtime.setPaused(old, true), /changed/);
  await runtime.release("next");
  runtime.selected = "legacy";
  runtime.claim("other");
  await assert.rejects(runtime.setPaused(runtime.currentActivity.controlId, true), /changed/);
  await runtime.stop();
});

test("desktop-authenticated activity stream publishes only live metadata and detaches on cancel", async t => {
  const { GET } = await load.import("../../app/api/computer/events/route.ts");
  const old = process.env.PI_DESKTOP_TOKEN;
  t.after(() => {
    if (old === undefined) delete process.env.PI_DESKTOP_TOKEN;
    else process.env.PI_DESKTOP_TOKEN = old;
  });
  process.env.PI_DESKTOP_TOKEN = "test-desktop-token";
  const headers = { host: "127.0.0.1:30141" };
  const url = "http://127.0.0.1:30141/api/computer/events";
  assert.equal(GET(new Request(url, { headers })).status, 403);
  const request = new Request(url, { headers: { ...headers, "x-pi-desktop-token": process.env.PI_DESKTOP_TOKEN } });
  const response = GET(request);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const runtime = getComputerControl();
  const size = runtime.activity.listeners.size;
  t.after(async () => { await reader.cancel(); await runtime.release("privateRun"); });
  const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
  assert.equal(await read(), null);
  runtime.claim("privateRun", "chat-1");
  const snapshot = await read();
  assert.equal(snapshot.sessionId, "chat-1");
  assert.equal(snapshot.steps, 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /privateRun|error|token|title|content/i);
  await runtime.release("privateRun");
  assert.equal(await read(), null);
  await reader.cancel();
  assert.equal(runtime.activity.listeners.size, size - 1);
});

test("only a trusted desktop request can pause the current task, resume or stop it", async t => {
  const { POST } = await load.import("../../app/api/computer/route.ts");
  const runtime = getComputerControl();
  const selected = runtime.selected;
  const old = process.env.PI_DESKTOP_TOKEN;
  t.after(async () => {
    await runtime.release("tester");
    runtime.selected = selected;
    runtime.resume();
    if (old === undefined) delete process.env.PI_DESKTOP_TOKEN;
    else process.env.PI_DESKTOP_TOKEN = old;
  });
  process.env.PI_DESKTOP_TOKEN = "activity-fixture";
  runtime.selected = "dsh";
  runtime.claim("tester");
  const send = (action, controlId, trusted = true) => POST(new Request("http://127.0.0.1:30141/api/computer", {
    method: "POST", headers: {
      host: "127.0.0.1:30141", "content-type": "application/json", origin: "http://127.0.0.1:30141",
      ...(trusted ? { "x-pi-desktop-token": process.env.PI_DESKTOP_TOKEN } : {}),
    }, body: JSON.stringify({ action, controlId }),
  }));
  const id = runtime.currentActivity.controlId;
  assert.equal((await send("pause", id, false)).status, 403);
  assert.equal((await send("pause")).status, 400);
  assert.equal((await send("pause", id)).status, 200);
  assert.equal((await send("continue", id)).status, 409);
  assert.equal(runtime.currentActivity.phase, "paused");
  assert.equal((await send("continue", runtime.currentActivity.controlId)).status, 200);
  assert.equal(runtime.currentActivity.phase, "observe");
  assert.equal((await send("stop", undefined, false)).status, 403);
  assert.equal((await send("stop")).status, 200);
  assert.equal(runtime.currentActivity, null);
  assert.equal(runtime.state().stopped, true);
});
