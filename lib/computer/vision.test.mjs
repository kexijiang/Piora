import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { createJiti } from "jiti";
import { normalizeContext } from "@earendil-works/pi-ai";
import { convertMessages } from "@earendil-works/pi-ai/api/openai-completions";

const load = createJiti(import.meta.url);
const { probeComputerVision } = await load.import("./vision-probe.ts");
const { computerVisionPayload } = await load.import("./vision-transport.ts");
const { installImageContextPolicy, omitHistoricalImages } = await load.import("../image-context.ts");
const { runPromptWithModelFallback } = await load.import("../model-fallback.ts");
const { WindowSession } = await load.import("./session.ts");
const model = { id: "deepseek-flash", provider: "deepseek", api: "openai-completions",
  baseUrl: "https://api.deepseek.com/v1", input: ["text", "image"], reasoning: true };
const text = value => ({ type: "text", text: value });
const image = data => ({ type: "image", data, mimeType: "image/png" });
const user = data => ({ role: "user", content: [image(data)] });
const frame = (id, data = id) => ({ role: "toolResult", toolName: "computer_control", toolCallId: id,
  content: [text(`Observed ${id}`), image(data)], details: { frameId: id }, isError: false });

test("only the two latest computer frames remain in the outgoing prompt, without mutating history or other tools", () => {
  const history = [user("previous"), frame("old"), user("attached"), frame("first"), frame("second"),
    { ...frame("browser"), toolName: "browser" }, frame("third"), { ...frame("last"), content: [text("released")] }];
  const copy = structuredClone(history);
  const outgoing = omitHistoricalImages(history);
  const data = outgoing.flatMap(message => message.content.filter(block => block.type === "image").map(block => block.data));
  assert.deepEqual(data, ["attached", "second", "browser", "third"]);
  assert.equal(outgoing[3].details.frameId, "first");
  assert.equal(outgoing[3].content[0].text, "Observed first");
  assert.deepEqual(history, copy);
});

test("agent keeps JPEG bytes, respects before-provider hooks and does not tell the model to rescale normalized coordinates", async () => {
  const data = (await sharp({ create: { width: 1224, height: 460, channels: 3, background: "#334455" } }).jpeg().toBuffer()).toString("base64");
  const input = { ...frame("target", data), content: [text("Look here"), { ...image(data), mimeType: "image/jpeg" }] };
  const agent = { streamFunction: (m, context, options) => {
    assert.equal(options.cacheRetention, "none");
    return options.onPayload({ messages: convertMessages(m, normalizeContext(context), {}) }, m);
  } };
  installImageContextPolicy(agent);
  const messages = await agent.transformContext([{ role: "user", content: "Inspect" }, input]);
  assert.equal(messages[1].content[1].data, data);
  assert.doesNotMatch(JSON.stringify(messages[1].content[0]), /Map coordinates/);
  const output = await agent.streamFunction(model, { messages }, { onPayload(payload) {
    assert.equal(payload.messages.at(-1).role, "tool");
    return { ...payload, fromHook: true };
  } });
  assert.equal(output.fromHook, true);
  assert.equal(output.messages.at(-1).content[1].image_url.url, `data:image/jpeg;base64,${data}`);
  const large = (await sharp({ create: { width: 1960, height: 650, channels: 3, background: "#667788" } }).png().toBuffer()).toString("base64");
  const resized = await agent.transformContext([{ role: "user", content: "Inspect" },
    { ...frame("legacy", large), details: {} }, frame("normalized", large)]);
  assert.match(resized[1].content[1].text, /Map coordinates back/);
  assert.equal(resized[2].content[1].type, "image");
});

test("DeepSeek reattaches only matched computer images, preserving other images, tool calls and reasoning", () => {
  const desktop = frame("t1"), browser = { ...frame("t2"), toolName: "browser" };
  const messages = [desktop, browser];
  const payload = { messages: [{ role: "assistant", reasoning_content: "fixture", tool_calls: [{ id: "t1" }, { id: "t2" }] },
    ...convertMessages(model, normalizeContext({ messages }), {})] };
  const copy = structuredClone(payload);
  const next = computerVisionPayload(payload, model, messages);
  assert.equal(next.messages[0], payload.messages[0]);
  assert.equal(next.messages[1].tool_call_id, "t1");
  assert.deepEqual(next.messages[1].content[1].image_url, { url: "data:image/png;base64,t1", detail: "original" });
  assert.equal(next.messages[2].content, "Observed t2");
  assert.equal(next.messages[3].content.length, 2);
  assert.equal(next.messages[3].content[1].image_url.url, "data:image/png;base64,t2");
  for (const endpoint of [{ api: "openai-responses" }, { baseUrl: "https://api.deepseek.com.example/" }, { baseUrl: "http://localhost:8000" }]) {
    assert.equal(computerVisionPayload(payload, { ...model, ...endpoint }, messages), payload);
  }
  assert.equal(computerVisionPayload(payload, model, [frame("wrong", "t1")]), payload);
  assert.equal(computerVisionPayload(payload, model, [frame("t1", "wrong")]), payload);
  assert.deepEqual(payload, copy);
});

test("desktop frames disable automatic model failover, including after a steer, without pinning a later turn", async () => {
  const messages = [frame("earlier")];
  let discovered = 0;
  const session = {
    model, agent: { state: { messages } },
    settingsManager: { reload() { discovered++; throw new Error("Reached model discovery"); } },
  };
  const options = { session, enabled: () => true, assertActive() {}, async prompt(admit) {
    admit();
    messages.push(user("task"), frame("new"), { role: "user", content: "continue" },
      { role: "assistant", stopReason: "error", errorMessage: "503 unavailable" });
  } };
  await assert.rejects(runPromptWithModelFallback(options), /503.*\n.*电脑截图/);
  assert.equal(discovered, 0);
  await assert.rejects(runPromptWithModelFallback({ ...options, async prompt(admit) {
    admit();
    messages.push({ role: "user", content: "new task" }, { role: "assistant", stopReason: "error", errorMessage: "503 unavailable" });
  } }), /Reached model discovery/);
  assert.equal(discovered, 1);
});

test("window selection pins the approved model before capture, while app discovery alone permits fallback", async t => {
  const target = { appId: "lab", appName: "Lab", windowId: "one", title: "Private" };
  let approvals = 0;
  const desktop = new WindowSession("native", {
    async connect() {}, async close() {},
    async list() { return [target, { ...target, windowId: "two" }]; },
    async capture() { assert.fail("no window selected"); },
  }, async () => { approvals++; return true; });
  t.after(() => desktop.close());
  const messages = [];
  let discovered = 0;
  const session = {
    model, agent: { state: { messages } },
    settingsManager: { reload() { discovered++; throw new Error("Reached model discovery"); } },
  };
  const run = selection => runPromptWithModelFallback({
    session, enabled: () => true, assertActive() {}, async prompt(admit) {
      admit();
      messages.push({ role: "toolResult", toolName: "computer_control", ...selection },
        { role: "assistant", stopReason: "error", errorMessage: "503 unavailable" });
    },
  });
  await assert.rejects(run(await desktop.run("observe", {})), /Reached model discovery/);
  assert.equal(approvals, 0);
  const selection = await desktop.run("observe", { app: "Lab" });
  assert.equal(approvals, 1);
  assert.equal(JSON.parse(selection.content[0].text).windows.length, 2);
  assert.equal(selection.content.some(block => block.type === "image"), false);
  await assert.rejects(run(selection), /503.*\n.*自动切换/);
  await assert.rejects(run({ content: selection.content }), /503.*\n.*自动切换/);
  assert.equal(discovered, 1);
});

// Simulate the provider by locating the random target from the actual pixels.
// Nothing in the prompt text, tool schema or call metadata contains a target.
async function locate(data) {
  const { data: pixels, info } = await sharp(Buffer.from(data, "base64")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let x = 0, y = 0, count = 0;
  for (let i = 0; i < pixels.length; i += info.channels) {
    if (pixels[i] > 80) continue;
    x += (i / info.channels) % info.width; y += Math.floor(i / info.channels / info.width); count++;
  }
  assert.ok(count > 0);
  return { x: Math.round(x / count / info.width * 1000), y: Math.round(y / count / info.height * 1000) };
}

test("probe requires two independent correct visual decisions through SDK serialization", async () => {
  let calls = 0, first;
  const runtime = { async completeSimple(m, context, options) {
    calls++;
    const payload = options.onPayload({ messages: convertMessages(m, normalizeContext(context),
      { requiresReasoningContentOnAssistantMessages: true }) }, m);
    options.onResponse({ status: 200 });
    const last = payload.messages.at(-1);
    const target = await locate(last.content.at(-1).image_url.url.split(",")[1]);
    if (calls === 1) {
      first = target;
      assert.equal(last.role, "user");
      return { role: "assistant", api: m.api, provider: m.provider, model: m.id, stopReason: "toolUse",
        content: [{ type: "toolCall", name: "computer_control", id: "test", arguments: target }] };
    }
    assert.equal(last.role, "tool");
    assert.equal(last.tool_call_id, "test");
    assert.notEqual(first.x < 500, target.x < 500);
    return { role: "assistant", stopReason: "stop", content: [text(`${target.x},${target.y}`)] };
  } };
  const result = await probeComputerVision(runtime, model);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.transport, "native");
  assert.equal(result.stage, "complete");
  assert.equal(calls, 2);
});

test("probe rejects text-only success, bad targeting and missing readback and honors cancellation of silent providers", async () => {
  const reply = content => ({ stopReason: "stop", content });
  const call = args => reply([{ type: "toolCall", name: "computer_control", id: "probe", arguments: args }]);
  assert.equal((await probeComputerVision({ completeSimple: async () => reply([text("OK")]) }, model)).error, "tool");
  assert.equal((await probeComputerVision({ completeSimple: async () => call({ x: 0, y: 0 }) }, model)).error, "target");
  assert.equal((await probeComputerVision({ completeSimple: async (_model, context) =>
    context.messages.length === 1 ? call(await locate(context.messages[0].content[1].data)) : reply([text("OK")]) }, model)).error, "readback");
  const abort = new AbortController();
  const cancelled = await probeComputerVision({ completeSimple: async () => {
    abort.abort(); return new Promise(() => {});
  } }, model, abort.signal);
  assert.equal(cancelled.error, "cancelled");
});
