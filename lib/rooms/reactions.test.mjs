import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-reactions-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { submitRoomMessage } = await jiti.import("../room-submissions.ts");
const { listRoomReactions, toggleRoomReaction } = await jiti.import("./reactions.ts");
const { POST: postReaction } = await jiti.import("../../app/api/rooms/[id]/messages/[messageId]/reactions/route.ts");

globalThis.__pioraSessionMessageRouter = {
  async dispatchSessionMessage(input) { return { ...input, commandId: randomUUID(), status: "queued" }; },
  async getCommand() { return { status: "queued" }; },
  subscribeEvents() { return () => {}; },
};

test.after(() => {
  delete globalThis.__pioraSessionMessageRouter;
  delete globalThis.__pioraRoomSubmissionFlights;
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

function createTestRoom() {
  let r = rooms.createRoom({ name: "表情测试群", creator: { sessionId: randomUUID(), name: "阿策", role: "coordinator", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小研", role: "participant", cwd: root });
  return ensureRoomSessionIsolation(r.id);
}

test("reactions toggle on/off, emit SSE events, and enforce membership via HTTP", async () => {
  const r = createTestRoom();
  const msg = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "这个设计很棒" });
  const events = [];
  const off = rooms.subscribeRoomEvents(r.id, (event) => { if (event.type === "reaction") events.push(event); });
  try {
    const params = Promise.resolve({ id: r.id, messageId: msg.id });
    const sessionId = r.members[0].binding.sessionId;
    const on = await postReaction(new Request("http://localhost/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, emoji: "👍" }),
    }), { params });
    assert.equal(on.status, 200);
    const onBody = await on.json();
    assert.equal(onBody.active, true);
    assert.equal(onBody.reactions["👍"].length, 1);

    const offRes = await postReaction(new Request("http://localhost/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, emoji: "👍" }),
    }), { params });
    assert.equal(offRes.status, 200);
    assert.equal((await offRes.json()).active, false);
    assert.deepEqual(listRoomReactions(r.id), {});
    assert.equal(events.length, 2);

    const denied = await postReaction(new Request("http://localhost/api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "outsider", emoji: "👍" }),
    }), { params });
    assert.equal(denied.status, 403);
  } finally {
    off();
  }
});

test("Fast Router silent mode adds an ambient 👀 reaction without waking any member", async () => {
  const r = createTestRoom();
  const sent = await submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "收到，谢谢！",
  }, {
    route: async () => ({ mode: "silent", memberIds: [], reason: "无需回复" }),
  });
  assert.equal(sent.submission.status, "delivered");
  const all = listRoomReactions(r.id);
  assert.equal(all[sent.message.id]?.["👀"]?.length, 1);
  assert.equal(all[sent.message.id]["👀"][0].actorName, "阿策");

  // Idempotent mode: "add" does not duplicate
  toggleRoomReaction(r.id, {
    messageId: sent.message.id,
    emoji: "👀",
    mode: "add",
    actor: { actorKind: "session", actorId: r.members[0].binding.sessionId, actorName: "阿策" },
  });
  assert.equal(listRoomReactions(r.id)[sent.message.id]["👀"].length, 1);
});
