import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createJiti } from "jiti";
import { estimatePromptTokens } from "./prompt-input-policy.ts";

test("prediction follows the selected branch and isolates cancellation between callers", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-predict-api-"));
  const state = { busy: false, calls: [], leaves: [], run: null };
  globalThis.__predictionFixture = state;
  try {
    const stub = path.join(directory, "stub.ts");
    await writeFile(stub, `
      const state = globalThis.__predictionFixture;
      export const SessionManager = { open: () => ({
        getLeafId: () => "a", getEntries: () => [{ id: "a" }, { id: "branch" }], getCwd: () => "/fixture",
      }) };
      export const buildSessionContext = (entries, leaf) => {
        state.leaves.push(leaf);
        if (state.messages) return { messages: state.messages, entryIds: state.messages.map((_, i) => i === state.messages.length - 1 ? "a" : "m" + i) };
        return { messages: [
          { role: "user", content: "earlier goal on " + leaf },
          { role: "toolResult", content: [{ type: "text", text: "test result" }] },
          { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished" }] },
        ], entryIds: ["u", "t", "a"], model: { provider: "fixture", modelId: "small" } };
      };
      export const resolveSessionPath = async () => "/fixture/session";
      export const getRpcSession = () => ({ isRunning: () => state.busy, inner: { model: state.liveModel } });
      export const getComposerSessionModel = (_id, live, saved) => live ? { provider: live.provider, modelId: live.id } : saved;
      export const createTrustedModelServices = async () => ({
        settingsManager: { getEnabledModels: () => undefined },
        modelRuntime: { completeSimple: async (model, input, options) => {
          state.calls.push({ model, input, options });
          return state.run
            ? state.run(options)
            : { stopReason: "stop", content: [{ type: "text", text: "Please continue." }] };
        } },
      });
      export const resolveVisibleModels = async () => ({ visible: [
        { provider: "fixture", id: "small", ...state.limits },
        { provider: "fixture", id: "large", reasoning: true },
      ] });
    `);
    let source = await readFile("lib/input-prediction-server.ts", "utf8");
    for (const name of ["@earendil-works/pi-coding-agent", "./session-reader", "./rpc-manager", "./model-runtime-context", "./model-scope", "./composer-assistance/session-model"]) {
      source = source.replaceAll(JSON.stringify(name), JSON.stringify(stub.replaceAll("\\", "/")));
    }
    for (const name of ["request-security", "bounded-json", "reply-suggestions", "input-prediction", "composer-assistance/reasoning", "composer-assistance/prediction-context"]) {
      source = source.replaceAll(JSON.stringify("./" + name), JSON.stringify(path.resolve("lib/" + name + ".ts").replaceAll("\\", "/")));
    }
    const file = path.join(directory, "server.ts");
    await writeFile(file, source);
    const { handlePrediction } = await createJiti(import.meta.url).import(file);
    const request = (extra = {}, signal) => new Request("http://localhost:30141/api", {
      method: "POST",
      headers: { host: "localhost:30141", "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, model: { provider: "fixture", modelId: "small" }, timeoutMs: 5000, sourceEntryId: "a", ...extra }),
      signal,
    });

    assert.equal((await handlePrediction(request({ enabled: false }), "one")).status, 200);
    assert.equal(state.calls.length, 0);
    const response = await handlePrediction(request({ leafId: "branch" }), "one");
    assert.equal((await response.json()).text, "Please continue.");
    assert.equal(state.calls.length, 1);
    assert.match(state.calls[0].input.messages[0].content, /earlier goal on branch/);
    assert.match(state.calls[0].input.messages[0].content, /test result/);
    await handlePrediction(request({ leafId: "branch" }), "one");
    assert.equal(state.calls.length, 1, "completed results are cached");
    assert.equal((await handlePrediction(request({ leafId: "missing" }), "one")).status, 409);
    assert.equal((await handlePrediction(request({ model: { provider: "other", modelId: "unknown" } }), "one")).status, 422);
    state.busy = true;
    assert.equal((await handlePrediction(request(), "one")).status, 409);
    assert.equal(state.calls.length, 1);
    state.busy = false;

    let finish;
    const started = Promise.withResolvers();
    state.run = options => new Promise((resolve, reject) => {
      finish = () => resolve({ stopReason: "stop", content: [{ type: "text", text: "A shared result." }] });
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      started.resolve();
    });
    const controller = new AbortController();
    const first = handlePrediction(request({}, controller.signal), "shared");
    await started.promise;
    const second = handlePrediction(request(), "shared");
    await setImmediate();
    controller.abort();
    assert.equal((await first).status, 422);
    assert.equal(state.calls.at(-1).options.signal.aborted, false);
    finish();
    assert.equal((await (await second).json()).text, "A shared result.");
    assert.equal(state.calls.length, 2, "overlapping subscribers make one provider call");

    const cancelled = Promise.withResolvers();
    state.run = ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => { cancelled.resolve(); reject(signal.reason); }, { once: true });
    });
    const loneController = new AbortController();
    const alone = handlePrediction(request({}, loneController.signal), "cancelled");
    await setImmediate();
    loneController.abort();
    await cancelled.promise;
    assert.equal((await alone).status, 422);
    state.run = null;
    assert.equal((await (await handlePrediction(request(), "cancelled")).json()).text, "Please continue.");
    assert.equal(state.calls.length, 4, "cancelled requests leave the same source eligible for retry");

    const longReply = "字".repeat(80);
    state.run = async () => ({ stopReason: "stop", content: [{ type: "text", text: longReply }] });
    const read = async (preferences) => (await (await handlePrediction(request(preferences), "preferences")).json()).text;
    assert.equal(await read(), "字".repeat(50), "the server enforces the default even when the model exceeds it");
    assert.match(state.calls.at(-1).input.systemPrompt, /at most 50 characters/);
    assert.equal((await handlePrediction(request({ maxCharacters: 51 }), "preferences")).status, 422);
    assert.equal(await read({ maxCharacters: 20 }), "字".repeat(20));
    const custom = { maxCharacters: 20, prompt: "Prefer a follow-up question." };
    assert.equal(await read(custom), "字".repeat(20));
    assert.match(state.calls.at(-1).input.systemPrompt, /at most 20 characters/);
    assert.match(state.calls.at(-1).input.systemPrompt, /Prefer a follow-up question\./);
    assert.equal(state.calls.length, 7, "length and prompt each affect the server cache key");
    assert.equal(await read(custom), "字".repeat(20));
    assert.equal(state.calls.length, 7);

    const follow = () => handlePrediction(request({ model: null }), "follow");
    assert.equal((await follow()).status, 200);
    assert.equal(state.calls.at(-1).model.id, "small", "cold dialogs follow the saved model");
    state.liveModel = { provider: "fixture", id: "large" };
    assert.equal((await follow()).status, 200);
    assert.equal(state.calls.at(-1).model.id, "large", "model changes invalidate cached predictions for the same reply");
    assert.equal(state.calls.at(-1).options.reasoning, "minimal");
    assert.equal(state.calls.at(-1).options.maxTokens, 3072, "leave room for reasoning before the prediction");
    assert.equal(state.calls.length, 9);
    state.liveModel = { provider: "fixture", id: "unavailable" };
    const unavailable = await follow();
    assert.equal(unavailable.status, 422);
    assert.equal((await unavailable.json()).reason, "model_unavailable");
    assert.equal(state.calls.length, 9);

    const user = { role: "user", content: "What failed?" };
    const reply = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Missing file" }] };
    const huge = { role: "toolResult", content: "log".repeat(75_000) };
    const recent = { role: "toolResult", content: "recent result" };
    state.messages = [huge, user, huge, recent, reply];
    state.run = null;
    const long = () => handlePrediction(request(), "long");
    assert.equal((await (await long()).json()).text, "Please continue.");
    assert.equal(state.calls.length, 10);
    const { conversation } = JSON.parse(state.calls.at(-1).input.messages[0].content);
    assert.deepEqual(JSON.parse(conversation), [user, recent, reply]);
    state.messages[0] = { ...huge, content: "edited prefix" };
    assert.equal((await long()).status, 200);
    assert.equal(state.calls.length, 10, "the filtered snapshot is stable for cache hits");
    state.messages = [{ ...user, content: "x".repeat(160_000) }, reply];
    state.limits = { contextWindow: 128 };
    const oversized = await long();
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).reason, "context_too_large");
    assert.equal(state.calls.length, 10, "even the instruction envelope cannot fit this tiny model");
    state.limits = undefined;
    const recovered = await long();
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).text, "Please continue.");
    assert.equal(state.calls.length, 11, "an oversized question alone must not block prediction");
    const excerpts = JSON.parse(JSON.parse(state.calls.at(-1).input.messages[0].content).conversation);
    assert.deepEqual(excerpts.map(m => m.role), ["user", "assistant"]);
    assert.match(excerpts[0].content, /^x+\n\[…\]\nx+$/);
    assert.equal(excerpts[1].content, "Missing file");
    assert.equal(state.messages[0].content.length, 160_000, "history remains intact");

    const oversizedAnswer = { ...reply, content: [
      { type: "thinking", thinking: "private reasoning" },
      { type: "text", text: "开头" + "数据🙂".repeat(52_000) + "最终结果" },
    ] };
    state.messages = [{ ...user, content: [
      { type: "image", data: "image bytes" },
      { type: "text", text: "目标" + "文件".repeat(84_000) + "待核对" },
    ] }, huge, oversizedAnswer];
    state.limits = { contextWindow: 4096, maxTokens: 320 };
    const smallWindow = await long();
    assert.equal(smallWindow.status, 200);
    const { input, options } = state.calls.at(-1);
    const payload = input.messages[0].content;
    assert.equal(options.maxTokens, 320);
    assert.ok(estimatePromptTokens(input.systemPrompt + payload) + options.maxTokens < 4096);
    assert.doesNotMatch(payload, /image bytes|private reasoning|toolResult/);
    const pair = JSON.parse(JSON.parse(payload).conversation);
    assert.match(pair[0].content, /^目标.*\[…\].*待核对$/s);
    assert.match(pair[1].content, /^开头.*\[…\].*最终结果$/s);
    assert.ok(pair.every(message => message.content.isWellFormed()));

    state.messages = [user, { ...recent, content: "logs".repeat(10_000) }, reply];
    state.limits = { contextWindow: 32_768 };
    for (const kind of ["throw", "reply"]) {
      const before = state.calls.length;
      state.run = async () => {
        if (state.calls.length === before + 1) {
          if (kind === "throw") throw Object.assign(new Error("too large"), { status: 413 });
          return { stopReason: "error", errorMessage: "context_length_exceeded" };
        }
        return { stopReason: "stop", content: [{ type: "text", text: "请再核对一次" }] };
      };
      const retry = () => handlePrediction(request(), "smaller-" + kind);
      assert.equal((await (await retry()).json()).text, "请再核对一次");
      const [initial, smaller] = state.calls.slice(before);
      assert.ok(smaller.input.messages[0].content.length < initial.input.messages[0].content.length / 4);
      assert.equal(smaller.options.signal, initial.options.signal);
      assert.equal(smaller.model, initial.model);
      assert.deepEqual(JSON.parse(JSON.parse(smaller.input.messages[0].content).conversation),
        [user, { role: "assistant", content: "Missing file" }]);
      assert.equal((await retry()).status, 200);
      assert.equal(state.calls.length, before + 2, "successful reduced input is cached");
    }
    const beforeRefusal = state.calls.length;
    state.run = async () => { throw new Error("context length exceeded"); };
    assert.equal((await long()).status, 422);
    assert.equal(state.calls.length, beforeRefusal + 2, "a second refusal ends recovery");
    state.limits = undefined;
    state.messages = [user, huge, reply];
    state.run = async () => {
      state.messages[0] = { ...user, content: "Changed" };
      return { stopReason: "stop", content: [{ type: "text", text: "outdated" }] };
    };
    assert.equal((await long()).status, 409, "actual changes to the retained exchange remain stale");
    for (const [reason, run] of [
      ["request_rejected", async () => { throw new Error("403 secret"); }],
      ["network_error", async () => { throw new TypeError("fetch failed secret"); }],
      ["timeout", async () => { throw new Error("Connection timed out secret"); }],
      ["provider_error", async () => ({ stopReason: "error", errorMessage: "503 secret" })],
      ["context_too_large", async () => ({ stopReason: "error", errorMessage: "context_length_exceeded" })],
    ]) {
      state.run = run;
      const count = state.calls.length;
      const failure = await long();
      assert.equal(failure.status, 422);
      assert.equal(state.calls.length, count + 1, "no retry of unrelated errors or almost identical small inputs");
      const data = await failure.json();
      assert.equal(data.reason, reason);
      assert.doesNotMatch(JSON.stringify(data), /secret/);
    }
  } finally {
    delete globalThis.__predictionFixture;
    await rm(directory, { recursive: true, force: true });
  }
});
