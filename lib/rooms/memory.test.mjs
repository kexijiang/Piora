import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-memory-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { createRoomChatProfile } = await jiti.import("../team-agent-templates.ts");
const { submitRoomMessage } = await jiti.import("../room-submissions.ts");
const { addRoomMemoryFact, getRoomMemory, removeRoomMemoryFact, updateRoomMemorySummary } = await jiti.import("./memory.ts");
const { compactRoomMemory, parseMemoryCompactionOutput } = await jiti.import("./memory-compactor.ts");
const { buildDynamicRoomChatContext } = await jiti.import("./chat-context.ts");
const { listRoomReactions } = await jiti.import("./reactions.ts");
const { GET: getMemoryApi, POST: postMemoryApi } = await jiti.import("../../app/api/rooms/[id]/memory/route.ts");
const { GET: getRoomApi } = await jiti.import("../../app/api/rooms/[id]/route.ts");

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
  let r = rooms.createRoom({
    name: "记忆测试群",
    creator: {
      sessionId: randomUUID(),
      name: "阿策",
      role: "coordinator",
      cwd: root,
      profile: createRoomChatProfile({
        role: "coordinator",
        name: "阿策",
        memoryPolicy: { recentRoomMessages: 20, includePrivateNotes: true, retainAcrossRuns: true },
      }),
    },
  });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小研", role: "participant", cwd: root });
  return ensureRoomSessionIsolation(r.id);
}

test("three-layer memory injects L2 shared blackboard to all members and L3 private notes ONLY to opted-in owner", () => {
  const r = createTestRoom();
  const [m0, m1] = r.members;
  addRoomMemoryFact(r.id, { kind: "decision", content: "前端一律使用 CSS Modules" });
  addRoomMemoryFact(r.id, { kind: "open_question", content: "是否需要支持多语言导出？" });
  rooms.appendPrivateNote(r.id, m0.binding.sessionId, "阿策的私有备忘：SECRET_NOTE_A");
  rooms.appendPrivateNote(r.id, m1.binding.sessionId, "小研的私有备忘：SECRET_NOTE_B");

  const ctx0 = buildDynamicRoomChatContext(m0.binding.sessionId, { roomId: r.id, messageId: "m1" });
  const ctx1 = buildDynamicRoomChatContext(m1.binding.sessionId, { roomId: r.id, messageId: "m1" });

  assert.match(ctx0.message.content, /前端一律使用 CSS Modules/);
  assert.match(ctx0.message.content, /是否需要支持多语言导出/);
  assert.match(ctx1.message.content, /前端一律使用 CSS Modules/);
  assert.doesNotMatch(ctx0.systemPrompt, /前端一律使用 CSS Modules|SECRET_NOTE/);
  assert.doesNotMatch(ctx1.systemPrompt, /前端一律使用 CSS Modules|SECRET_NOTE/);

  // Only m0 (includePrivateNotes: true) sees its own L3 private note; m1 does not see m0's or its own (opt-in off)
  assert.match(ctx0.message.content, /SECRET_NOTE_A/);
  assert.doesNotMatch(ctx0.message.content, /SECRET_NOTE_B/);
  assert.doesNotMatch(ctx1.message.content, /SECRET_NOTE_A/);
  assert.doesNotMatch(ctx1.message.content, /SECRET_NOTE_B/);
});

test("compaction does not overwrite manual changes or re-add a removed fact", async () => {
  const r = createTestRoom();
  const { fact } = addRoomMemoryFact(r.id, { content: "撤销的决策" });
  rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "更新设计" });
  const generated = { rollingSummary: "后台生成的摘要", extractedFacts: [{ kind: "fact", content: "撤销的决策" }] };
  const response = Promise.withResolvers();
  const compaction = compactRoomMemory(r.id, { force: true, services: { summarize: () => response.promise } });
  updateRoomMemorySummary(r.id, { rollingSummary: "人工摘要" });
  removeRoomMemoryFact(r.id, fact.id);
  addRoomMemoryFact(r.id, { content: "手工新增事实" });
  response.resolve(generated);
  assert.equal(await compaction, null);
  assert.equal(getRoomMemory(r.id).rollingSummary, "人工摘要");
  assert.deepEqual(getRoomMemory(r.id).facts.map(item => item.content), ["手工新增事实"]);
  const next = await compactRoomMemory(r.id, { force: true, services: { summarize: async () => generated } });
  assert.deepEqual(next.facts.map(item => item.content), ["手工新增事实"]);
});

test("compaction times out even when a provider ignores cancellation and frees the same room for a retry", async () => {
  const r = createTestRoom();
  rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "讨论记录" });
  const response = Promise.withResolvers();
  await assert.rejects(compactRoomMemory(r.id, {
    force: true, services: { timeoutMs: 10, summarize: () => response.promise },
  }), /超时/);
  const recovered = await compactRoomMemory(r.id, {
    force: true, services: { summarize: async () => ({ rollingSummary: "重试成功", extractedFacts: [] }) },
  });
  response.resolve({ rollingSummary: "忽略迟到结果", extractedFacts: [] });
  assert.equal(recovered.rollingSummary, "重试成功");
  assert.equal(getRoomMemory(r.id).rollingSummary, "重试成功");
});

test("compactRoomMemory folds older messages into rollingSummary while keeping the hot L1 window", async () => {
  const r = createTestRoom();
  for (let i = 1; i <= 26; i += 1) {
    rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: `讨论条目 ${i}` });
  }
  const seenBatches = [];
  const compacted = await compactRoomMemory(r.id, {
    services: {
      summarize: async ({ previousSummary, messages }) => {
        seenBatches.push({ previousSummary, count: messages.length, lastSeq: messages.at(-1).seq });
        return parseMemoryCompactionOutput(JSON.stringify({
          rollingSummary: "已完成前 18 条讨论，确定采用方案 B。",
          extractedFacts: [{ kind: "decision", content: "采用方案 B 并保留回滚开关" }],
        }));
      },
    },
  });
  assert.ok(compacted);
  assert.equal(seenBatches.length, 1);
  // 26 non-system messages minus 8 hot window = 18 compacted
  assert.equal(seenBatches[0].count, 18);
  assert.equal(compacted.summarizedThroughSeq, seenBatches[0].lastSeq);
  assert.match(compacted.rollingSummary, /采用方案 B/);
  assert.ok(compacted.facts.some((item) => item.content.includes("保留回滚开关")));

  // Running again immediately without enough new messages returns null (no-op)
  const noop = await compactRoomMemory(r.id, {
    services: { summarize: async () => { throw new Error("should not run again"); } },
  });
  assert.equal(noop, null);
});

test("/remember pins directly to room blackboard with checkmark reaction and zero LLM calls", async () => {
  const r = createTestRoom();
  const [m0] = r.members;
  const sent = await submitRoomMessage(r.id, {
    sessionId: m0.binding.sessionId,
    clientPromptId: randomUUID(),
    content: "/remember 接口响应体保持向后兼容",
  }, {
    route: async () => { throw new Error("must not invoke router for /remember"); },
  });
  assert.equal(sent.submission.status, "delivered");
  const memory = getRoomMemory(r.id);
  assert.ok(memory.facts.some((fact) => fact.content === "接口响应体保持向后兼容" && fact.sourceMessageId === sent.message.id));
  const reactions = listRoomReactions(r.id);
  assert.ok(reactions[sent.message.id]?.["✅"]?.length === 1);
});

test("memory HTTP API supports add, remove, update_summary, and rejects outsiders", async () => {
  const r = createTestRoom();
  const sessionId = r.members[0].binding.sessionId;
  const params = Promise.resolve({ id: r.id });

  const addedRes = await postMemoryApi(new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, action: "add_fact", kind: "decision", content: "统一走 SSE 增量同步" }),
  }), { params });
  assert.equal(addedRes.status, 201);
  const added = await addedRes.json();
  assert.equal(added.fact.kind, "decision");

  const getRes = await getMemoryApi(new Request(`http://localhost/api?sessionId=${sessionId}`), { params });
  assert.equal(getRes.status, 200);
  const loaded = await getRes.json();
  assert.equal(loaded.memory.facts.length, 1);
  const snapshot = await getRoomApi(new Request("http://localhost/api?sessionId=" + sessionId), { params });
  assert.equal(snapshot.status, 200);
  assert.equal((await snapshot.json()).memory.facts.length, 1);
  const outsiderSnapshot = await getRoomApi(new Request("http://localhost/api?sessionId=outsider"), { params });
  assert.equal(outsiderSnapshot.status, 403);
  assert.ok(!Object.hasOwn(await outsiderSnapshot.json(), "memory"));

  const delRes = await postMemoryApi(new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, action: "remove_fact", factId: added.fact.id }),
  }), { params });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).memory.facts.length, 0);

  removeRoomMemoryFact(r.id, "non-existent"); // idempotent no-op
  const outsider = await getMemoryApi(new Request("http://localhost/api?sessionId=outsider"), { params });
  assert.equal(outsider.status, 403);
});
