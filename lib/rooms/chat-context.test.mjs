import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-chat-context-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { createRoomChatProfile } = await jiti.import("../team-agent-templates.ts");
const {
  advanceMemberDeliveredSeq,
  buildDynamicRoomChatContext,
  buildIncrementalSharedContext,
  buildRoomChatSystemPrompt,
  buildRoomChatTurnMessage,
  getMemberDeliveredSeq,
} = await jiti.import("./chat-context.ts");

test.after(() => {
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

test("buildDynamicRoomChatContext injects real systemPrompt with persona, constraints, and roster", () => {
  let r = rooms.createRoom({
    name: "产品评审群",
    description: "打磨下一代群聊交互",
    creator: {
      sessionId: randomUUID(),
      name: "阿策",
      role: "coordinator",
      profile: createRoomChatProfile({
        role: "coordinator",
        name: "阿策",
        roleDescription: "产品架构负责人",
        systemPrompt: "永远先给出结论，再列依据",
        personality: ["克制冷静", "重视用户体感"],
        constraints: ["不得捏造测试数据"],
      }),
    },
  });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小研", instructions: "用户调研专家" });
  r = ensureRoomSessionIsolation(r.id);

  const ctx = buildDynamicRoomChatContext(r.members[0].binding.sessionId, { roomId: r.id, messageId: "m1" });
  assert.ok(ctx?.systemPrompt);
  for (const expected of [
    "[PIORA GROUP CHAT IDENTITY]",
    "产品评审群",
    "打磨下一代群聊交互",
    "产品架构负责人",
    "永远先给出结论，再列依据",
    "克制冷静",
    "不得捏造测试数据",
    "小研",
    "用户调研专家",
  ]) {
    assert.ok(ctx.systemPrompt.includes(expected), `systemPrompt should include ${expected}`);
  }
  assert.equal(buildDynamicRoomChatContext("unknown-session", { roomId: r.id, messageId: "m1" }), undefined);
});

test("incremental delta sync sends initial window on Turn 1, only new delta on Turn 2, and resets on session rebind", () => {
  let r = rooms.createRoom({ name: "增量同步", creator: { sessionId: randomUUID(), name: "小林" } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "小周" });
  r = ensureRoomSessionIsolation(r.id);
  const member = r.members[0];

  const m1 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "第一条历史消息" });
  const m2 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "第二条当前消息" });

  // Turn 1: initial window includes m1
  const initial = buildIncrementalSharedContext(r, member, m2.id);
  assert.equal(initial.mode, "initial");
  assert.ok(initial.messages.some((item) => item.id === m1.id));

  const turn1Prompt = buildRoomChatTurnMessage(r, member, { messageId: m2.id, content: m2.content });
  assert.match(turn1Prompt, /第一条历史消息/);
  assert.doesNotMatch(turn1Prompt, /\[PIORA GROUP CHAT IDENTITY\]/);

  // Advance cursor to m2.seq
  advanceMemberDeliveredSeq(r.id, member.memberId, member.binding.sessionId, m2.seq);
  assert.equal(getMemberDeliveredSeq(r.id, member.memberId, member.binding.sessionId), m2.seq);

  // Member replies + another member speaks + new user message arrives
  rooms.appendRoomMessage(r.id, { authorKind: "session", authorId: member.binding.sessionId, authorName: "小林", content: "我自己的回复" });
  const peerMsg = rooms.appendRoomMessage(r.id, { authorKind: "session", authorId: r.members[1].binding.sessionId, authorName: "小周", content: "小周的增量补充" });
  const m3 = rooms.appendRoomMessage(r.id, { authorKind: "user", authorId: "u", content: "第三条新消息" });

  // Turn 2: delta mode excludes already-seen m1 & m2 AND excludes member's own prior reply, includes peerMsg
  const delta = buildIncrementalSharedContext(r, member, m3.id);
  assert.equal(delta.mode, "delta");
  assert.equal(delta.messages.some((item) => item.id === m1.id), false);
  assert.equal(delta.messages.some((item) => item.id === m2.id), false);
  assert.equal(delta.messages.some((item) => item.content === "我自己的回复"), false);
  assert.equal(delta.messages.some((item) => item.id === peerMsg.id), true);

  // Rebind to a new sessionId -> cursor automatically resets to 0
  assert.equal(getMemberDeliveredSeq(r.id, member.memberId, "brand-new-session"), 0);
});

test("buildRoomChatSystemPrompt enforces skillPolicy allowlist constraints", () => {
  const r = rooms.createRoom({
    name: "技能策略群",
    creator: { sessionId: `sess-skill-${randomUUID()}`, name: "小林", role: "coordinator" },
  });
  const member = structuredClone(r.members[0]);
  member.profile.skillPolicy = { mode: "allowlist", skillNames: ["git-review", "test-runner"] };
  const promptWithList = buildRoomChatSystemPrompt(r, member);
  assert.match(promptWithList, /Skill allowlist: only use these skills when needed: git-review, test-runner/);

  member.profile.skillPolicy = { mode: "allowlist", skillNames: [] };
  const promptEmpty = buildRoomChatSystemPrompt(r, member);
  assert.match(promptEmpty, /external skills are disabled/i);
});
