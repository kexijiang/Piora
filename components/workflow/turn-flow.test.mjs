import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { projectTurnFlow, callStatus, flowText } = await createJiti(import.meta.url).import("./turn-flow.ts");
const { layoutFlow } = await createJiti(import.meta.url).import("./flow-layout.ts");
const user = { role: "user", content: "test" };
const call = (toolCallId, toolName = "read") => ({ type: "toolCall", toolName, toolCallId, input: {} });
const assistant = (...content) => ({ role: "assistant", content });
const result = (toolCallId, fields) => ({ role: "toolResult", toolCallId, content: [], ...fields });

test("workflow keeps the latest turn and original batches despite out-of-order results", () => {
  const done = result("b");
  const failed = result("a", { isError: true });
  const flow = projectTurnFlow([user, assistant(call("old")), user,
    assistant({ type: "thinking", thinking: "private" }, call("a"), call("b")), done, failed,
    result("b", { isStreaming: true }), result("old"), assistant(call("c"), call("c")), assistant({ type: "text", text: "answer" })]);
  assert.deepEqual(flow.batches.map(batch => batch.map(node => node.call.toolCallId)), [["a", "b"], ["c"]]);
  assert.equal(flow.count, 3);
  assert.equal(flow.batches[0][0].result, failed);
  assert.equal(flow.batches[0][1].result, done);
  assert.equal(flowText(flow.steps[1].message), "");
  const { boxes, edges } = layoutFlow(flow.steps, false);
  assert.deepEqual(edges.map(({ from, to }) => [from, to]), [
    ["message-0", "message-1"], ["message-1", "call-a"], ["message-1", "call-b"],
    ["call-a", "message-2"], ["call-b", "message-2"], ["message-2", "call-c"], ["call-c", "message-3"],
  ]);
  assert.equal(boxes[2].y, boxes[3].y);
  assert.ok(boxes[2].x + boxes[2].width < boxes[3].x);
  assert.equal(flowText(flow.steps.at(-1).message), "answer");
  assert.equal(projectTurnFlow([user, assistant(call("a")), user]).count, 0);
  assert.equal(projectTurnFlow([user, assistant(call("a")), { ...assistant(call("b")), followsDeletedPrompt: true }]).count, 1);
});

test("unconfirmed tools never become successful on interruption and shell outcomes match the command card", () => {
  assert.equal(callStatus("read", undefined, true), "running");
  assert.equal(callStatus("read", undefined, false), "unknown");
  assert.equal(callStatus("read", result("a", { isStreaming: true }), false), "unknown");
  assert.equal(callStatus("read", result("a", { isError: true }), false), "failed");
  assert.equal(callStatus("bash", result("a", { details: { exitCode: 1 } }), false), "failed");
  assert.equal(callStatus("powershell", result("a", { details: { cancelled: true } }), false), "cancelled");
  assert.equal(callStatus("powershell", result("a", { details: { timedOut: true } }), false), "timed_out");
});

test("a background agent stays live after launch and accepts only newer same-session completion", () => {
  const agent = { agentId: "agent", parentSessionId: "parent", parentToolCallId: "a", agentType: "reviewer",
    status: "running", startedAt: 1, attempt: 1, revision: 2, description: "review", background: true,
    totalTokens: 1, totalToolUseCount: 0, result: "" };
  const messages = [user, assistant(call("a", "Agent")), result("a", { details: { subagent: agent } })];
  const completion = fields => ({ role: "custom", customType: "piora-subagent-completion", details: { subagent: { ...agent, ...fields } } });
  const node = () => projectTurnFlow(messages, "parent").batches[0][0];
  assert.equal(callStatus("Agent", node().result, false, node().agent), "running");
  messages.push(completion({ revision: 4, status: "completed", result: "ok" }),
    completion({ revision: 3, status: "failed" }), completion({ revision: 5, parentSessionId: "elsewhere", status: "cancelled" }));
  assert.equal(node().agent.result, "ok");
  assert.equal(callStatus("Agent", node().result, false, node().agent), "completed");
});
