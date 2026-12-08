import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { addRoomMember, appendRoomMessage, createRoom } = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { submitRoomMessage } = await jiti.import("../room-submissions.ts");
const { regenerateRoomMessage } = await jiti.import("./regenerate.ts");
const { getTeamRunStore } = await jiti.import("../team-run-store.ts");

function setupEnv(t) {
  const prevRoot = process.env.PIORA_ROOMS_ROOT;
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const root = mkdtempSync(join(tmpdir(), "piora-regen-"));
  process.env.PIORA_ROOMS_ROOT = root;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  t.after(() => {
    if (prevRoot === undefined) delete process.env.PIORA_ROOMS_ROOT;
    else process.env.PIORA_ROOMS_ROOT = prevRoot;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(root, { recursive: true, force: true });
  });
  const created = createRoom({
    name: "IM & Regen Room",
    creator: { sessionId: "sess-a", name: "产品", role: "coordinator", instructions: "产品视角" },
  });
  addRoomMember(created.id, { sessionId: "sess-b", name: "研发", role: "participant", instructions: "研发视角" });
  return ensureRoomSessionIsolation(created.id);
}

function makeFakeRouter() {
  const dispatched = [];
  const router = {
    async hasOtherPendingSubmission() { return false; },
    async dispatchSessionMessage(input) {
      const commandId = `cmd-${dispatched.length + 1}`;
      dispatched.push({ commandId, ...input });
      return {
        commandId,
        status: "queued",
        deduplicated: false,
      };
    },
    subscribeEvents() {
      return () => {};
    },
    async getCommand(commandId) {
      return { id: commandId, status: "queued" };
    },
  };
  return { router, dispatched };
}

test("replyMode inline keeps message in main timeline while thread sets threadRootId", async (t) => {
  const room = setupEnv(t);
  const actorA = room.members[0].binding.sessionId;
  const actorB = room.members[1].binding.sessionId;
  const botMsg = appendRoomMessage(room.id, {
    authorKind: "session",
    authorId: actorB,
    authorName: "研发",
    content: "这是最初的架构方案",
  });

  const inlineRes = await submitRoomMessage(
    room.id,
    {
      sessionId: actorA,
      clientPromptId: "inline-reply-001",
      content: "展开说一下缓存层",
      intent: "share",
      replyTo: botMsg.id,
      replyMode: "inline",
    },
  );
  assert.equal(inlineRes.message.replyTo, botMsg.id);
  assert.equal(inlineRes.message.threadRootId, undefined);

  const threadRes = await submitRoomMessage(
    room.id,
    {
      sessionId: actorA,
      clientPromptId: "thread-reply-001",
      content: "我们在话题里细聊接口字段",
      intent: "share",
      replyTo: botMsg.id,
      replyMode: "thread",
    },
  );
  assert.equal(threadRes.message.replyTo, botMsg.id);
  assert.equal(threadRes.message.threadRootId, botMsg.id);

  // Replying to a message inside a thread preserves threadRootId even if inline is passed.
  const nestedRes = await submitRoomMessage(
    room.id,
    {
      sessionId: actorA,
      clientPromptId: "nested-reply-001",
      content: "继续话题",
      intent: "share",
      replyTo: threadRes.message.id,
      replyMode: "inline",
    },
  );
  assert.equal(nestedRes.message.threadRootId, botMsg.id);
});

test("regenerateRoomMessage re-dispatches the bot on the parent prompt and blocks during active TeamRun", async (t) => {
  const room = setupEnv(t);
  const actorA = room.members[0].binding.sessionId;
  const actorB = room.members[1].binding.sessionId;
  const userMsg = appendRoomMessage(room.id, {
    authorKind: "user",
    authorId: "user:local",
    authorName: "你",
    content: "请分析 SSE 重连方案的优缺点",
  });
  const botReply = appendRoomMessage(room.id, {
    authorKind: "session",
    authorId: actorB,
    authorName: "研发",
    content: "SSE 重连还可以。",
    replyTo: userMsg.id,
  });

  const { router, dispatched } = makeFakeRouter();
  const result = await regenerateRoomMessage(room.id, {
    sessionId: actorA,
    messageId: botReply.id,
    router,
  });

  assert.equal(result.sourceMessageId, userMsg.id);
  assert.equal(result.sessionId, actorB);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].targetSessionId, actorB);
  assert.match(dispatched[0].content, /重新生成/);
  assert.match(dispatched[0].content, /SSE 重连方案/);
  assert.match(dispatched[0].idempotencyKey, /^room-regen:/);

  await assert.rejects(
    () => regenerateRoomMessage(room.id, { sessionId: actorA, messageId: botReply.id, requestId: "another-request", router }),
    /已有重新生成请求/,
  );
  assert.equal(dispatched.length, 1);

  await assert.rejects(
    () => regenerateRoomMessage(room.id, { sessionId: "sess-intruder", messageId: botReply.id, router }),
    /你不在这个群聊中/,
  );

  // Start an active TeamRun and verify regenerate refuses to interfere.
  await getTeamRunStore().createTeamRun({
    roomId: room.id,
    objective: "执行工程任务",
    coordinatorMemberId: room.coordination.coordinatorMemberId,
    createdBy: { kind: "user", id: "user:local" },
  });
  await assert.rejects(
    () => regenerateRoomMessage(room.id, { sessionId: actorA, messageId: botReply.id, router }),
    /正在运行的团队任务/,
  );
});
