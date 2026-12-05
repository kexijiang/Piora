import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { buildSessionContext } from "@earendil-works/pi-coding-agent";
const jiti = createJiti(import.meta.url);
const { deleteSessionMessageEntries, persistedMessagePromptIds } = await jiti.import("./session-message-delete.ts");
const { mergePendingPrompts } = await jiti.import("./prompt-recovery.ts");
const header = { type: "session", version: 3, id: "session", cwd: "C:/workspace/project", timestamp: "2026-09-11T00:00:00Z" };
const entry = (id, parentId, message) => ({ type: "message", id, parentId, timestamp: header.timestamp, message });
const user = entry("user", null, { role: "user", content: "private text", timestamp: 1, clientPromptId: "exact-send" });
const call = entry("call", "user", { role: "assistant", content: [{ type: "toolCall", id: "tool", name: "read", arguments: { path: "a" } }], timestamp: 2 });
const result = entry("result", "call", { role: "toolResult", toolCallId: "tool", toolName: "read", content: [{ type: "text", text: "tool output" }], timestamp: 3 });
const reply = entry("reply", "result", { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 4 });

test("deleting a message erases its payload but preserves descendants and branch pointers", () => {
  const other = entry("branch", "user", { role: "user", content: "another branch", timestamp: 5 });
  const original = [header, user, call, result, reply, other];
  const deleted = deleteSessionMessageEntries(original, "user");
  assert.equal(deleted.entries[1].message, undefined);
  assert.equal(JSON.stringify(deleted.entries).includes("private text"), false);
  assert.deepEqual(deleted.entries.slice(2), original.slice(2));
  assert.deepEqual(buildSessionContext(deleted.entries.slice(1), "reply").messages.map(message => message.role), ["assistant", "toolResult", "assistant"]);
  assert.deepEqual(buildSessionContext(deleted.entries.slice(1), "branch").messages.map(message => message.content), ["another branch"]);
  assert.deepEqual(deleteSessionMessageEntries(deleted.entries, "user").entries, deleted.entries, "repeated requests are idempotent");
});

test("deleting an assistant message also erases its tool results and retains the following reply", () => {
  const deleted = deleteSessionMessageEntries([header, user, call, result, reply], "call");
  assert.deepEqual(deleted.deletedIds, ["call", "result"]);
  assert.equal(JSON.stringify(deleted.entries).includes("tool output"), false);
  assert.deepEqual(buildSessionContext(deleted.entries.slice(1), "reply").messages.map(message => message.role), ["user", "assistant"]);
  assert.throws(() => deleteSessionMessageEntries([header, user, call, result], "result"), /对应的模型消息/);
});

test("deleting a turn's final reply also erases its collapsed thinking and tool-call steps without touching other turns or branches", () => {
  const callWithThinking = entry("call-1", "user", {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "internal reasoning" },
      { type: "toolCall", id: "tool-1", name: "read", arguments: { path: "a" } },
    ],
    timestamp: 2,
  });
  const result1 = entry("result-1", "call-1", { role: "toolResult", toolCallId: "tool-1", toolName: "read", content: [{ type: "text", text: "tool-1 output" }], timestamp: 3 });
  const call2 = entry("call-2", "result-1", {
    role: "assistant",
    content: [{ type: "toolCall", id: "tool-2", name: "bash", arguments: { command: "pwd" } }],
    timestamp: 4,
  });
  const result2 = entry("result-2", "call-2", { role: "toolResult", toolCallId: "tool-2", toolName: "bash", content: [{ type: "text", text: "tool-2 output" }], timestamp: 5 });
  const finalReply = entry("reply-1", "result-2", { role: "assistant", content: [{ type: "text", text: "final answer" }], timestamp: 6 });
  const nextUser = entry("user-2", "reply-1", { role: "user", content: "follow-up question", timestamp: 7 });
  const nextReply = entry("reply-2", "user-2", { role: "assistant", content: [{ type: "text", text: "second answer" }], timestamp: 8 });

  const deleted = deleteSessionMessageEntries([header, user, callWithThinking, result1, call2, result2, finalReply, nextUser, nextReply], "reply-1");
  assert.deepEqual(new Set(deleted.deletedIds), new Set(["reply-1", "result-2", "call-2", "result-1", "call-1"]));
  const serialized = JSON.stringify(deleted.entries);
  assert.equal(serialized.includes("internal reasoning"), false);
  assert.equal(serialized.includes("tool-1 output"), false);
  assert.equal(serialized.includes("tool-2 output"), false);
  assert.equal(serialized.includes("final answer"), false);
  assert.deepEqual(
    buildSessionContext(deleted.entries.slice(1), "reply-2").messages.map(message => message.role),
    ["user", "user", "assistant"],
  );

  // If another branch forks off a mid-turn step, keep that shared prefix intact.
  const altReply = entry("alt-reply", "result-1", { role: "assistant", content: [{ type: "text", text: "branch answer" }], timestamp: 9 });
  const branched = deleteSessionMessageEntries([header, user, callWithThinking, result1, call2, result2, finalReply, altReply], "reply-1");
  assert.deepEqual(new Set(branched.deletedIds), new Set(["reply-1", "result-2", "call-2"]));
  assert.deepEqual(
    buildSessionContext(branched.entries.slice(1), "alt-reply").messages.map(message => message.role),
    ["user", "assistant", "toolResult", "assistant"],
  );
});

test("deleting a reply after a deleted user prompt stops at the deleted prompt boundary", () => {
  const firstReply = entry("reply-a", "user", { role: "assistant", content: [{ type: "text", text: "first turn reply" }], timestamp: 2 });
  const secondUser = entry("user-b", "reply-a", { role: "user", content: "second turn question", timestamp: 3 });
  const secondCall = entry("call-b", "user-b", { role: "assistant", content: [{ type: "thinking", thinking: "turn b thinking" }, { type: "toolCall", id: "tb", name: "read", arguments: { path: "b" } }], timestamp: 4 });
  const secondResult = entry("result-b", "call-b", { role: "toolResult", toolCallId: "tb", toolName: "read", content: [{ type: "text", text: "b content" }], timestamp: 5 });
  const secondReply = entry("reply-b", "result-b", { role: "assistant", content: [{ type: "text", text: "second turn reply" }], timestamp: 6 });

  const afterUserDelete = deleteSessionMessageEntries([header, user, firstReply, secondUser, secondCall, secondResult, secondReply], "user-b");
  const afterReplyDelete = deleteSessionMessageEntries(afterUserDelete.entries, "reply-b");
  assert.deepEqual(new Set(afterReplyDelete.deletedIds), new Set(["reply-b", "result-b", "call-b"]));
  assert.deepEqual(
    buildSessionContext(afterReplyDelete.entries.slice(1), "reply-b").messages.map(message => message.role),
    ["user", "assistant"],
  );
  assert.ok(JSON.stringify(afterReplyDelete.entries).includes("first turn reply"));
});

test("deleting a branch reply preserves all results of the shared call", () => {
  const parallelCall = entry("parallel", "user", { ...call.message, content: [
    ...call.message.content,
    { type: "toolCall", id: "second", name: "read", arguments: { path: "b" } },
  ] });
  const firstResult = { ...result, parentId: parallelCall.id };
  const secondResult = entry("result-b", firstResult.id, { ...result.message, toolCallId: "second" });
  const altResult = entry("result-alt", firstResult.id, { ...result.message, toolCallId: "second" });
  const mainReply = { ...reply, parentId: secondResult.id };
  const altReply = entry("reply-alt", altResult.id, reply.message);
  const deleted = deleteSessionMessageEntries([header, user, parallelCall, firstResult, secondResult, mainReply, altResult, altReply], mainReply.id);

  assert.deepEqual(deleted.deletedIds, [mainReply.id]);
  for (const leaf of [mainReply.id, altReply.id]) {
    assert.deepEqual(buildSessionContext(deleted.entries.slice(1), leaf).messages
      .filter(message => message.role === "toolResult").map(message => message.toolCallId), ["tool", "second"]);
  }
});

test("session status entries and compaction do not split a turn or erase another turn's reused tool ID", () => {
  const notice = { type: "custom_message", customType: "piora-subagent-completion", id: "notice", parentId: "result", timestamp: header.timestamp, content: "finished", display: true };
  const compact = { type: "compaction", id: "compact", parentId: notice.id, timestamp: header.timestamp, summary: "earlier summary", firstKeptEntryId: call.id, tokensBefore: 100 };
  const first = { ...reply, parentId: compact.id };
  const nextUser = entry("next-user", first.id, { role: "user", content: "follow-up", timestamp: 6 });
  const nextCall = entry("next-call", nextUser.id, call.message);
  const nextResult = entry("next-result", nextCall.id, result.message);
  const nextReply = entry("next-reply", nextResult.id, reply.message);

  const deleted = deleteSessionMessageEntries([header, user, call, result, notice, compact, first, nextUser, nextCall, nextResult, nextReply], first.id);
  assert.deepEqual(new Set(deleted.deletedIds), new Set([first.id, call.id, result.id]));
  assert.equal(deleted.entries.find(entry => entry.id === compact.id), compact);
  assert.ok(buildSessionContext(deleted.entries.slice(1), nextReply.id).messages.some(message => message === nextResult.message));
});

test("deleting a terminal tool step keeps preceding intermediate records without a final reply", () => {
  const thinking = entry("thinking", user.id, { role: "assistant", content: [{ type: "thinking", thinking: "keep me" }], timestamp: 2 });
  const deleted = deleteSessionMessageEntries([header, user, thinking, { ...call, parentId: thinking.id }, result], call.id);
  assert.deepEqual(deleted.deletedIds, [call.id, result.id]);
  assert.equal(deleted.entries.find(entry => entry.id === thinking.id), thinking);
});

test("compaction first-kept IDs still resolve after their message is deleted", () => {
  const compact = { type: "compaction", id: "compact", parentId: "reply", timestamp: header.timestamp, summary: "earlier summary", firstKeptEntryId: "user", tokensBefore: 100 };
  const deleted = deleteSessionMessageEntries([header, user, call, result, reply, compact], "user");
  const context = buildSessionContext(deleted.entries.slice(1), "compact");
  assert.ok(context.messages.some(message => message.role === "assistant"));
  assert.equal(JSON.stringify(context).includes("private text"), false);
});

test("deleted send receipts stop only the exact recovery copy from reappearing", () => {
  const deleted = deleteSessionMessageEntries([header, user], "user");
  const ids = persistedMessagePromptIds(deleted.entries.slice(1));
  assert.deepEqual(ids, ["exact-send"]);
  const pending = ["exact-send", "different-send"].map(id => ({ id, scope: "session", message: user.message, draft: { value: "private text", images: [], files: [] } }));
  const merged = mergePendingPrompts([], [], pending, ids);
  assert.deepEqual(merged.messages.map(message => message.clientPromptId), ["different-send"]);
});
