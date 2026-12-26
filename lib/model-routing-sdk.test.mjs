import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createSdkTestFixture } from "./pi-sdk-test-fixture.mjs";

const jiti = createJiti(import.meta.url);
const { AgentSessionWrapper, startRpcSession } = await jiti.import("./rpc-manager.ts");
const { writeModelFallbackConfig } = await jiti.import("./model-fallback-config.ts");
const { managedTeamStartOptions } = await jiti.import("./team-agent-tools.ts");
const provider = "piora-migration-test";
const overflow = "CREATE INFERENCE REQ FAILED: Exception('input too long, exceed max input length, max input length is 344064, current input length is 346131')\n[InferSrv.003002008.413] details: modelId: internal-alias-1214;";

async function scenario(t, { failure, enabled = true, pinned = false, onBackup } = {}) {
  const f = await createSdkTestFixture(t, {
    modelIds: ["A", "B", "C"],
    step: async ({ modelId }) => {
      if (modelId === "B" && failure) throw new Error(failure);
      if (modelId === "C") await onBackup?.();
      return [{ type: "text", text: "Received by " + modelId }];
    },
  });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = f.agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  writeModelFallbackConfig({ enabled }, f.agentDir);
  const session = await f.create();
  session.settingsManager.getEnabledModels = () => [provider + "/B", provider + "/C"];
  const options = pinned ? managedTeamStartOptions({
    modelPolicy: { mode: "pinned", provider, modelId: "B", thinkingLevel: "off" },
    workspacePolicy: { mode: "read_only" }, toolPolicy: { mode: "inherit" }, skillPolicy: { mode: "inherit" },
  }) : {};
  const wrapper = new AgentSessionWrapper(session, "normal", options);
  wrapper.start();
  await wrapper.waitUntilReady();
  t.after(async () => { wrapper.destroy(); await wrapper.shutdownForFileMutation(); });
  const events = [];
  wrapper.onEvent(event => events.push(event));
  const select = modelId => wrapper.send({ type: "set_model", provider, modelId });
  const send = async () => {
    const finished = Promise.withResolvers();
    const off = wrapper.onEvent(event => { if (event.type === "prompt_done") finished.resolve(event); });
    try {
      await wrapper.send({ type: "prompt", message: "One synthetic request" });
      return await finished.promise;
    } finally { off(); }
  };
  assert.equal(session.model.id, "A");
  assert.deepEqual(await select("B"), { provider, id: "B", compacted: false });
  return { ...f, session, wrapper, events, select, send,
    requestsSent: () => f.requests.map(request => request.provider + "/" + request.modelId),
    history: () => SessionManager.open(session.sessionFile).getBranch(),
  };
}

test("confirmed A → B reaches B immediately, even when the provider reports an unrelated modelId", { timeout: 30000 }, async t => {
  const f = await scenario(t, { failure: overflow });
  await f.send();
  assert.deepEqual(f.requestsSent(), [provider + "/B"]);
  const error = f.history().findLast(entry => entry.message?.role === "assistant").message;
  assert.equal(error.provider, provider);
  assert.equal(error.model, "B");
  assert.equal(error.errorMessage, overflow);
  assert.deepEqual(f.events.find(event => event.type === "prompt_error").requestModel, { provider, modelId: "B" });
});

test("503 continues once with C, exposes the same switch in events and on disk, and retains C", { timeout: 30000 }, async t => {
  const f = await scenario(t, { failure: "503 Service unavailable" });
  await f.send();
  assert.deepEqual(f.requestsSent(), [provider + "/B", provider + "/C"]);
  const event = f.events.find(item => item.type === "model_fallback");
  const saved = f.history().find(entry => entry.customType === "piora-model-fallback");
  assert.deepEqual(event.model, { provider, id: "C" });
  assert.equal(f.wrapper.getStreamConnectState().modelFallbacks, undefined);
  assert.equal(event.from, provider + "/B");
  assert.equal(event.to, provider + "/C");
  assert.equal(event.reason, "HTTP 503");
  assert.equal(event.reason, saved.details.reason);
  assert.equal(event.attempt, saved.details.attempt);
  assert.equal(f.history().filter(entry => entry.message?.role === "user").length, 1);
  assert.deepEqual(f.wrapper.getRuntimeState("chat").model, { provider, id: "C" });
  assert.equal(f.events.some(event => event.type === "prompt_error"), false);
  await f.send();
  assert.deepEqual(f.requestsSent(), [provider + "/B", provider + "/C", provider + "/C"]);
  const restored = await f.create(SessionManager.open(f.session.sessionFile));
  assert.equal(restored.model.id, "C");
  await restored.prompt("After reopening");
  assert.equal(f.requests.at(-1).modelId, "C");
});

for (const [title, options] of [
  ["disabled", { enabled: false, failure: "503 unavailable" }],
  ["pinned team", { pinned: true, failure: "503 unavailable" }],
  ["HTTP 500 wrapped input overflow", { failure: "HTTP 500: " + overflow }],
  ["invalid request", { failure: "HTTP 500: invalid_request_error: messages must be an array" }],
]) {
  test(title + " never contacts another model", { timeout: 30000 }, async t => {
    const f = await scenario(t, options);
    await f.send();
    assert.deepEqual(f.requestsSent(), [provider + "/B"]);
    assert.equal(f.events.filter(event => event.type === "prompt_error").length, 1);
    assert.equal(f.events.some(event => event.type === "model_fallback"), false);
    assert.equal(f.session.model.id, "B");
  });
}

test("switch during fallback is rejected and stop does not start a third request", { timeout: 30000 }, async t => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const f = await scenario(t, { failure: "503 unavailable", onBackup: () => { started.resolve(); return gate.promise; } });
  const done = f.send();
  await started.promise;
  try {
    const reconnect = f.wrapper.getStreamConnectState();
    assert.deepEqual(reconnect.model, { provider, id: "C" });
    assert.equal(reconnect.runId, f.events.find(event => event.type === "model_fallback").runId);
    assert.deepEqual(reconnect.modelFallbacks, [f.history().find(entry => entry.customType === "piora-model-fallback").details]);
    await assert.rejects(f.select("A"), /busy|running|streaming/i);
    await f.wrapper.send({ type: "abort" });
    assert.equal((await done).aborted, true);
    assert.deepEqual(f.requestsSent(), [provider + "/B", provider + "/C"]);
    assert.equal(f.events.some(event => event.type === "prompt_error"), false);
  } finally { gate.resolve(); }
});

test("a confirmed choice survives closing the wrapper before the first prompt", { timeout: 30000 }, async t => {
  const f = await createSdkTestFixture(t);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = f.agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  await mkdir(join(f.agentDir, "sessions"), { recursive: true });
  await writeFile(join(f.agentDir, "models.json"), JSON.stringify({ providers: { [provider]: {
    api: "openai-completions", baseUrl: "https://unused.invalid", apiKey: "fixture-only",
    models: ["A", "B"].map(id => ({ id, name: id, input: ["text"], reasoning: false, contextWindow: 100000, maxTokens: 100 })),
  } } }));
  await writeFile(join(f.agentDir, "settings.json"), JSON.stringify({ defaultProvider: provider, defaultModel: "A" }));
  const id = "empty-model-855", timestamp = new Date().toISOString(), file = join(f.agentDir, "sessions", id + ".jsonl");
  // Use an isolated resource profile so this startup test cannot load user extensions.
  const rows = [
    { type: "session", version: 3, id, cwd: f.cwd, timestamp },
    { type: "custom", id: "a0000001", parentId: null, timestamp, customType: "piora-remote-policy", data: { policy: "notes" } },
  ];
  await writeFile(file, rows.map(JSON.stringify).join("\n") + "\n");
  const open = async () => (await startRpcSession(id, file, f.cwd)).session;
  const first = await open();
  try {
    await first.send({ type: "set_model", provider, modelId: "B" });
    assert.equal(first.inner.model.id, "B");
  } finally { first.destroy(); await first.shutdownForFileMutation(); }
  const second = await open();
  try { assert.equal(second.inner.model.id, "B"); }
  finally { second.destroy(); await second.shutdownForFileMutation(); }
});
