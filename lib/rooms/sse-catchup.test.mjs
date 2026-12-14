import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-sse-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { addRoomMemoryFact } = await jiti.import("./memory.ts");
const { toggleRoomReaction } = await jiti.import("./reactions.ts");
const { GET: getEvents } = await jiti.import("../../app/api/rooms/[id]/events/route.ts");

test.after(() => {
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

async function readFirstSseFrames(response, expectedCount) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frames = [];
  try {
    while (frames.length < expectedCount) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const lines = part.split("\n");
        const idLine = lines.find((line) => line.startsWith("id:"));
        const dataLine = lines.find((line) => line.startsWith("data:"));
        if (!dataLine) continue;
        frames.push({
          id: idLine ? Number(idLine.slice(3).trim()) : undefined,
          data: JSON.parse(dataLine.slice(5).trim()),
        });
      }
    }
  } finally {
    await reader.cancel();
  }
  return frames;
}

test("Room SSE serves initial snapshot with memory/reactions and incremental catchup on Last-Event-ID reconnect", async () => {
  let r = rooms.createRoom({ name: "增量SSE", creator: { sessionId: randomUUID(), name: "阿策", cwd: root } });
  r = ensureRoomSessionIsolation(r.id);
  const sessionId = r.members[0].binding.sessionId;
  const m1 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "第一条" });
  const m2 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "第二条" });
  addRoomMemoryFact(r.id, { kind: "decision", content: "使用增量 SSE" });
  toggleRoomReaction(r.id, { messageId: m1.id, emoji: "👍", actor: { actorKind: "user", actorId: "u", actorName: "你" } });

  // 1. Initial connect returns snapshot with cursor id, memory, and reactions
  const controller1 = new AbortController();
  const initialRes = await getEvents(
    new Request(`http://localhost/api/rooms/${r.id}/events?sessionId=${sessionId}`, { signal: controller1.signal }),
    { params: Promise.resolve({ id: r.id }) },
  );
  assert.equal(initialRes.status, 200);
  const initialFrames = await readFirstSseFrames(initialRes, 1);
  controller1.abort();
  assert.equal(initialFrames[0].data.type, "snapshot");
  assert.equal(initialFrames[0].id, m2.seq);
  assert.equal(initialFrames[0].data.memory.facts.length, 1);
  assert.equal(initialFrames[0].data.reactions[m1.id]["👍"].length, 1);
  assert.deepEqual(initialFrames[0].data.audit, rooms.listRoomAudit(r.id));

  // Settings changes during a disconnection need to arrive with the missed messages.
  rooms.updateRoomProfile(r.id, sessionId, { name: r.name, description: "断线时修改说明" });
  const m3 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "断线期间的第三条" });

  // 2. Reconnect with Last-Event-ID = m2.seq returns incremental catchup containing ONLY m3
  const controller2 = new AbortController();
  const catchupRes = await getEvents(
    new Request(`http://localhost/api/rooms/${r.id}/events?sessionId=${sessionId}`, {
      headers: { "last-event-id": String(m2.seq) },
      signal: controller2.signal,
    }),
    { params: Promise.resolve({ id: r.id }) },
  );
  assert.equal(catchupRes.status, 200);
  const catchupFrames = await readFirstSseFrames(catchupRes, 1);
  controller2.abort();
  assert.equal(catchupFrames[0].data.type, "catchup");
  assert.equal(catchupFrames[0].id, m3.seq);
  assert.deepEqual(catchupFrames[0].data.messages.map((item) => item.id), [m3.id]);
  assert.deepEqual(catchupFrames[0].data.audit, rooms.listRoomAudit(r.id));
  assert.equal(catchupFrames[0].data.audit.at(-1).action, "room.updated");
});

test("reconnect delivers the entire long backlog and prefers the latest Last-Event-ID", async () => {
  const room = rooms.createRoom({ name: "长断线补帧", creator: { sessionId: randomUUID(), name: "阿策", cwd: root } });
  const sessionId = room.members[0].binding.sessionId;
  const messages = Array.from({ length: 506 }, (_, index) => rooms.appendRoomMessage(room.id, {
    authorKind: "user", authorId: "u", content: "群聊记录 " + index,
  }));
  const response = await getEvents(new Request("http://localhost/api?sessionId=" + sessionId + "&afterSeq=" + messages[0].seq, {
    headers: { "Last-Event-ID": String(messages[1].seq) },
  }), { params: Promise.resolve({ id: room.id }) });
  assert.equal(response.status, 200);
  const frames = await readFirstSseFrames(response, 2);
  assert.deepEqual(frames.flatMap(frame => frame.data.messages.map(item => item.seq)), messages.slice(2).map(item => item.seq));
  assert.deepEqual(frames.map(frame => frame.id), [messages[501].seq, messages[505].seq]);
  assert.ok(frames[0].data.memory);
  assert.ok(Array.isArray(frames[0].data.submissions));
  assert.deepEqual(frames[0].data.audit, rooms.listRoomAudit(room.id));
  assert.equal(frames[1].data.audit, undefined, "only the first page carries the current room state");
});
