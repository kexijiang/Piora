import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-search-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { searchRoomMessages } = await jiti.import("./search.ts");
const { GET: searchApi } = await jiti.import("../../app/api/rooms/[id]/search/route.ts");
const { GET: messagesApi } = await jiti.import("../../app/api/rooms/[id]/messages/route.ts");

test.after(() => {
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

test("full-history search finds ancient messages beyond 200-message window, filters by member & image, and supports aroundSeq", async () => {
  let r = rooms.createRoom({ name: "搜索测试群", creator: { sessionId: randomUUID(), name: "阿策", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小研", cwd: root });
  r = ensureRoomSessionIsolation(r.id);
  const [m0, m1] = r.members;

  const ancient = rooms.appendRoomMessage(r.id, {
    authorKind: "session",
    authorId: m1.binding.sessionId,
    authorName: "小研",
    content: "早期关键决定：数据库采用 SQLite WAL 模式",
    images: [{ id: "img-1", mimeType: "image/png", byteLength: 10, sha256: "a".repeat(64), storedName: `${"a".repeat(64)}.png` }],
  });
  for (let i = 0; i < 220; i += 1) {
    rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: `日常闲聊 ${i}` });
  }

  // Standard default listRoomMessages only returns newest 200 (ancient is outside window)
  assert.equal(rooms.listRoomMessages(r.id).some((item) => item.id === ancient.id), false);

  // Full-history search finds it via multi-token + member + hasImages filters
  const hits = searchRoomMessages(r.id, { query: "SQLite WAL", memberId: m1.memberId, hasImages: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].messageId, ancient.id);
  assert.equal(hits[0].hasImages, true);

  // HTTP API works for member and rejects outsider
  const params = Promise.resolve({ id: r.id });
  const res = await searchApi(new Request(`http://localhost/api?sessionId=${m0.binding.sessionId}&q=SQLite&hasImages=1`), { params });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).hits[0].messageId, ancient.id);

  const denied = await searchApi(new Request("http://localhost/api?sessionId=outsider&q=SQLite"), { params });
  assert.equal(denied.status, 403);

  // aroundSeq loads the historical window containing ancient
  const aroundRes = await messagesApi(new Request(`http://localhost/api?sessionId=${m0.binding.sessionId}&aroundSeq=${ancient.seq}`), { params });
  assert.equal(aroundRes.status, 200);
  const aroundBody = await aroundRes.json();
  assert.ok(aroundBody.messages.some((item) => item.id === ancient.id));
});

test("search matches a message blob and loads a historical thread root with the hit", async () => {
  const room = rooms.createRoom({ name: "完整正文", creator: { sessionId: randomUUID(), name: "测试", cwd: root } });
  const thread = rooms.appendRoomMessage(room.id, { authorKind: "user", authorId: "u", content: "最早的主题" });
  for (let index = 0; index < 50; index += 1) {
    rooms.appendRoomMessage(room.id, { authorKind: "user", authorId: "u", content: "层级之间的消息 " + index });
  }
  const marker = "分离位置的唯一术语";
  const reply = rooms.appendRoomMessage(room.id, {
    authorKind: "user", authorId: "u", content: "填充".repeat(20_000) + marker,
    replyTo: thread.id, threadRootId: thread.id,
  });
  assert.equal(reply.payload.truncated, true);
  assert.ok(!reply.content.includes(marker));
  assert.deepEqual(searchRoomMessages(room.id, { query: marker }).map(hit => hit.messageId), [reply.id]);
  const response = await messagesApi(new Request("http://localhost/api?sessionId=" + room.members[0].binding.sessionId + "&aroundMessageId=" + reply.id), {
    params: Promise.resolve({ id: room.id }),
  });
  assert.equal(response.status, 200);
  const { messages } = await response.json();
  assert.equal(messages[0].id, thread.id);
  assert.ok(messages.some(message => message.id === reply.id));
});
