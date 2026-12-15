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

test("probe requires whole token counts and never guesses units, shorthand or malformed grouping", () => {
  for (const value of ["8k tokens", "8 K tokens", "2.5 million tokens", "512 characters", "512 bytes", "12,34 tokens", "8,192.5", "2e5", "1 024 tokens", "64-128", "32/64", "10万"]) {
    for (const prefix of ["maximum output length is ", "max_tokens must be at most ", "maximum context length is "]) {
      assert.deepEqual(readModelProbeLimits(prefix + value), {}, prefix + value);
    }
  }
  assert.deepEqual(readModelProbeLimits('{"message":"maximum output length is 8,192 tokens."}'), { maxTokens: 8192 });
  assert.deepEqual(readModelProbeLimits("maximum context length is 128000 tokens. Output limit: 8k tokens"), { contextWindow: 128000 });
  assert.deepEqual(readModelProbeLimits("max_completion_tokens must be at most 2048."), { maxTokens: 2048 });
  const cutoff = "maximum output length is 8".padStart(8192, " ");
  assert.deepEqual(readModelProbeLimits(cutoff + "K tokens"), {}, "the scan limit cannot turn a prefix into a complete value");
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
  assert.deepEqual(await probeModelLimits({ streamSimple: failed(400, "maximum output length is 8K tokens") }, model, signal),
    { limits: {}, problem: "unknown" });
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

test("feature probes distinguish an unsupported parameter value from a rejected capability", async () => {
  async function probe(messages) {
    const result = await probeModelLimits({
      async *streamSimple(_, context, options) {
        options.onPayload?.(context);
        options.onResponse({ status: 400 });
        yield { type: "error", error: { errorMessage: messages.shift() } };
      },
    }, model, new AbortController().signal, true);
    assert.equal(messages.length, 0);
    return result.features;
  }
  assert.deepEqual(await probe(["missing limits", "Unsupported image format. Expected JPEG",
    "Unsupported parameter: temperature. Request contains tools",
    "Unsupported value: 'reasoning_effort' does not support 'low'. Try 'medium' instead."]),
  { image: "unknown", tools: "unknown", reasoning: "unknown" });
  assert.deepEqual(await probe(["missing limits", "Model does not support image input",
    "Unknown parameter: 'tools'", "reasoning_effort is not supported for this model"]),
  { image: "rejected", tools: "rejected", reasoning: "rejected" });
  assert.deepEqual(await probe(["missing limits", "当前模型不支持图片输入。",
    "Tool calling is not supported", "Adaptive thinking is not supported. Use enabled instead."]),
  { image: "rejected", tools: "rejected", reasoning: "unknown" });
  assert.deepEqual(await probe(["missing limits", "Invalid content type. image_url is only supported by certain models.",
    "Invalid content type.", "Gateway timeout"]),
  { image: "rejected", tools: "unknown", reasoning: "unknown" });
});

test("combined probe isolates a failed limits request and a dropped image field, and stops on cancellation", async () => {
  const controller = new AbortController();
  const calls = [];
  const result = await probeModelLimits({
    async *streamSimple(_, context, options) {
      calls.push(options.maxTokens);
      if (calls.length === 1) throw new Error("socket disconnected");
      if (calls.length === 2) {
        options.onPayload({ messages: [] });
        options.onResponse({ status: 200 });
        yield { type: "done" };
      } else {
        options.onPayload({ tools: context.tools });
        options.onResponse({ status: 200 });
        yield { type: "toolcall_start" };
        assert.fail("never execute tools");
      }
    },
  }, model, controller.signal, true);
  assert.deepEqual(result.features, { image: "unknown", tools: "accepted", reasoning: "accepted" });
  assert.equal(result.problem, "network");
  assert.deepEqual(calls.slice(1), [16,16,16]);
  let issued = 0;
  await probeModelLimits({ async *streamSimple() {
    issued++;
    controller.abort();
    yield { type: "error", error: { errorMessage: "cancelled" } };
  } }, model, controller.signal, true);
  assert.equal(issued, 1);
});
