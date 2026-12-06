import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("./session-prefetch.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function harness(respond) {
  const requests = [];
  const context = { exports: {}, Blob, AbortController, AbortSignal, window: { setTimeout() {} },
    fetch: async (url, options) => { requests.push({ url, options }); return respond(url, options); } };
  vm.runInNewContext(compiled, context);
  return { ...context.exports, requests };
}

test("prepares history and runtime together and exposes the exact fresh snapshot for the first render", async () => {
  let releaseHistory, releaseState;
  const history = new Promise(resolve => { releaseHistory = resolve; });
  const state = new Promise(resolve => { releaseState = resolve; });
  const h = harness(url => url.endsWith("/state") ? state : history);
  const session = { id: "cold", modified: "sidebar-version" };
  let ready = false;
  const preparing = h.prepareSessionSwitch(session).then(result => { ready = true; return result; });
  assert.equal(h.requests.length, 2, "runtime and history start without a serial network roundtrip");
  releaseHistory(Response.json({ context: { messages: [{ role: "user", content: "latest" }] }, info: { modified: "fresh-version" } }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false, "runtime and history settle together in the already-selected chat");
  releaseState(Response.json({ running: true, state: { runtime: "running", isPromptRunning: true } }));
  const snapshot = await preparing;
  assert.equal(snapshot.initialAgentState.state.isPromptRunning, true);
  assert.equal(h.peekPrefetchedSession({ ...session, modified: "fresh-version" }), snapshot);
  assert.equal(h.peekPrefetchedSession(session), snapshot, "the originating sidebar stamp reuses the newer response");
  assert.equal(h.peekPrefetchedSession({ ...session, modified: "different-version" }), null);
});

test("refreshes a cached idle history when the background session has since started running", async () => {
  let running = false, historyRequests = 0;
  const session = { id: "background", modified: "same-version" };
  const h = harness(url => Response.json(url.endsWith("/state") ? { running, state: { runtime: running ? "running" : "idle" } }
    : { info: { modified: session.modified }, context: { messages: [{ role: "user", content: ++historyRequests === 1 ? "old" : "active" }] } }));
  await h.takePrefetchedSession(session);
  const idle = await h.prepareSessionSwitch(session);
  assert.equal(historyRequests, 1, "an unchanged idle hover snapshot remains reusable");
  assert.equal(idle.initialAgentState.running, false);
  running = true;
  const active = await h.prepareSessionSwitch(session);
  assert.equal(historyRequests, 2);
  assert.equal(active.context.messages[0].content, "active");
  assert.equal(active.initialAgentState.running, true);
  assert.equal(h.peekPrefetchedSession(session), active);
});

test("an alive but idle agent revalidates history after exposing its cached first frame", async () => {
  const session = { id: "alive", modified: "one" };
  const h = harness(url => Response.json(url.endsWith("/state") ? { running: true, state: { runtime: "idle", isStreaming: false } }
    : { info: { id: session.id, modified: session.modified }, context: { messages: [] } }));
  const snapshot = await h.takePrefetchedSession(session);
  assert.equal(h.peekPrefetchedSession(session), snapshot);
  assert.notEqual(await h.prepareSessionSwitch(session), snapshot);
  assert.equal(h.requests.filter(request => !request.url.endsWith("/state")).length, 2);
});

test("a failed history never becomes a usable switch snapshot", async () => {
  const h = harness(url => url.endsWith("/state") ? Response.json({ running: false }) : new Response("offline", { status: 503 }));
  const session = { id: "offline", modified: "one" };
  assert.equal(await h.prepareSessionSwitch(session), null);
  assert.equal(h.peekPrefetchedSession(session), null);
});

test("leaving an idle chat retains its bounded snapshot and cancels only unfinished loads", async () => {
  const session = { id: "idle", modified: "one" };
  const h = harness(() => Response.json({ info: { id: session.id, modified: "two" }, context: { messages: [] } }));
  const snapshot = await h.takePrefetchedSession(session);
  h.cancelPendingSessionPrefetch(session.id);
  assert.equal(h.peekPrefetchedSession(session), snapshot);
  assert.equal(await h.takePrefetchedSession(session), snapshot);
  assert.equal(h.requests.length, 1);
  const pending = harness(() => new Promise(() => {}));
  void pending.takePrefetchedSession(session);
  pending.cancelPendingSessionPrefetch(session.id);
  assert.equal(pending.requests[0].options.signal.aborted, true);
  assert.equal(pending.peekPrefetchedSession(session), null);
});

test("a cancelled runtime check cannot refresh or overwrite a newer visit to the same session", async () => {
  let release;
  const session = { id: "again", modified: "one" };
  const h = harness(url => url.endsWith("/state") ? new Promise(resolve => { release = resolve; })
    : Response.json({ info: { id: session.id, modified: "one" }, context: { messages: [] } }));
  const snapshot = await h.takePrefetchedSession(session);
  const controller = new AbortController();
  const old = h.prepareSessionSwitch(session, controller.signal);
  controller.abort();
  release(Response.json({ running: true }));
  assert.equal(await old, null);
  assert.equal(h.peekPrefetchedSession(session), snapshot);
  assert.equal(h.requests.filter(request => !request.url.endsWith("/state")).length, 1);
});

test("malformed and cross-session histories cannot seed a chat", async () => {
  for (const body of [{ context: {} }, { info: { id: "wrong" }, context: { messages: [] } }, { sessionId: "wrong", context: { messages: [] } }]) {
    const h = harness(() => Response.json(body));
    assert.equal(await h.takePrefetchedSession({ id: "target", modified: "one" }), null);
    assert.equal(h.peekPrefetchedSession({ id: "target", modified: "one" }), null);
  }
});
