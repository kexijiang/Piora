import assert from "node:assert/strict";
import test from "node:test";
import { projectRoomActivity } from "./room-activity.ts";

const base = { sessionId: "member", runId: "run", pendingToolCalls: new Set() };
test("a room send or reaction does not project a second reply or a rejected draft into the chat", () => {
  for (const action of ["send_shared", "react", "read_shared"]) {
    const activity = projectRoomActivity({ ...base, messages: [
      { role: "user" },
      { role: "assistant", content: [{ type: "thinking", thinking: "private draft" }, { type: "toolCall", id: "call", name: "piora_room",
        arguments: { action, content: "private draft" } }] },
      { role: "toolResult", toolCallId: "call", isError: action === "send_shared", content: [{ type: "text", text: "tool result" }] },
    ], streamingMessage: { role: "assistant", content: [{ type: "thinking", thinking: " after review" }, { type: "text", text: "final explanation" }] } });
    assert.equal(activity.tools[0].status, action === "send_shared" ? "error" : "completed");
    assert.equal(activity.text, action === "read_shared" ? "final explanation" : "");
    assert.equal(activity.thinking, action === "read_shared" ? "private draft after review" : "");
    if (action !== "read_shared") assert.doesNotMatch(JSON.stringify(activity), /private draft|final explanation/);
  }
});
test("the last 32 messages bound activity details without forgetting a denied reply in the same turn", () => {
  const messages = [
    { role: "user" },
    { role: "assistant", content: [{ type: "toolCall", toolName: "piora_room", toolCallId: "send",
      input: { action: "send_shared", content: "rejected text" } }] },
    { role: "toolResult", toolCallId: "send", isError: true },
    ...Array.from({ length: 18 }, (_, i) => [
      { role: "assistant", content: [{ type: "toolCall", id: String(i), name: "read", arguments: { path: "report.txt" } }] },
      { role: "toolResult", toolCallId: String(i), content: [{ type: "text", text: "ok" }] },
    ]).flat(),
  ];
  const streamingMessage = { role: "assistant", content: [
    { type: "thinking", thinking: "rejected text" }, { type: "text", text: "rejected text" },
  ] };
  const activity = projectRoomActivity({ ...base, messages, streamingMessage });
  assert.equal(activity.tools.length, 12);
  assert.ok(activity.tools.every(item => item.name === "read" && item.output === "ok"));
  assert.doesNotMatch(JSON.stringify(activity), /rejected text/);
  const next = projectRoomActivity({ ...base, messages: [...messages, { role: "user" }],
    streamingMessage: { role: "assistant", content: [{ type: "thinking", thinking: "new step" }, { type: "text", text: "new answer" }] } });
  assert.deepEqual([next.text, next.thinking, next.tools.length], ["new answer", "new step", 0]);
});
test("partial room tool arguments do not preview draft text before the action arrives", () => {
  const activity = projectRoomActivity({ ...base, messages: [{ role: "user" }], pendingToolCalls: new Set(["pending"]),
    streamingMessage: { role: "assistant", content: [
      { type: "thinking", thinking: "draft preview" },
      { type: "toolCall", id: "pending", name: "piora_room", arguments: { content: "draft preview" } },
    ] } });
  assert.equal(activity.tools[0].status, "running");
  assert.doesNotMatch(JSON.stringify(activity), /draft preview/);
});
test("collaboration progress names the helper without broadcasting delegated prompts or raw results", () => {
  const activity = projectRoomActivity({ ...base, messages: [
    { role: "user", content: "private command" },
    { role: "assistant", content: [{ type: "toolCall", name: "Agent", id: "a",
      arguments: { description: "check contrast", subagent_type: "expert:design", prompt: "private request" } }] },
    { role: "toolResult", toolCallId: "a", content: [{ type: "text", text: "private agent result" }],
      details: { subagent: { parentSessionId: "member", agentId: "guest", agentType: "expert:design", status: "completed", result: "private findings" } } },
  ] });
  assert.equal(activity.tools[0].collaborator, "expert:design");
  assert.equal(activity.tools[0].specialistId, "guest");
  assert.equal(activity.tools[0].input, "check contrast");
  assert.doesNotMatch(JSON.stringify(activity), /private/);
});
test("room activity excludes previous turns and all user/system text", () => {
  const activity = projectRoomActivity({ ...base, messages: [
    { role: "system", content: "secret system" },
    { role: "user", content: "old private request" },
    { role: "assistant", content: [{ type: "thinking", thinking: "old private thought" }] },
    { role: "user", content: "room request" },
    { role: "assistant", content: [{ type: "text", text: "room answer" }] },
  ] });
  assert.equal(activity.text, "room answer");
  assert.equal(activity.thinking, "");
  assert.doesNotMatch(JSON.stringify(activity), /secret|private|request/);
  assert.equal(projectRoomActivity({ ...base, messages: [{ role: "assistant", content: [{ type: "text", text: "history without anchor" }] }] }).text, "");
});
test("reconnection projects thinking, active tools and failures from current runtime state", () => {
  const activity = projectRoomActivity({ ...base, pendingToolCalls: new Set(["browser"]), messages: [
    { role: "user" },
    { role: "assistant", content: [{ type: "toolCall", id: "failed", name: "bash", arguments: { command: "test" } }] },
    { role: "toolResult", toolCallId: "failed", isError: true, content: [{ type: "text", text: "failure detail" }] },
  ], streamingMessage: { role: "assistant", content: [
    { type: "thinking", thinking: "check the result" },
    { type: "toolCall", id: "browser", name: "piora_browser", arguments: { action: "navigate" } },
  ] } });
  assert.equal(activity.browser, true);
  assert.equal(activity.tools[0].status, "error");
  assert.equal(activity.tools[0].output, "failure detail");
  assert.equal(activity.tools[1].status, "running");
  assert.equal(activity.thinking, "check the result");
  assert.match(activity.phase, /piora_browser/);
});
test("long tool output and model deltas stay bounded", () => {
  const activity = projectRoomActivity({ ...base, messages: [{ role: "user" }], streamingMessage: { role: "assistant", content: [
    { type: "thinking", thinking: "a".repeat(80_000) },
    { type: "text", text: "b".repeat(80_000) },
    ...Array.from({ length: 50 }, (_, index) => ({ type: "toolCall", id: String(index), name: "read", arguments: { text: "x".repeat(4_000) } })),
  ] } });
  assert.equal(activity.text.length, 12_000);
  assert.equal(activity.thinking.length, 12_000);
  assert.equal(activity.tools.length, 12);
  assert.ok(activity.tools.every((tool) => tool.input.length <= 2_000));
});

test("prompt admission cannot expose the previous turn before the new user message arrives", () => {
  const activity = projectRoomActivity({ ...base, startedAt: 100, messages: [
    { role: "user", timestamp: 50 },
    { role: "assistant", content: [{ type: "text", text: "previous private answer" }] },
  ] });
  assert.equal(activity.text, "");
});

test("activity identifies the actual responding model including fallback", () => {
 const activity = projectRoomActivity({...base, messages:[{role:"user"}, {role:"assistant", provider:"first", model:"old"}], streamingMessage:{role:"assistant", provider:"backup", model:"current"}});
 assert.equal(activity.model, "backup/current");
});
