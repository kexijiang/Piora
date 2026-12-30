import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { createJiti } from "jiti";
import { createAgentClient } from "../../examples/agent-api-v1/client.mjs";

const loader = createJiti(import.meta.url);
const { createAgentServer } = await loader.import("./server.ts");
const { BridgeError } = await loader.import("./protocol.ts");
const { ExtensionUiBridge } = await loader.import("../rpc/extension-ui-bridge.ts");

async function fixture(t) {
  const token = randomBytes(32).toString("hex");
  const active = new Set(), close = new Set(), seen = [];
  const emit = event => active.forEach(listener => listener(event));
  const ui = new ExtensionUiBridge({
    isAlive: () => true, isStopping: () => false, getPermissionParentUi: () => undefined,
    getChatCommandActivity: () => ({ phase() {} }), emit,
  });
  const session = {
    sessionId: "one", isAlive: () => true,
    getPendingUiRequests: () => ui.getPendingUiRequests(),
    async send(answer) { return { status: ui.resolveExtensionUiResponse(answer) }; },
    onEvent(listener) { active.add(listener); ui.replayPendingRequests(listener); return () => active.delete(listener); },
    onDestroy(fn) { close.add(fn); return () => close.delete(fn); },
  };
  const server = createAgentServer({
    list: async () => [{ id: "one" }], create: async name => name === "test" ? "two" : "bad",
    select: async id => { if (id === "one") return session; throw new BridgeError(404, "session_not_found"); },
    dispatch: async (target, message) => { seen.push([target.sessionId, message]); return { commandId: "cmd", status: "queued" }; },
  }, createHash("sha256").update(token).digest("hex"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const { port } = server.address();
  return { port, token, ui, active, close, emit, seen, client: createAgentClient({ port, token }) };
}

test("v1 rejects bad credentials, cross-site requests, foreign hosts, paths and unsupported payloads", async t => {
  const { port, token, client } = await fixture(t);
  const status = headers => new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path: "/v1", headers }, response => {
      response.resume(); resolve(response.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(await status({}), 401);
  assert.equal(await status({ authorization: "Bearer " + "x".repeat(64) }), 401);
  const authorization = "Bearer " + token;
  assert.equal(await status({ authorization, origin: "http://127.0.0.1" }), 403);
  assert.equal(await status({ authorization, host: "other.invalid" }), 403);
  assert.equal(await status({ authorization, "sec-fetch-site": "cross-site" }), 403);
  assert.equal((await client.capabilities()).version, 1);
  assert.deepEqual(await client.list(), [{ id: "one" }]);
  assert.equal(await client.create("test"), "two");
  assert.throws(() => client.select("../escape"));
  await assert.rejects(client.select("foreign").state(), { status: 404 });
  const channel = client.select("one");
  const message = { message: "/command", idempotencyKey: "id" };
  await assert.rejects(channel.send({ ...message, localFiles: ["private"] }), { status: 400 });
  await assert.rejects(channel.send({ ...message, images: [{ type: "image", mimeType: "image/jpeg", data: "bad!" }] }), { status: 400 });
  await assert.rejects(channel.send({ ...message, permissionMode: "full" }), { status: 400 });
  await assert.rejects(channel.send({ ...message, idempotencyKey: "" }), { status: 400 });
});

test("v1 event streams forbid caching and compression and deliver ready before close", async t => {
  const { port, token } = await fixture(t);
  const response = await fetch("http://127.0.0.1:" + port + "/v1/sessions/one/events", {
    headers: { authorization: "Bearer " + token, "accept-encoding": "gzip" },
    signal: AbortSignal.timeout(12000),
  });
  const reader = response.body.getReader();
  try {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(response.headers.get("content-encoding"), null);
    let frame = "";
    const decoder = new TextDecoder();
    while (!frame.includes("\n\n")) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      frame += decoder.decode(value, { stream: true });
    }
    assert.equal(frame.split("\n\n")[0], 'data: {"type":"ready"}');
  } finally {
    await reader.cancel();
  }
});

test("v1 switches by explicit session, streams only visible output and detaches on disconnect", async t => {
  const { client, emit, active, close, seen } = await fixture(t);
  const channel = client.select("one");
  const signal = AbortSignal.timeout(12000);
  const stream = channel.events(signal);
  assert.deepEqual((await stream.next()).value, { type: "ready" });
  const images = [{ type: "image", mimeType: "image/png", data: "YWJj" }];
  assert.equal((await channel.send({ message: "/Theme blue", idempotencyKey: "m1", images, inputMode: "auto" })).status, "queued");
  await channel.send({ message: "/text", idempotencyKey: "m2" });
  assert.equal(seen[0][0], "one");
  assert.equal(seen[0][1].inputMode, "auto");
  assert.deepEqual(seen[0][1].images, images);
  assert.equal(seen[1][1].inputMode, "text");
  assert.equal(seen[1][1].idempotencyKey, "agent-v1:m2");
  emit({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "private" } });
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "你好" } });
  emit({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "private" }, { type: "text", text: "你好。" }] } });
  assert.deepEqual((await stream.next()).value, { type: "delta", text: "你好" });
  assert.deepEqual((await stream.next()).value, { type: "reply", text: "你好。" });
  await stream.return();
  for (let i = 0; i < 100 && active.size; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(active.size, 0);
  assert.equal(close.size, 0);
});

test("real UI bridge resolves each mirrored approval or question once, including a GUI winner", async t => {
  const { client, ui } = await fixture(t);
  const channel = client.select("one");
  const approval = ui.requestExtensionUi({ method: "confirm", toolApproval: true, title: "write", message: "save?" },
    false, response => response.confirmed);
  const { id } = (await channel.state()).pending[0];
  await assert.rejects(channel.answer({ id, value: "full" }), { status: 400 });
  const results = await Promise.allSettled([true, false].map(confirmed => channel.answer({ id, confirmed })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.status, 409);
  assert.equal(await approval, results[0].status === "fulfilled");
  assert.equal(ui.resolveExtensionUiResponse({ type: "extension_ui_response", id, confirmed: true }), "unavailable");
  const ask = () => ui.requestExtensionUi({ method: "request_user_input", title: "Name",
    questions: [{ id: "name", kind: "text", question: "Name?", required: true }] }, null, response => response.answers);
  const first = ask();
  const question = (await channel.state()).pending[0];
  await assert.rejects(channel.answer({ id: question.id, answers: {} }), { status: 400 });
  await channel.answer({ id: question.id, answers: { name: ["Bridge"] } });
  assert.deepEqual(await first, { name: ["Bridge"] });
  const second = ask();
  const next = (await channel.state()).pending[0];
  assert.equal(ui.resolveExtensionUiResponse({ type: "extension_ui_response", id: next.id, answers: { name: ["GUI"] } }), "answered");
  await assert.rejects(channel.answer({ id: next.id, answers: { name: ["late"] } }), { status: 409 });
  assert.deepEqual(await second, { name: ["GUI"] });
});
