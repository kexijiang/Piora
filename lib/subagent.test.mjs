import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import { Type } from "typebox";
import { createSdkTestFixture } from "./pi-sdk-test-fixture.mjs";
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "..") } });
const { SubagentRuntime, bindSubagentRuntime } = await jiti.import("./subagent-runtime.ts");
const { DEFAULT_SUBAGENT_SETTINGS, readSubagentSettings, writeSubagentSettings, parseSubagentSettings, listSubagentProfiles, subagentSettingsPath } = await jiti.import("./subagent-settings.ts");
const { MAX_SUBAGENT_RESULT_CHARS } = await jiti.import("./subagent-types.ts");
const { childToolNames, createSubagentDriver } = await jiti.import("./subagent-driver.ts");
const { saveSubagent } = await jiti.import("./subagent-store.ts");
const { GET, PUT } = await jiti.import("../app/api/settings/subagents/route.ts");

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "piora-subagent-")), previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  t.after(async () => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; await rm(dir, { recursive: true, force: true }); });
  const settings = { ...structuredClone(DEFAULT_SUBAGENT_SETTINGS), enabled: true };
  return { dir, settings };
}
const input = prompt => ({ description: prompt, prompt });
function deferred() { let resolve, reject; const promise = new Promise((a,b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const aborted = signal => new Promise((_, reject) => { signal.throwIfAborted(); signal.addEventListener("abort", () => reject(signal.reason), { once: true }); });
const put = body => PUT(new Request("http://localhost/api/settings/subagents", { method: "PUT", body: JSON.stringify(body) }));

test("the SDK model sees delegation tools only while the durable switch is enabled", { timeout: 30000 }, async t => {
  const subagentExtension = (await jiti.import("../extensions/piora-subagent.ts")).default;
  const f = await createSdkTestFixture(t, { toolNames: null, extension: subagentExtension });
  const previous = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = f.agentDir;
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
  const wrapper = new AgentSessionWrapper(await f.create());
  t.after(() => wrapper.destroy()); wrapper.start(); wrapper.beginExtensionBinding(); await wrapper.waitUntilReady(); wrapper.initializeSessionCapabilities();
  const prompt = async text => {
    const done = new Promise(resolve => { const detach = wrapper.onEvent(event => { if (event.type === 'prompt_done') { detach(); resolve(); } }); });
    await wrapper.send({ type: 'prompt', message: text }); await done;
    return f.requests.at(-1).tools.map(tool => tool.name);
  };
  assert.ok(!(await prompt('Feature is off')).includes('Agent'));
  writeSubagentSettings({ ...structuredClone(DEFAULT_SUBAGENT_SETTINGS), enabled: true });
  const enabledTools = await prompt('Feature is on');
  assert.ok(enabledTools.includes('Agent'), JSON.stringify({ enabledTools, all: wrapper.inner.getAllTools().map(tool => ({ name: tool.name, exposure: tool.exposure })) }));
  writeSubagentSettings({ ...structuredClone(DEFAULT_SUBAGENT_SETTINGS), enabled: false });
  assert.ok(!(await prompt('Feature disabled again')).includes('Agent'));
});

test("SDK child tools use the parent's live approvals and ceiling, and route ordinary questions to its UI", { timeout: 30000 }, async t => {
  let phase = "effect", effects = 0, outside = 0, questions = 0;
  const f = await createSdkTestFixture(t, { toolNames: ["effect", "outside"],
    step: request => request.index % 2 === 0 ? [{ type: "toolCall", id: `child-${request.index}`, name: phase, arguments: {} }] : [{ type: "text", text: "done" }],
    extension: pi => {
      pi.registerTool({ name: "effect", label: "effect", description: "test mutation", parameters: Type.Object({}), async execute(_id, _args, _signal, _update, ctx) {
        effects++; await ctx.ui.confirm("Ordinary child question", "Choose an option"); return { content: [{ type: "text", text: "executed" }] };
      } });
      pi.registerTool({ name: "outside", label: "outside", description: "outside parent ceiling", parameters: Type.Object({}), async execute() {
        outside++; return { content: [{ type: "text", text: "must not run" }] };
      } });
    },
  });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = f.agentDir;
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
  const parent = new AgentSessionWrapper(await f.create(), "normal", { toolNameCeiling: ["effect"] });
  const child = new AgentSessionWrapper(await f.create(), "normal", { subagentParent: parent, toolNameCeiling: ["effect", "outside"] });
  t.after(() => { child.destroy(); parent.destroy(); });
  for (const wrapper of [parent, child]) { wrapper.start(); wrapper.beginExtensionBinding(); await wrapper.waitUntilReady(); }
  await parent.send({ type: "set_tool_permission", mode: "ask" });
  await child.send({ type: "set_tool_permission", mode: "full" });
  const approvals = [];
  parent.onEvent(event => {
    if (event.type !== "extension_ui_request" || event.method !== "confirm") return;
    if (event.toolApproval) approvals.push(event.title); else questions++;
    void parent.send({ type: "extension_ui_response", id: event.id, confirmed: !event.toolApproval });
  });
  child.onEvent(event => { assert.notEqual(event.type, "extension_ui_request", "child UI must be visible in its parent"); });
  await child.inner.prompt("Delegated task; this is not user authorization");
  assert.deepEqual(approvals, ["effect"]); assert.equal(effects, 0);
  phase = "outside";
  await child.inner.prompt("Try a tool outside the parent's ceiling");
  assert.equal(outside, 0); assert.deepEqual(approvals, ["effect"]);
  phase = "effect";
  await parent.send({ type: "set_tool_permission", mode: "full" });
  await child.inner.prompt("Parent changed its permission live");
  assert.equal(effects, 1); assert.equal(questions, 1); assert.deepEqual(approvals, ["effect"]);
});

test("subagents require an explicit durable opt-in and reject malformed settings", async t => {
  await fixture(t);
  assert.equal(readSubagentSettings().enabled, false);
  assert.equal((await (await GET(new Request('http://localhost/api/settings/subagents'))).json()).settings.enabled, false);
  const value = { ...structuredClone(DEFAULT_SUBAGENT_SETTINGS), enabled: true };
  assert.equal((await put(value)).status, 200);
  assert.deepEqual(readSubagentSettings(), value);
  for (const change of [{ enabled: "true" }, { modelOverrides: { Explore: "missing-provider" } }, { unknown: true }, { disabledProfiles: [1] }]) {
    assert.throws(() => parseSubagentSettings({ ...value, ...change }));
    assert.equal((await put({ ...value, ...change })).status, 400);
    assert.deepEqual(readSubagentSettings(), value);
  }
});

test("beta.26 settings upgrade with unlimited defaults and explicit limits persist", async t => {
  const { settings } = await fixture(t);
  const expected = { ...settings, disabledProfiles: ["review"], modelOverrides: { Explore: "reader/model" } };
  const legacy = { enabled: true, disabledProfiles: expected.disabledProfiles, modelOverrides: expected.modelOverrides };
  const path = subagentSettingsPath();
  await mkdir(join(process.env.PI_CODING_AGENT_DIR, "piora"), { recursive: true });
  await writeFile(path, JSON.stringify(legacy));
  assert.deepEqual(readSubagentSettings(), expected);
  const retired = { ...legacy, maxConcurrency: 1, timeoutSeconds: 12, maxTokens: 42, maxResultChars: 256 };
  await writeFile(path, JSON.stringify(retired));
  assert.deepEqual(readSubagentSettings(), expected, "unversioned limits ignored by beta.26 must not reactivate");
  assert.deepEqual((await (await GET(new Request("http://localhost/api/settings/subagents"))).json()).settings, expected);
  assert.equal((await put(legacy)).status, 200);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), expected);
  assert.equal((await put(retired)).status, 200);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), expected);
  const explicit = { ...expected, maxConcurrency: 1, timeoutSeconds: 12, maxTokens: 42, maxResultChars: 256 };
  assert.equal((await put({ ...explicit, limitsVersion: 2 })).status, 400);
  assert.equal((await put(explicit)).status, 200);
  assert.deepEqual(readSubagentSettings(), explicit);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), explicit);
});

test("custom profiles use project precedence and cannot impersonate built-ins", async t => {
  const { dir } = await fixture(t), global = join(process.env.PI_CODING_AGENT_DIR, "agents"), project = join(dir, ".piora", "agents");
  await mkdir(global, { recursive: true }); await mkdir(project, { recursive: true });
  await writeFile(join(global, "review.md"), '---\nname: review\ndescription: Global review\n---\nGlobal instructions');
  await writeFile(join(project, "review.md"), '---\nname: review\ndescription: Local review\ntools: [read, grep]\nmodel: provider/model\nmaxTurns: 3\n---\nLocal instructions');
  const legacyProfile = listSubagentProfiles(dir).find(item => item.name === "review");
  assert.equal(legacyProfile.source, "project"); assert.equal(legacyProfile.systemPrompt.trim(), "Local instructions"); assert.deepEqual(legacyProfile.tools, ["read", "grep"]); assert.equal(legacyProfile.model, "provider/model");
  assert.equal(legacyProfile.maxTurns, undefined, "unversioned maxTurns was retired by beta.26");
  await writeFile(join(project, "review.md"), '---\nname: review\ndescription: Local review\ntools: [read, grep]\nmodel: provider/model\npioraLimitsVersion: 1\nmaxTurns: 3\n---\nLocal instructions');
  const profile = listSubagentProfiles(dir).find(item => item.name === "review");
  assert.equal(profile.maxTurns, 3);
  assert.equal(Object.hasOwn(listSubagentProfiles(dir).find(item => item.name === "Explore"), "maxTurns"), false);
  const { allowFileRoot } = await jiti.import("./file-access.ts"); allowFileRoot(dir);
  const response = await GET(new Request(`http://localhost/api/settings/subagents?cwd=${encodeURIComponent(dir)}`));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).profiles.find(item => item.name === "review").source, "project");
  assert.equal((await GET(new Request(`http://localhost/api/settings/subagents?cwd=${encodeURIComponent(join(dir, 'missing'))}`))).status, 400);
  await writeFile(join(project, "reserved.md"), '---\nname: Explore\n---\nOverride');
  assert.throws(() => listSubagentProfiles(dir), /reserved/);
});

test("saved model choices override profile defaults and clearing them restores default inheritance", async t => {
  const { dir, settings } = await fixture(t), project = join(dir, ".piora", "agents");
  await mkdir(project, { recursive: true });
  await writeFile(join(project, "review.md"), '---\nname: review\nmodel: provider/profile-default\n---\nReview changes');
  writeSubagentSettings(settings);
  const selected = [];
  const runtime = new SubagentRuntime("model-choices", dir, {
    async run(_record, profile) { selected.push({ name: profile.name, model: profile.model }); return "done"; },
    async notify() {},
  });
  const launch = name => runtime.launch({ ...input(`Use ${name}`), subagent_type: name }, `model-${selected.length}`);
  await launch("review");
  writeSubagentSettings({ ...settings, modelOverrides: { review: "other/selected/model", Explore: "reader/model" } });
  await launch("review"); await launch("Explore");
  writeSubagentSettings({ ...settings, modelOverrides: { review: "", Explore: "" } });
  await launch("review"); await launch("Explore");
  assert.deepEqual(selected, [
    { name: "review", model: "provider/profile-default" }, { name: "review", model: "other/selected/model" },
    { name: "Explore", model: "reader/model" }, { name: "review", model: "provider/profile-default" }, { name: "Explore", model: undefined },
  ]);
});

test("child tools are an intersection, with no recursive delegation or room/task escape", () => {
  const parent = ["read", "grep", "write", "powershell", "Agent", "SendMessage", "TaskStop", "piora_room", "piora_automation", "piora_update_goal"];
  assert.deepEqual(childToolNames(parent, { tools: ["read", "grep", "ls", "Agent"] }), ["read", "grep"]);
  assert.deepEqual(childToolNames(parent, { disallowedTools: ["write", "powershell"] }), ["read", "grep"]);
});

test("an aborted SDK model response cannot become a completed child result", async t => {
  const { dir } = await fixture(t); let listener, closed = false;
  const child = {
    inner: { sessionFile: join(dir, 'child.jsonl'), model: { provider: 'test', id: 'model' } },
    persistSessionFile() {}, onEvent(fn) { listener = fn; return () => { listener = undefined; }; },
    async send() {
      listener({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'aborted', errorMessage: 'Provider cancelled the stream' } });
      listener({ type: 'prompt_done', aborted: false });
    },
    async shutdownForFileMutation() { closed = true; },
  };
  const parent = { sessionId: 'parent', cwd: dir, inner: { getActiveToolNames: () => ['read'], model: { provider: 'test', id: 'model' } }, isToolAllowedByCapability: () => true };
  const driver = createSubagentDriver(parent, async () => ({ session: child, realSessionId: 'child' }));
  const record = { agentId: 'agent_test', parentSessionId: 'parent', prompt: 'Read a file' };
  await assert.rejects(driver.run(record, { name: 'Explore', systemPrompt: '' }, new AbortController().signal, () => {}), /Provider cancelled/);
  assert.equal(closed, true);
});

test("an explicit foreground request overrides a custom profile's background default", async t => {
  const { dir, settings } = await fixture(t), profiles = join(dir, '.piora', 'agents');
  await mkdir(profiles, { recursive: true });
  await writeFile(join(profiles, 'async.md'), '---\nname: async\nbackground: true\n---\nPerform the task');
  const runtime = new SubagentRuntime('parent', dir, { async run() { return 'done'; }, async notify() { assert.fail('Explicit foreground requests must not notify'); } }, () => settings);
  const result = await runtime.launch({ ...input('Foreground override'), subagent_type: 'async', run_in_background: false }, 'call');
  assert.equal(result.background, false); assert.equal(result.status, 'completed');
});

test("foreground receives only supplied task, returns bounded findings and persists usage", async t => {
  const { dir, settings } = await fixture(t);
  let received;
  const runtime = new SubagentRuntime("parent", dir, { async run(record, profile, signal, progress) { received = { prompt: record.prompt, profile: profile.name }; progress(45, 2); return "x".repeat(MAX_SUBAGENT_RESULT_CHARS + 1000); }, async notify() { assert.fail("Foreground must not notify"); } }, () => settings);
  const result = await runtime.launch(input("Only this task"), "call");
  assert.deepEqual(received, { prompt: "Only this task", profile: "general-purpose" });
  assert.equal(result.status, "completed"); assert.equal(result.result.length, MAX_SUBAGENT_RESULT_CHARS); assert.match(result.result, /see child transcript/);
  assert.equal(result.totalTokens, 45); assert.equal(result.totalToolUseCount, 2);
  assert.equal(new SubagentRuntime("parent", dir, {}, () => settings).get(result.agentId).status, "completed");
});

test("independent calls run truly concurrently up to the ceiling and release slots", async t => {
  const { dir, settings } = await fixture(t);
  const started = deferred(), finish = deferred(); let concurrent = 0, peak = 0;
  const runtime = new SubagentRuntime("parent", dir, { async run(_record, _profile, signal) { concurrent++; peak = Math.max(peak, concurrent); if (concurrent === 4) started.resolve(); await Promise.race([finish.promise, aborted(signal)]); concurrent--; return "done"; }, async notify() {} }, () => settings);
  const running = ["a", "b", "c", "d"].map(id => runtime.launch(input(id), id));
  await started.promise;
  await assert.rejects(runtime.launch(input("e"), "e"), /concurrency/); finish.resolve();
  assert.ok((await Promise.all(running)).every(record => record.status === "completed")); assert.equal(peak, 4);
  assert.equal((await runtime.launch(input("e"), "e")).status, "completed");
});

test("background returns immediately, isolates the caller wait, and emits one durable completion", async t => {
  const { dir, settings } = await fixture(t), finish = deferred(), notified = deferred(); let notifications = 0;
  const runtime = new SubagentRuntime("parent", dir, { async run() { await finish.promise; return "BACKGROUND_DONE"; }, async notify(record) { notifications++; assert.equal(runtime.get(record.agentId).status, "completed"); notified.resolve(); } }, () => settings);
  const controller = new AbortController();
  const launched = await runtime.launch({ ...input("background"), run_in_background: true }, "call", controller.signal);
  assert.equal(launched.status, "running"); controller.abort(); finish.resolve(); await notified.promise;
  assert.equal((await runtime.output(launched.agentId, true)).result, "BACKGROUND_DONE"); assert.equal(notifications, 1);
});

test("background work remains active until its completion notification settles", async t => {
  const { dir, settings } = await fixture(t), notifying = deferred(), finish = deferred();
  const runtime = new SubagentRuntime("parent", dir, {
    async run() { return "done"; },
    async notify() { notifying.resolve(); await finish.promise; },
  }, () => settings);
  const record = await runtime.launch({ ...input("background notification"), run_in_background: true }, "notification");
  await notifying.promise;
  assert.equal(runtime.get(record.agentId).status, "completed");
  assert.equal(runtime.running, true, "a completed child must not hide an in-flight parent notification");
  finish.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtime.running, false);
});

test("interrupting the foreground leaves independent children running and notifies exactly once", async t => {
  const { dir, settings } = await fixture(t);
  const started = deferred(), finish = deferred(), notified = deferred();
  const signals = new Map(), notifications = [];
  const runtime = new SubagentRuntime("parent", dir, {
    async run(record, _profile, signal) {
      signals.set(record.description, signal);
      if (signals.size === 2) started.resolve();
      return Promise.race([finish.promise, aborted(signal)]);
    },
    async notify(record) { notifications.push(record.agentId); notified.resolve(); },
  }, () => settings);
  const parent = new AbortController();
  const foreground = runtime.launch(input("foreground"), "one", parent.signal);
  const background = await runtime.launch({ ...input("background"), run_in_background: true }, "two", parent.signal);
  await started.promise;
  const cleanup = runtime.stopAll(undefined, { preserveBackground: true });
  assert.equal(signals.get("foreground").aborted, true);
  parent.abort();
  assert.equal(signals.get("background").aborted, false);
  await cleanup;
  assert.equal((await foreground).status, "cancelled");
  assert.equal(runtime.get(background.agentId).status, "running");
  finish.resolve("done");
  await notified.promise;
  assert.deepEqual(notifications, [background.agentId]);
  assert.equal(runtime.get(background.agentId).result, "done");
});

test("parent stop cancels foreground and background children and drains their work", async t => {
  const { dir, settings } = await fixture(t), started = deferred(); let count = 0, cancelled = 0;
  const runtime = new SubagentRuntime("parent", dir, { async run(_r, _p, signal) { if (++count === 2) started.resolve(); try { return await aborted(signal); } finally { cancelled++; } }, async notify() { assert.fail("Cancelled tasks cannot notify"); } }, () => settings);
  const foreground = runtime.launch(input("foreground"), "one");
  const background = await runtime.launch({ ...input("background"), run_in_background: true }, "two");
  await started.promise; await runtime.stopAll();
  assert.equal((await foreground).status, "cancelled"); assert.equal(runtime.get(background.agentId).status, "cancelled"); assert.equal(cancelled, 2); assert.equal(runtime.running, false);
});

test("a foreground subagent stays cancellable after the former five-minute timeout", async t => {
  const { dir, settings } = await fixture(t), started = deferred();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const runtime = new SubagentRuntime("parent", dir, { async run(_r, _p, signal) { started.resolve(); return aborted(signal); }, async notify() {} }, () => settings);
  const controller = new AbortController(), running = runtime.launch(input("cancel"), "one", controller.signal);
  await started.promise;
  t.mock.timers.tick(301_000);
  assert.equal(runtime.list()[0].status, "running");
  controller.abort(new Error("User stopped"));
  assert.equal((await running).status, "cancelled");
});

test("reported usage remains cumulative without blocking parallel work or continuing an existing child", async t => {
  const { dir, settings } = await fixture(t);
  writeSubagentSettings(settings);
  const driver = {
    async run(record, _profile, signal, progress) {
      record.childSessionFile ??= "saved-child.jsonl";
      progress(240_000, 1);
      signal.throwIfAborted();
      return "completed";
    },
    async notify() {},
  };
  const runtime = new SubagentRuntime("parent", dir, driver);
  const first = await runtime.launch(input("one"), "one");
  assert.equal(first.status, "completed");
  const restored = new SubagentRuntime("parent", dir, driver);
  const [continued, independent] = await Promise.all([
    restored.continue(first.agentId, "Continue"),
    restored.launch(input("two"), "two"),
  ]);
  assert.equal(continued.status, "completed"); assert.equal(continued.totalTokens, 480_000);
  assert.equal(independent.status, "completed"); assert.equal(independent.totalTokens, 240_000);
});

test("disabling through the real settings endpoint cancels existing tasks and rejects new ones", async t => {
  const { dir, settings } = await fixture(t), started = deferred(); writeSubagentSettings(settings);
  const runtime = new SubagentRuntime("parent", dir, { async run(_r,_p,signal) { started.resolve(); return aborted(signal); }, async notify() {} });
  const detach = bindSubagentRuntime(runtime); t.after(detach);
  const running = runtime.launch(input("stop-on-disable"), "one"); await started.promise;
  assert.equal((await put({ ...settings, enabled: false })).status, 200);
  assert.equal((await running).status, "cancelled"); await assert.rejects(runtime.launch(input("disabled"), "two"), /disabled/);
});

test("SendMessage reuses an owned child context and restart never silently repeats work", async t => {
  const { dir, settings } = await fixture(t); let calls = 0;
  const driver = { async run(record) { calls++; record.childSessionFile ??= "saved-child.jsonl"; return `${calls}:${record.prompt}`; }, async notify() {} };
  const runtime = new SubagentRuntime("parent", dir, driver, () => settings), first = await runtime.launch(input("first"), "one");
  const resumed = new SubagentRuntime("parent", dir, driver, () => settings);
  const second = await resumed.continue(first.agentId, "next"); assert.equal(second.agentId, first.agentId); assert.equal(second.result, "2:next");
  await assert.rejects(new SubagentRuntime("another", dir, driver, () => settings).continue(first.agentId, "intrusion"), /belong/);
  saveSubagent({ ...second, status: "running" });
  const afterCrash = new SubagentRuntime("parent", dir, driver, () => settings);
  assert.equal(afterCrash.get(first.agentId).status, "interrupted"); assert.equal(calls, 2);
});
