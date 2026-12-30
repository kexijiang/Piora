import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

const jiti = createJiti(import.meta.url);
const { generateThreeTheme } = await jiti.import("./generate.ts");
const { isGeneratedTheme } = await jiti.import("./contract.ts");
const { SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE } = await jiti.import("../custom-script/sample-template.ts");
const source = SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE.trim();
const cut = source.indexOf("renderer") + 4;
const start = source.slice(0, cut);
const rest = source.slice(cut);
const message = (text, stopReason = "stop", errorMessage) => ({ content: [{ type: "text", text }], stopReason, errorMessage });
const clipped = text => message(text, "length");
const timeout = message("", "error", "Request timed out.");

function fixture(...responses) {
  const model = { id: "artist", provider: "drawing", baseUrl: "https://unused.invalid", maxTokens: 32768, contextWindow: 64000, input: ["text"] };
  const calls = [], phases = [];
  const controller = new AbortController();
  const ctx = { model, sessionManager: { getSessionId: () => "one" }, modelRegistry: {
    streamSimple(selected, context, options) {
      assert.equal(selected, model);
      calls.push({ ...options, system: context.systemPrompt, input: context.messages[0].content });
      const next = responses.shift();
      assert.ok(next, "unexpected extra request");
      return typeof next === "function" ? next(options) : { result: async () => next };
    },
  } };
  const run = (args = "--rounds 0 雪山", zh = true) => generateThreeTheme(args, ctx, controller.signal, zh, {
    visionAgentLoaded: false, phase: value => phases.push(value),
  });
  return { calls, phases, controller, run, model, ctx };
}

test("a complete script survives a length stop even if the closing Markdown fence was lost", async () => {
  const f = fixture(clipped("Here it is\n```js\n" + source));
  const result = await f.run();
  assert.equal(result.source, source);
  assert.equal(result.recovery, "recovered");
  assert.ok(isGeneratedTheme(result));
  assert.ok(!isGeneratedTheme({ ...result, recovery: "anything" }));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].maxTokens, 16384);
});

test("length resumes mid-token, then honors the original review policy exactly once", async () => {
  const f = fixture(clipped("```js\n" + start), message(rest + "\n```\n"));
  f.model.maxTokens = 4096;
  const result = await f.run("--timeout=220 --rounds 1 雪山");
  assert.equal(result.source, source);
  assert.equal(result.recovery, "continued");
  assert.equal(result.review.status, "noVision");
  assert.deepEqual(f.phases, ["theme_continue"]);
  assert.equal(f.calls[0].input, "雪山");
  assert.deepEqual(JSON.parse(f.calls[1].input), { brief: "雪山", prefix: start });
  assert.ok(f.calls.every(c => c.maxTokens === 4096 && c.timeoutMs === 220000 && c.maxRetries === 0));
});

test("a timeout without usable code retries with a smaller brief and a capped budget", async () => {
  const f = fixture(timeout, message(source));
  const result = await f.run("--rounds 0 --timeout 45 雪山");
  assert.equal(result.recovery, "simplified");
  assert.equal(result.source, source);
  assert.deepEqual(f.phases, ["theme_simplify"]);
  assert.equal(f.calls[1].input, "雪山");
  assert.match(f.calls[1].system, /compact scene/i);
  assert.doesNotMatch(f.calls[1].system, /3500/);
  assert.equal(f.calls[1].maxTokens, 4096);
  assert.equal(f.calls[1].timeoutMs, 45000);
  assert.equal(f.calls.length, 2);
});

test("a local deadline can salvage text from a hung SDK stream without forwarding thinking", async t => {
  const expired = new AbortController();
  const original = AbortSignal.timeout;
  let next = true;
  t.mock.method(AbortSignal, "timeout", ms => {
    if (!next || ms !== 150000) return original(ms);
    next = false;
    return expired.signal;
  });
  const f = fixture(({ signal }) => {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "thinking_delta", delta: "private" });
    stream.push({ type: "text_delta", delta: start });
    setImmediate(() => {
      expired.abort(new DOMException("timeout", "TimeoutError"));
      assert.ok(signal.aborted);
      stream.push({ type: "text_delta", delta: "late" });
      stream.end();
    });
    return stream;
  }, message(rest));
  const result = await f.run();
  assert.equal(result.source, source);
  assert.equal(JSON.parse(f.calls[1].input).prefix, start);
  assert.equal(f.calls.length, 2);
});

test("a second interruption preserves progress only for the same live session, model and brief", async () => {
  const f = fixture(clipped(start), clipped(rest.slice(0, 23)), message(rest.slice(23)), message(source));
  await assert.rejects(f.run(), error => {
    assert.match(error.message, /10 分钟.+--simple.+--timeout/);
    assert.ok(!error.message.includes(start));
    return true;
  });
  assert.equal(f.calls.length, 2);
  const resumed = await f.run("--timeout 250 --rounds 0 雪山");
  assert.equal(JSON.parse(f.calls[2].input).prefix, start + rest.slice(0, 23));
  assert.equal(f.calls[2].timeoutMs, 250000);
  assert.equal(resumed.source, source);
  await f.run();
  assert.equal(f.calls[3].input, "雪山", "clear checkpoint after success");

  for (const change of [
    state => { state.model.id = "another"; },
    state => { state.model.baseUrl = "https://other.invalid"; },
    state => { state.ctx.sessionManager.getSessionId = () => "two"; },
    state => { state.ctx.sessionManager = { getSessionId: () => "one" }; },
  ]) {
    const other = fixture(clipped(start), timeout, message(source));
    await assert.rejects(other.run(), /超时/);
    change(other);
    await other.run();
    assert.equal(other.calls[2].input, "雪山");
  }
  const edit = fixture(clipped(start), timeout, message(source));
  await assert.rejects(edit.run(), /超时/);
  await edit.run("--rounds 0 海洋");
  assert.equal(edit.calls[2].input, "海洋");
});

test("draft retry budgets, expiry, opt-out and simplified prompts are enforced", async t => {
  const f = fixture(clipped(start), timeout, message(source));
  for (const invalid of ["--timeout 29", "--timeout", "--timeout=301", "--timeout=no", "--simple=yes"]) {
    await assert.rejects(f.run(invalid + " 雪山"), /30|simple/);
  }
  assert.equal(f.calls.length, 0);
  await assert.rejects(f.run(), /10 分钟/);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 601000);
  await f.run();
  assert.equal(f.calls[2].input, "雪山");
  const simple = fixture(clipped(start), timeout, message(source));
  simple.model.maxTokens = 2048;
  await assert.rejects(simple.run(), /超时/);
  await simple.run("--simple --rounds 0 雪山");
  assert.equal(simple.calls[2].input, "雪山");
  assert.match(simple.calls[2].system, /compact scene/i);
  assert.equal(simple.calls[2].maxTokens, 2048);
  const exhausted = fixture(timeout, timeout);
  await assert.rejects(exhausted.run("--rounds 0 snow", false), /timed out.*--timeout 240/);
  assert.equal(exhausted.calls.length, 2);
});

test("cancellation, model errors and rejected code cannot bypass draft validation or start another turn", async () => {
  for (const error of ["429 rate limit timeout", "401 unauthorized", "bad config"]) {
    const f = fixture(message(start, "error", error));
    await assert.rejects(f.run(), /模型配置/);
    assert.equal(f.calls.length, 1);
  }
  const invalid = source.replace("const renderer", "fetch('bad'); const renderer");
  const unsafe = fixture(clipped(start), message(invalid));
  await assert.rejects(unsafe.run(), /未能补全/);
  assert.equal(unsafe.calls.length, 2);
  const pending = Promise.withResolvers();
  const f = fixture(clipped(start), () => {
    pending.resolve();
    return { result: () => new Promise(() => {}) };
  });
  const work = f.run();
  await Promise.race([pending.promise, work]);
  f.controller.abort();
  await assert.rejects(work, { name: "AbortError" });
  assert.equal(f.calls.length, 2);
});

test("an oversized prefix falls back without sending it and all resumed scripts still require validation", async () => {
  const f = fixture(clipped(start + "a".repeat(65000)), message(source));
  f.model.contextWindow = 8192;
  const result = await f.run();
  assert.equal(result.recovery, "simplified");
  assert.equal(f.calls[1].input, "雪山");
  assert.ok(f.calls[0].maxTokens < f.model.contextWindow);
  const unsafe = fixture(clipped(start), message(rest.replace("renderer.render", "fetch('bad'); renderer.render")));
  await assert.rejects(unsafe.run(), /未能补全/);
  const final = fixture(clipped(start), clipped(rest));
  assert.equal((await final.run()).source, source);
});

test("a declared HTTP failure takes precedence over timeout wording and an explicit simple draft can be resumed", async () => {
  const denied = fixture(options => {
    options.onResponse({ status: 429 });
    return { result: async () => timeout };
  });
  await assert.rejects(denied.run(), /模型配置/);
  assert.equal(denied.calls.length, 1);
  const f = fixture(clipped(start), message(rest));
  await assert.rejects(f.run("--simple --rounds 0 雪山"), /10 分钟/);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.run("--simple --rounds 0 雪山")).source, source);
});

test("visual briefs keep the original image through continuation and isolate a new image from a saved prefix", async () => {
  const f = fixture(clipped(start), timeout, message(source));
  f.model.input.push("image");
  const run = data => generateThreeTheme("--rounds 0 蓝天", f.ctx, f.controller.signal, true, {
    referenceImages: [{ type: "image", data, mimeType: "image/png" }], phase() {}, visionAgentLoaded: false,
  });
  await assert.rejects(run("YWFh"), /超时/);
  const result = await run("YmJi");
  assert.equal(result.referenceCount, 1);
  assert.ok(isGeneratedTheme(result));
  assert.ok(!JSON.stringify(result).includes("YmJi"));
  assert.deepEqual(f.calls.map(c => c.input[1].data), ["YWFh", "YWFh", "YmJi"]);
  assert.equal(JSON.parse(f.calls[1].input[0].text).prefix, start);
  assert.equal(f.calls[2].input[0].text, "蓝天");
  assert.match(f.calls[0].system, /user reference images/);
});

test("text-only models and mismatched gateways reject reference images explicitly", async () => {
  const f = fixture(message("", "error", "This model does not support images"));
  const run = () => generateThreeTheme("--rounds 0 雪山", f.ctx, f.controller.signal, true, {
    referenceImages: [{ type: "image", data: "YWJj", mimeType: "image/png" }], phase() {}, visionAgentLoaded: false,
  });
  await assert.rejects(run(), /不支持图片输入/);
  assert.equal(f.calls.length, 0);
  f.model.input.push("image");
  await assert.rejects(run(), /不支持图片输入/);
  assert.equal(f.calls.length, 1);
});
