import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";

const chatHistoryClient = await createJiti(import.meta.url).import("./chat-history-client.ts");
const source = await readFile(new URL("./session-prefetch.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function harness(respond) {
  const requests = [];
  let now = 0;
  const context = { exports: {}, AbortController, Blob, Date: { now: () => now }, window: { setTimeout() {}, clearTimeout() {} },
    require: name => {
      assert.equal(name, "./chat-history-client");
      return chatHistoryClient;
    },
    fetch: async (url, options) => { requests.push({ url, options }); return respond(url, options); } };
  vm.runInNewContext(compiled, context);
  return { ...context.exports, requests, advance: ms => { now += ms; } };
}

test("a completed history can seed the first render using the sidebar or response version", async () => {
  const release = [];
  const h = harness(() => new Promise(resolve => { release.push(resolve); }));
  const session = { id: "cold", modified: "sidebar-version" };
  h.prefetchSession(session);
  const loading = h.takePrefetchedSession(session);
  assert.equal(h.requests.length, 2, "click starts immediately on the interactive channel");
  assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal(new URL(h.requests[0].url, "http://local").searchParams.get("priority"), "prefetch");
  const clicked = new URL(h.requests[1].url, "http://local").searchParams;
  assert.equal(clicked.get("view"), "chat");
  assert.equal(clicked.get("priority"), null);
  assert.equal(clicked.get("deferPayloads"), "1");
  assert.equal(clicked.get("includeCompacted"), "1");
  assert.equal(h.peekPrefetchedSession(session), null);
  release[1](Response.json({ context: { messages: [{ role: "user", content: "latest" }] }, info: { modified: "fresh-version" } }));
  release[0](Response.json({ context: { messages: [{ role: "user", content: "stale background" }] } }));
  const snapshot = await loading;
  h.cancelPendingSessionPrefetch(session.id);
  assert.equal(h.peekPrefetchedSession(session), snapshot.data);
  assert.equal(h.peekPrefetchedSession({ ...session, modified: "fresh-version" }), snapshot.data);
  assert.equal(h.peekPrefetchedSession({ ...session, modified: "newer-version" }), null);
});

test("paints retained history after the hover timeout and conditionally revalidates it", async () => {
  const session = { id: "recent", modified: "one" };
  const h = harness((_url, options) => options.headers?.["If-None-Match"]
    ? new Response(null, { status: 304 })
    : Response.json({ sessionId: session.id, context: { messages: [{ role: "user", content: "latest" }] } }, { headers: { etag: '"v1"' } }));
  const first = await h.takePrefetchedSession(session);
  h.retainSessionHistory(session.id, first);
  h.advance(60_000);
  const newer = { ...session, modified: "two" };
  assert.equal(h.peekSessionHistory(newer), first.data);
  h.prefetchSession(newer);
  assert.equal(h.requests.length, 1, "warm history needs no speculative request");
  const refresh = h.takePrefetchedSession(newer);
  assert.equal(h.peekSessionHistory(newer), first.data);
  assert.equal(h.requests[1].options.headers["If-None-Match"], '"v1"');
  assert.equal(await refresh, first, "304 preserves the already parsed snapshot");
  h.forgetSessionHistory(session.id);
  assert.equal(h.peekSessionHistory(session), null);
});

test("a warm switch keeps the in-flight preview while revalidating disk before replacing it", async () => {
  const session = { id: "streaming", modified: "one" };
  const completed = Promise.withResolvers();
  const base = { sessionId: session.id, context: { messages: [], entryIds: [] }, leafId: null };
  const h = harness((_url, options) => options.headers?.["If-None-Match"]
    ? completed.promise : Response.json(base, { headers: { etag: '"first"' } }));
  const first = await h.takePrefetchedSession(session);
  h.retainSessionHistory(session.id, first);
  const preview = { data: first.data, leafId: null, messages: [], entryIds: [], streamingMessage: { role: "assistant", content: "still generating" } };
  h.retainSessionSwitchView(session.id, preview);
  h.advance(1000);
  const refresh = h.takePrefetchedSession(session);
  assert.equal(h.requests.length, 2, "a retained live view cannot reuse old disk history without validation");
  assert.equal(h.requests[1].options.headers["If-None-Match"], '"first"');
  assert.equal(h.peekSessionSwitchView(session.id), preview, "the still-visible reply survives the revalidation");
  const lastReply = { role: "assistant", content: [{ type: "text", text: "completed while away" }] };
  completed.resolve(Response.json({ ...base, context: { messages: [lastReply], entryIds: ["reply"] }, leafId: "reply" }));
  assert.deepEqual((await refresh).data.context.messages, [lastReply]);
});

test("only a recently validated idle history can skip an interactive fetch", async () => {
  for (const etag of [null, '"from-disk"']) {
    const session = { id: etag ? "idle-to-running" : "already-running", modified: "unchanged-sidebar" };
    const h = harness(() => Response.json({ sessionId: session.id, context: { messages: [] } }, {
      headers: etag ? { etag } : { "cache-control": "private, no-store" },
    }));
    const first = await h.takePrefetchedSession(session);
    h.retainSessionHistory(session.id, first);
    h.advance(1000);
    assert.equal(h.peekSessionHistory(session), first.data, "each path can paint the first frame without waiting");
    if (etag) {
      assert.equal(await h.takePrefetchedSession(session), first);
      assert.equal(h.requests.length, 1, "the idle ETag snapshot keeps the warm path");
    }
    await h.takePrefetchedSession(session, { revalidate: Boolean(etag) });
    assert.equal(h.requests.length, 2, "both live snapshots and known running sessions must check the server");
  }
});

test("a completed no-store hover response paints immediately but does not satisfy the click", async () => {
  const session = { id: "hover-running", modified: "one" };
  const h = harness(() => Response.json({ sessionId: session.id, context: { messages: [] } }, {
    headers: { "cache-control": "private, no-store" },
  }));
  h.prefetchSession(session);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.peekPrefetchedSession(session));
  await h.takePrefetchedSession(session);
  assert.equal(h.requests.length, 2, "opening a live hover result rechecks its tail");
});

test("keeps forty recently viewed histories and evicts by count and bytes", async () => {
  const h = harness(() => Response.json({ context: { messages: [] } }));
  const sessions = Array.from({ length: 41 }, (_, i) => ({ id: String(i), modified: "one" }));
  for (const session of sessions.slice(0, 40)) h.retainSessionHistory(session.id, await h.takePrefetchedSession(session));
  h.advance(60_000);
  for (const session of sessions.slice(0, 10)) assert.ok(h.peekSessionHistory(session));

  await h.takePrefetchedSession(sessions[0]);
  h.retainSessionHistory(sessions[40].id, await h.takePrefetchedSession(sessions[40]));
  assert.ok(h.peekSessionHistory(sessions[0]), "revisiting a session renews its recency");
  assert.equal(h.peekSessionHistory(sessions[1]), null);

  const large = { id: "large", modified: "one" };
  const snapshot = await h.takePrefetchedSession(large);
  h.retainSessionHistory(large.id, { ...snapshot, byteLength: 24 * 1024 * 1024 + 1 });
  h.cancelSessionPrefetch(large.id);
  h.invalidatePrefetchedSession(large.id);
  assert.equal(h.peekSessionHistory(large), null);
  assert.ok(h.peekSessionHistory(sessions[40]), "oversized history does not flush useful snapshots");
  const another = { id: "fits", modified: "one" };
  h.retainSessionHistory(another.id, { ...snapshot, byteLength: 24 * 1024 * 1024 });
  assert.ok(h.peekSessionHistory(another));
  assert.equal(h.peekSessionHistory(sessions[10]), null, "combined retained bytes are bounded");
});

test("leaving a loading chat aborts its pending history and ignores the late response", async () => {
  let releaseHistory;
  const h = harness(() => new Promise(resolve => { releaseHistory = resolve; }));
  const session = { id: "leaving", modified: "one" };
  const first = h.takePrefetchedSession(session);
  h.cancelPendingSessionPrefetch(session.id);
  assert.equal(h.requests[0].options.signal.aborted, true);
  releaseHistory(Response.json({ sessionId: session.id, context: { messages: [] } }));
  assert.equal(await first, null);
  assert.equal(h.peekPrefetchedSession(session), null);
});

test("a failed history or a response for a different chat never becomes a usable snapshot", async () => {
  const session = { id: "offline", modified: "one" };
  for (const response of [
    new Response("offline", { status: 503 }),
    Response.json({ info: { id: "unrelated" }, context: { messages: [] } }),
    Response.json({ sessionId: "unrelated", context: { messages: [] } }),
  ]) {
    const h = harness(() => response);
    assert.equal(await h.takePrefetchedSession(session), null);
    assert.equal(h.peekPrefetchedSession(session), null);
  }
});
