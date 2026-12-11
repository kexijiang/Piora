import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { probeModelLimits, readModelProbeLimits } = await createJiti(import.meta.url).import("./models/model-limit-probe.ts");
const model = { provider: "fixture", id: "fixture", api: "openai-completions", contextWindow: 1000, maxTokens: 500 };

function failed(status, errorMessage) {
  return async function* (_model, _context, options) {
    if (status !== undefined) options.onResponse({ status });
    yield { type: "error", error: { errorMessage } };
  };
}

test("probe recognises declared limits, not the size of the rejected request", () => {
  assert.deepEqual(readModelProbeLimits("This model's maximum context length is 128,000 tokens. You requested 1,048,576 tokens."), { contextWindow: 128000 });
  assert.deepEqual(readModelProbeLimits("max_tokens must be less than or equal to 8192"), { maxTokens: 8192 });
  assert.deepEqual(readModelProbeLimits("maximum context length is 4096 tokens, output limit: 8192"), { contextWindow: 4096 });
  assert.deepEqual(readModelProbeLimits("Requested max_tokens 8192 and input 16384 do not fit"), {});
});

test("probe falls back within the context limit to discover the separate output limit", async () => {
  const issued = [];
  const result = await probeModelLimits({
    async *streamSimple(candidate, context, options) {
      issued.push(options.maxTokens);
      assert.equal(candidate.baseUrl, model.baseUrl);
      assert.ok(context.messages[0].content.length < 32);
      assert.equal(options.maxRetries, 0);
      options.onResponse({ status: 400 });
      yield { type: "error", error: { errorMessage: issued.length === 1
        ? "maximum context length is 65,536 tokens"
        : "max_completion_tokens must be at most 2048" } };
    },
  }, model, new AbortController().signal);
  assert.equal(issued.length, 2);
  assert.ok(issued[0] > 65_536);
  assert.ok(issued[1] < 65_536);
  assert.deepEqual(result, { limits: { contextWindow: 65_536, maxTokens: 2048 } });
  assert.equal(model.contextWindow, 1000);
});

test("probe aborts generated content and classifies failures", async () => {
  const signal = new AbortController().signal;
  assert.deepEqual(await probeModelLimits({ streamSimple: failed(401, "invalid key") }, model, signal),
    { limits: {}, problem: "authentication" });
  assert.deepEqual(await probeModelLimits({ streamSimple: failed(undefined, "socket disconnected") }, model, signal),
    { limits: {}, problem: "network" });
  let aborted = false;
  assert.deepEqual(await probeModelLimits({
    async *streamSimple(_model, _context, options) {
      options.signal.addEventListener("abort", () => { aborted = true; });
      yield { type: "text_delta", delta: "OK" };
      assert.fail("the probe must stop accepting output when generation begins");
    },
  }, model, signal), { limits: {}, problem: "unknown" });
  assert.equal(aborted, true);
  assert.deepEqual(await probeModelLimits({ streamSimple: failed(401, "unused") }, { ...model, api: "custom" }, signal),
    { limits: {}, problem: "unsupported" });
});
