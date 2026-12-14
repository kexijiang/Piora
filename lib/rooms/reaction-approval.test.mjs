import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createSdkTestFixture } from "../pi-sdk-test-fixture.mjs";

test("room reactions request approval only for complete calls and keep the exact target", { timeout: 45_000 }, async t => {
  const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
  const calls = [];
  const fixture = await createSdkTestFixture(t, {
    toolNames: ["piora_room"],
    extension: api => registerRoom(api),
    step: ({ index }) => {
      const call = calls[index];
      if (!call) return [{ type: "text", text: "done" }];
      return (Array.isArray(call) ? call : [call]).map((args, i) =>
        ({ type: "toolCall", id: `reaction-${index}-${i}`, name: "piora_room", arguments: args }));
    },
  });
  const original = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PIORA_ROOMS_ROOT: process.env.PIORA_ROOMS_ROOT };
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  process.env.PIORA_ROOMS_ROOT = join(fixture.agentDir, "rooms");
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { default: registerRoom } = await jiti.import("../../extensions/piora-room.ts");
  const { AgentSessionWrapper } = await jiti.import("../rpc-manager.ts");
  const { beginPromptRun, finishPromptRun } = await jiti.import("../prompt-run-registry.ts");
  const { createRoom, appendRoomMessage, listRoomMessages } = await jiti.import("../room-store.ts");
  const { listRoomReactions } = await jiti.import("./reactions.ts");
  const session = await fixture.create();
  const wrapper = new AgentSessionWrapper(session);
  wrapper.start();
  t.after(() => wrapper.destroy());
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  await wrapper.send({ type: "set_tool_permission", mode: "ask", rememberDefault: false });
  const sessionId = session.sessionId;
  const room = createRoom({ name: "植物交换", creator: { sessionId, name: "小研" } });
  const target = appendRoomMessage(room.id, { authorKind: "user", authorId: "user", content: "请点一个表情" });
  const base = { action: "react", roomId: room.id, emoji: "✅" };
  const valid = { ...base, replyTo: target.id };
  // Real providers omitted replyTo or put the target in taskId. Neither is authority to pick a message.
  calls.push(base, { ...base, taskId: target.id }, { ...base, replyTo: " " },
    { ...valid, roomId: "" }, { ...valid, emoji: "" }, { ...valid, emoji: "a b" }, valid);
  const approvals = [];
  let allow = true;
  wrapper.onEvent(event => {
    if (event.type !== "extension_ui_request" || event.method !== "confirm") return;
    approvals.push([event.title, fixture.requests.at(-1).index]);
    void wrapper.send({ type: "extension_ui_response", id: event.id, confirmed: allow || event.message.includes("read_shared") });
  });
  const inRoom = async prompt => {
    const run = beginPromptRun(sessionId, { source: "room", roomContext: { roomId: room.id, messageId: target.id } });
    try {
      await session.prompt(prompt);
      return fixture.requests.at(-1).messages.filter(m => m.role === "toolResult");
    } finally {
      await finishPromptRun(run, "idle");
    }
  };
  await t.test("incomplete calls can be corrected before a single approval", async () => {
    const results = await inRoom("只用表情确认");
    assert.deepEqual(approvals, [["piora_room", 6]]);
    assert.equal(results.length, calls.length);
    assert.ok(results.slice(0, 6).every(r => r.isError));
    for (const r of results.slice(0, 3)) assert.match(r.content[0].text, /replyTo/);
    assert.match(results[3].content[0].text, /roomId/);
    for (const r of results.slice(4, 6)) assert.match(r.content[0].text, /emoji/i);
    assert.equal(results[6].isError, false);
    const reactions = listRoomReactions(room.id);
    assert.deepEqual(Object.keys(reactions), [target.id]);
    assert.deepEqual(reactions[target.id]["✅"].map(r => r.actorId), [sessionId]);
  });
  const another = { ...valid, emoji: "👍" };
  const explain = { action: "send_shared", roomId: room.id, replyTo: target.id, content: "这次未能添加表情" };
  await t.test("a declined reaction cannot be retried as public text or another reaction", async () => {
    const reactions = listRoomReactions(room.id);
    const messages = listRoomMessages(room.id);
    allow = false;
    calls.push(null, another, explain, another);
    const results = await inRoom("再用另一个表情");
    assert.deepEqual(approvals, [["piora_room", 6], ["piora_room", 8]]);
    assert.equal(results.length, 10);
    assert.ok(results.slice(-3).every(r => r.isError));
    assert.deepEqual(listRoomMessages(room.id), messages);
    assert.deepEqual(listRoomReactions(room.id), reactions);
  });
  await t.test("the same member can request approval for the same target on a new run", async () => {
    allow = true;
    calls.push(null, another);
    const results = await inRoom("这一次可以点赞");
    assert.deepEqual(approvals, [["piora_room", 6], ["piora_room", 8], ["piora_room", 12]]);
    assert.equal(results.at(-1).isError, false);
    assert.deepEqual(listRoomReactions(room.id)[target.id]["👍"].map(r => r.actorId), [sessionId]);
  });
  await t.test("a declined text also blocks a reaction in its batch, while room reads stay available", async () => {
    const messages = listRoomMessages(room.id);
    const reactions = listRoomReactions(room.id);
    allow = false;
    calls.push(null, [explain, { ...valid, emoji: "👀" }, { action: "read_shared", roomId: room.id }]);
    const results = await inRoom("读取群消息");
    assert.deepEqual(approvals.slice(3), [["piora_room", 14], ["piora_room", 14]]);
    assert.deepEqual(results.slice(-3).map(r => r.isError), [true, true, false]);
    assert.match(results.at(-1).content[0].text, /请点一个表情/);
    assert.deepEqual(listRoomMessages(room.id), messages);
    assert.deepEqual(listRoomReactions(room.id), reactions);
  });
});
