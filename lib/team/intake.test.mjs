import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { classifyTeamTask, shouldStartTeamTask } = await createJiti(import.meta.url).import("./intake.ts");

test("team intake uses a small tool-free request and accepts only a completed TASK response", async () => {
  const member = { memberId: "coordinator" };
  const model = { provider: "qwen", id: "qwen4-max-preview", api: "openai-completions", reasoning: true };
  const signal = new AbortController().signal;
  const request = "检查群聊回执慢的原因，修好并验证。";
  let calls = 0;
  for (const [stopReason, text, expected] of [["stop", "TASK\n", true], ["stop", "CHAT", false], ["stop", "TASK: run a command", false], ["length", "TASK", false]]) {
    const resolveModel = async (selectedMember, requestSignal) => {
      assert.equal(selectedMember, member);
      assert.equal(requestSignal, signal);
      return { model, session: { inner: { modelRuntime: { async completeSimple(selected, context, options) {
        calls++;
        assert.equal(selected, model);
        assert.deepEqual(JSON.parse(context.messages[0].content), { request });
        assert.equal(context.tools, undefined);
        assert.equal(options.signal, signal);
        assert.equal(options.reasoning, "minimal");
        assert.equal(options.maxRetries, 0);
        assert.equal(options.maxTokens, 1024);
        return { stopReason, content: [{ type: "text", text }] };
      } } } } };
    };
    assert.equal(await classifyTeamTask(member, request, signal, resolveModel), expected);
  }
  assert.equal(calls, 4);
});

test("team intake falls back on errors and aborts a classifier that never settles", async () => {
  const member = { memberId: "coordinator" };
  let signal;
  assert.equal(await shouldStartTeamTask(member, "修复", async (_member, _content, requestSignal) => {
    signal = requestSignal;
    return new Promise(() => {});
  }, 20), false);
  assert.equal(signal.aborted, true);
  assert.equal(await shouldStartTeamTask(member, "修复", async () => { throw new Error("provider unavailable"); }), false);
});
