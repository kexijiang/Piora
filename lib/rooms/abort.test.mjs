import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-abort-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { dispatchRoomChat } = await jiti.import("../room-chat.ts");
const { stopRoomActivity } = await jiti.import("./abort.ts");
const { runRoomRelay } = await jiti.import("./discussion-orchestrator.ts");
const { resetRoomActiveControlForTests } = await jiti.import("./active-control.ts");
const { POST: postStop } = await jiti.import("../../app/api/rooms/[id]/stop/route.ts");

const commands = new Map();
const listeners = new Map();
const cancelled = [];

const fakeRouter = {
  async dispatchSessionMessage(input) {
    const command = { ...input, commandId: randomUUID(), status: "running" };
    commands.set(command.commandId, command);
    return command;
  },
  async getCommand(id) { return commands.get(id); },
  subscribeEvents(sessionId, listener) {
    const set = listeners.get(sessionId) ?? new Set();
    set.add(listener);
    listeners.set(sessionId, set);
    return () => set.delete(listener);
  },
  async cancelCommand(id) {
    cancelled.push(id);
    const cmd = commands.get(id);
    if (cmd) {
      cmd.status = "cancelled";
      for (const listener of listeners.get(cmd.targetSessionId) ?? []) {
        listener({ type: "command_cancelled", commandId: id, sessionId: cmd.targetSessionId, timestamp: Date.now(), cursor: 1 });
      }
    }
  },
  async abortSessionRun() { return { accepted: true, status: "idle" }; },
};

globalThis.__pioraSessionMessageRouter = fakeRouter;

test.after(() => {
  resetRoomActiveControlForTests();
  delete globalThis.__pioraSessionMessageRouter;
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

test("gateway-wrapped context overflow gives persistent member-specific recovery steps without retrying the prompt", async () => {
  const created = rooms.createRoom({ name: "Context", creator: { sessionId: randomUUID(), name: "甲", cwd: root } });
  const room = ensureRoomSessionIsolation(created.id);
  const id = room.members[0].binding.sessionId;
  const message = rooms.appendRoomMessage(room.id, { authorKind: "user", authorId: "u", content: "继续" });
  const result = await dispatchRoomChat(room.id, { messageId: message.id, content: message.content, targetSessionIds: [id], router: fakeRouter });
  const commandId = result.dispatched[0].commandId;
  const count = commands.size;
  for (const listener of listeners.get(id)) {
    listener({ commandId, sessionId: id, type: "command_failed", errorMessage: "502: 上游 HTTP 413 Payload Too Large: input too long, exceed max input length" });
  }
  const errors = rooms.listRoomMessages(room.id).filter(m => m.replyTo === message.id);
  assert.equal(errors.length, 1);
  assert.match(errors[0].content, /甲.*成员.*压缩上下文.*本地精简.*拆分/u);
  assert.equal(commands.size, count);
  commands.delete(commandId);
});

test("stopRoomActivity cancels only the targeted member or all active room members without posting error noise", async () => {
  let r = rooms.createRoom({ name: "停止测试", creator: { sessionId: randomUUID(), name: "甲", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "乙", cwd: root });
  r = ensureRoomSessionIsolation(r.id);
  const [m0, m1] = r.members;

  const msg = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "两位都说一下" });
  const dispatched = await dispatchRoomChat(r.id, {
    messageId: msg.id,
    content: msg.content,
    targetSessionIds: [m0.binding.sessionId, m1.binding.sessionId],
    router: fakeRouter,
  });
  assert.equal(dispatched.dispatched.length, 2);

  // Stop only m0 via HTTP endpoint
  const singleRes = await postStop(
    new Request(`http://localhost/api/rooms/${r.id}/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: m0.binding.sessionId, targetSessionId: m0.binding.sessionId }),
    }),
    { params: Promise.resolve({ id: r.id }) },
  );
  assert.equal(singleRes.status, 200);
  const singleBody = await singleRes.json();
  assert.equal(singleBody.stopped, true);
  assert.deepEqual(singleBody.cancelledCommandIds, [dispatched.dispatched[0].commandId]);

  // Stop remaining m1 via stopRoomActivity (room-wide)
  const allStopped = await stopRoomActivity(r.id, { router: fakeRouter });
  assert.deepEqual(allStopped.cancelledCommandIds, [dispatched.dispatched[1].commandId]);

  // User-initiated stop must NOT spam "处理消息失败" system messages
  const errorMessages = rooms.listRoomMessages(r.id).filter((item) => item.correlationId?.endsWith(":error"));
  assert.equal(errorMessages.length, 0);

  // Unauthorized outsider rejected with 403
  const outsiderRes = await postStop(
    new Request(`http://localhost/api/rooms/${r.id}/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "outsider" }),
    }),
    { params: Promise.resolve({ id: r.id }) },
  );
  assert.equal(outsiderRes.status, 403);
});

test("room stop fences an admission that is about to resolve and prevents the next batch", async () => {
  let r = rooms.createRoom({ name: "延迟派发", creator: { sessionId: randomUUID(), name: "甲", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "乙", cwd: root });
  r = ensureRoomSessionIsolation(r.id);
  const sessionIds = r.members.map(member => member.binding.sessionId);
  rooms.configureRoomCoordination(r.id, { mode: "manual", coordinatorSessionId: sessionIds[0], maxConcurrency: 1, requestedBy: sessionIds[0] });
  const message = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "两人依次回复" });
  const started = Promise.withResolvers();
  const admission = Promise.withResolvers();
  const seen = [];
  const stopped = [];
  const router = {
    ...fakeRouter,
    async dispatchSessionMessage(input, guard) {
      const id = randomUUID();
      seen.push(input.targetSessionId);
      started.resolve();
      await admission.promise;
      assert.equal(guard.canDispatch(), false);
      return { commandId: id, status: "queued" };
    },
    async cancelCommand(id) { stopped.push(id); },
  };
  const dispatch = dispatchRoomChat(r.id, { messageId: message.id, content: message.content, targetSessionIds: sessionIds, router });
  await started.promise;
  await stopRoomActivity(r.id, { router });
  admission.resolve();
  const result = await dispatch;
  assert.deepEqual(seen, sessionIds.slice(0, 1));
  assert.equal(stopped.length, 1);
  assert.equal(result.dispatched.length, 0);
  assert.deepEqual(result.skipped.map(item => item.code), ["ROOM_STOPPED", "ROOM_STOPPED"]);
});

test("a new two-member relay can start after a targeted stop in a previous turn", async () => {
  let r = rooms.createRoom({ name: "接力恢复", creator: { sessionId: randomUUID(), name: "甲", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "乙", cwd: root });
  r = ensureRoomSessionIsolation(r.id);
  await stopRoomActivity(r.id, { targetSessionId: r.members[0].binding.sessionId, router: fakeRouter });
  const message = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "开启新一轮" });
  const seen = [];
  const router = {
    ...fakeRouter,
    async dispatchSessionMessage(input) {
      seen.push(input.targetSessionId);
      return { commandId: randomUUID(), status: "completed" };
    },
  };
  const result = await runRoomRelay(r.id, { messageId: message.id, content: message.content, memberIds: r.members.map(item => item.memberId), router });
  assert.equal(result.commandIds.length, 2);
  assert.deepEqual(seen, r.members.map(item => item.binding.sessionId));
});
