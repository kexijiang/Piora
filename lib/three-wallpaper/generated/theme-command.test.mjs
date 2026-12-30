import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { SessionManager, SettingsManager, createAgentSessionServices, createAgentSessionFromServices } from "@earendil-works/pi-coding-agent";

const root = resolve(import.meta.dirname, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": root } });
const { applyExtensionLoadPlan, installExtensionLoadPlanReload, resolveExtensionLoadPlan } = await jiti.import("../../extension-config.ts");
const { AgentSessionWrapper } = await jiti.import("../../rpc-manager.ts");
const { SessionMessageRouter } = await jiti.import("../../session-message-router.ts");
const { SessionControlStore } = await jiti.import("../../session-control-store.ts");
const { SessionCommandEventHub } = await jiti.import("../../session-command-events.ts");
const { resetSessionInboxesForTests } = await jiti.import("../../session-inbox.ts");
const { executeChatCommandOperation } = await jiti.import("../../chat-command-runtime.ts");
const { parseChatInput, createChatCommandCatalog, createChatCommandOperation } = await jiti.import("../../chat-command-input.ts");
const { parseGeneratedTheme, generateThreeTheme } = await jiti.import("./generate.ts");
const { getThemeReceiver } = await jiti.import("../../prompt-run-registry.ts");
const { SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE: sample } = await jiti.import("../custom-script/sample-template.ts");
const source = "// @title 流星之夜\n// @mode light\n// @accent #2345ab\n" + sample.trim();
const response = "Here is the result.\n```js\n" + source + "\n```";
const info = { source: "piora", scope: "temporary", origin: "top-level", path: join(root, "extensions/piora-theme.ts") };
const descriptor = { name: "Theme", source: "extension", sourceInfo: info };

test("the theme alias preserves explicit names, literal text and required scene arguments", () => {
  const catalog = createChatCommandCatalog([descriptor]);
  assert.equal(parseChatInput("/Theme  ", catalog).code, "COMMAND_ARGUMENT_REQUIRED");
  assert.equal(parseChatInput("/theme a", catalog, { inputMode: "text" }).kind, "message");
  assert.equal(parseChatInput("/theme a", catalog, { hasAttachments: true }).kind, "command");
  assert.equal(parseChatInput("/Theme a", catalog, { hasAttachments: true, afterPrompt: "再解释" }).afterPrompt, "再解释");
  assert.equal(parseChatInput("/theme a", catalog, { hasAttachments: true, hasNonImageAttachments: true }).code, "COMMAND_ATTACHMENTS_UNSUPPORTED");
  assert.equal(parseChatInput("/theme a", catalog, { commandKey: "stale" }).code, "UNKNOWN_COMMAND");
  assert.equal(parseChatInput("/Theme a", createChatCommandCatalog([])).code, "UNKNOWN_COMMAND");
  const collision = createChatCommandCatalog([descriptor, { name: "theme", source: "prompt" }]);
  assert.equal(parseChatInput("/theme a", collision).command.source, "prompt");
  const foreign = createChatCommandCatalog([{ ...descriptor, sourceInfo: { ...info, source: "project" } }]);
  assert.equal(parseChatInput("/Theme a", foreign, { hasAttachments: true }).code, "COMMAND_ATTACHMENTS_UNSUPPORTED");
  assert.equal(parseChatInput("/Theme", foreign).command.argumentMode, "opaque");
  assert.equal(parseChatInput("/theme a", foreign).code, "UNKNOWN_COMMAND");
});

test("theme output is parsed without executing it, with malformed, external and oversized code rejected", async () => {
  const theme = await parseGeneratedTheme(response, "example", true);
  assert.deepEqual(theme, { title: "流星之夜", source, mode: "light", accent: "#2345ab" });
  assert.equal((await parseGeneratedTheme(sample, "Sample", false)).title, "Sample");
  for (const bad of ["", "I am done", "import a from 'x';\n" + sample, sample.slice(0, -130),
    sample.replace("const renderer", "fetch('https://unused.invalid'); const renderer"),
    sample.replace("const renderer", "import('./plugin'); const renderer"),
    sample.replace("const renderer", "const renderer ???"), sample.replace("update(frame)", "loop(frame)"),
    sample + " ".repeat(10) + "//" + "a".repeat(65536)]) {
    await assert.rejects(parseGeneratedTheme(bad, "bad", true), /Three.js/);
  }
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(generateThreeTheme("x", { model: {} }, stopped.signal, true), { name: "AbortError" });
  await assert.rejects(generateThreeTheme("x", {}, new AbortController().signal, true), /选择模型/);
  await assert.rejects(generateThreeTheme("x".repeat(4001), {}, new AbortController().signal, true), /4000/);
  const unresponsive = new AbortController();
  const work = generateThreeTheme("snow", {
    model: {}, modelRegistry: { streamSimple: () => ({ result: () => new Promise(() => {}) }) },
  }, unresponsive.signal, true);
  unresponsive.abort();
  await assert.rejects(work, { name: "AbortError" });
});

test("theme generation leaves room for code on native DeepSeek without changing other requests", async () => {
  const ds = { api: "openai-completions", id: "deepseek-flash", baseUrl: "https://api.deepseek.com/v1", reasoning: false };
  const make = async (model, payload) => {
    let sent;
    const modelRegistry = { streamSimple(selected, _context, options) {
      assert.equal(selected, model);
      return { async result() {
        sent = (await options.onPayload?.(payload, selected)) ?? payload;
        return { stopReason: "stop", content: [{ type: "text", text: sample }] };
      } };
    } };
    await generateThreeTheme("snow", { model, modelRegistry }, new AbortController().signal, true);
    return sent;
  };
  const body = Object.freeze({ model: ds.id, messages: [], max_tokens: 12288 });
  assert.deepEqual(await make(ds, body), { ...body, thinking: { type: "disabled" } });
  const explicit = { ...body, thinking: { type: "enabled" } };
  assert.equal(await make(ds, explicit), explicit);
  const effort = { ...body, reasoning_effort: "low" };
  assert.equal(await make(ds, effort), effort);
  for (const other of [{ ...ds, baseUrl: "https://api.deepseek.com.example.org" },
    { ...ds, api: "openai-responses" }, { ...ds, thinkingLevelMap: { off: null } }]) {
    assert.equal(await make(other, body), body);
  }
});

test("the installed /Theme extension uses only the chosen model and brief, returns a command card, and cancels cleanly", { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "piora-theme-command-"));
  const cwd = join(dir, "workspace"), agentDir = join(dir, "agent");
  let wrapper, router;
  const previousSessions = globalThis.__piSessions;
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    await mkdir(cwd);
    await mkdir(agentDir);
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const planFor = disabled => resolveExtensionLoadPlan({ cwd, agentDir, settingsManager, profile: "normal", preferences: { version: 1, disabled } });
    assert.equal((await planFor(["piora:theme"])).enabledPaths.includes(info.path), false);
    const plan = await planFor([]);
    assert.ok(plan.enabledPaths.includes(info.path));
    plan.enabledPaths = plan.enabledPaths.filter(path => path === info.path);
    const calls = [];
    const cut = source.indexOf("renderer") + 4;
    const started = Promise.withResolvers();
    let cancelled = false;
    const services = await createAgentSessionServices({ cwd, agentDir, settingsManager, resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      additionalExtensionPaths: plan.enabledPaths,
      extensionsOverride: result => applyExtensionLoadPlan(result, plan),
      extensionFactories: [pi => pi.registerProvider("theme-fixture", {
        api: "theme-fixture", apiKey: "fixture", baseUrl: "https://unused.invalid",
        models: [{ id: "artist", name: "Artist", input: ["text"], contextWindow: 64000, maxTokens: 8192,
          reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple(model, context, options) {
          calls.push({ model: model.id, context: structuredClone(context), tokens: options.maxTokens });
          const stream = createAssistantMessageEventStream();
          const message = { role: "assistant", api: "theme-fixture", provider: model.provider, model: model.id, timestamp: Date.now(),
            content: [{ type: "text", text: calls.length === 2 ? "bad source" : response }], stopReason: "stop",
            usage: { input: 5, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 45, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          if (calls.length === 3) {
            stream.push({ type: "done", reason: "length", message: { ...message, stopReason: "length",
              content: [{ type: "text", text: source.slice(0, cut) }] } });
          } else if (calls.length === 4) {
            stream.push({ type: "error", reason: "error", error: { ...message, stopReason: "error",
              errorMessage: "Request timed out", content: [] } });
          } else if (calls.length === 5) {
            stream.push({ type: "done", reason: "stop", message: { ...message,
              content: [{ type: "text", text: source.slice(cut) }] } });
          } else if (calls.length === 6) {
            started.resolve();
            options.signal.addEventListener("abort", () => {
              cancelled = true;
              stream.push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted" } });
            }, { once: true });
          } else queueMicrotask(() => {
            stream.push({ type: "start", partial: message });
            stream.push({ type: "done", reason: "stop", message });
          });
          return stream;
        },
      })],
    } });
    installExtensionLoadPlanReload(services.resourceLoader, plan, async () => {
      const disabledPlan = await planFor(["piora:theme"]);
      disabledPlan.enabledPaths = disabledPlan.enabledPaths.filter(path => path === info.path);
      return disabledPlan;
    });
    const { session } = await createAgentSessionFromServices({ services,
      sessionManager: SessionManager.create(cwd, join(agentDir, "sessions")),
      model: services.modelRuntime.getModel("theme-fixture", "artist"), tools: [] });
    wrapper = new AgentSessionWrapper(session);
    wrapper.start();
    wrapper.beginExtensionBinding();
    await wrapper.waitUntilReady();
    const { catalog } = await wrapper.send({ type: "get_commands" });
    const raw = "/theme 银白雪山\n极光穿过云层";
    const parsed = parseChatInput(raw, catalog);
    assert.equal(parsed.kind, "command", JSON.stringify(catalog.commands.filter(c => c.name === "Theme")));
    assert.equal(parsed.command.busyBehavior, "wait");
    assert.equal(parsed.invocation, "/Theme 银白雪山\n极光穿过云层");
    const phases = [];
    const run = () => executeChatCommandOperation({
      commandId: "create-theme-" + calls.length, targetSessionId: session.sessionId, uiLocale: "zh-CN",
      operation: createChatCommandOperation(raw, catalog, parsed),
    }, { session: wrapper, assertActive() {}, phase: value => phases.push(value),
      prompt() { assert.fail("unexpected chat turn"); }, copy() { assert.fail("unexpected clipboard action"); } });
    // Send via the real queue and read the persisted result back from a new
    // store. Duplicate delivery must not spend a second model request.
    const sessionId = session.sessionId;
    globalThis.__piSessions = new Map([[sessionId, wrapper]]);
    const journal = join(agentDir, "command-journal");
    const store = new SessionControlStore({ root: journal });
    router = new SessionMessageRouter({
      store, events: new SessionCommandEventHub(store),
      resolver: async () => ({ session: wrapper, realSessionId: sessionId }),
      commandExecutor: (record, context) => executeChatCommandOperation(record, { ...context,
        phase(value) { phases.push(value); context.phase(value); },
      }),
    });
    const submission = {
      source: "ui", targetSessionId: sessionId, content: raw, uiLocale: "zh-CN",
      delivery: "next_turn", idempotencyKey: "theme-request",
      operation: createChatCommandOperation(raw, catalog, parsed),
    };
    const receipt = await router.dispatchSessionMessage(submission);
    const duplicate = await router.dispatchSessionMessage(submission);
    assert.equal(duplicate.commandId, receipt.commandId);
    const deadline = Date.now() + 15_000;
    let current = await router.getCommand(receipt.commandId);
    while (!["completed", "failed", "cancelled"].includes(current.status)) {
      assert.ok(Date.now() < deadline, "theme did not settle");
      await new Promise(resolve => setTimeout(resolve, 20));
      current = await router.getCommand(receipt.commandId);
    }
    await Promise.allSettled([...router.operationExecutions.values()]);
    assert.equal(current.status, "completed", current.errorMessage);
    const archived = await new SessionControlStore({ root: journal }).queryByCommandId(sessionId, receipt.commandId);
    assert.equal(archived.status, "completed");
    assert.equal(archived.operation.steps[0].status, "completed");
    assert.deepEqual(archived.operation.result, current.operation.result);
    const first = archived.operation.result;
    assert.equal(first.theme.source, source);
    assert.equal(first.theme.title, "流星之夜");
    assert.deepEqual(first.theme.review, { status: "noVision", reviewed: 0, attempts: 0, selected: 0, viaAgent: false });
    assert.ok((await readFile(session.sessionFile, "utf8")).includes(session.sessionId));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, "artist");
    assert.equal(calls[0].tokens, 8192);
    // Pi normalizes systemPrompt to a leading system message at the provider boundary.
    assert.deepEqual(calls[0].context.messages.map(entry => entry.role), ["system", "user"]);
    assert.match(calls[0].context.messages[0].content, /createEffect/);
    assert.match(calls[0].context.messages[0].content, /onGreet\(\).*background click/);
    assert.match(calls[0].context.messages[0].content, /frame\.ripple.*ambient signal/);
    assert.equal(calls[0].context.messages[1].content, "银白雪山\n极光穿过云层");
    assert.equal(calls[0].context.tools?.length ?? 0, 0);
    assert.ok(phases.includes("model"));
    assert.equal(getThemeReceiver(session.sessionId), undefined);
    await assert.rejects(run(), /Three.js/);
    await assert.rejects(run(), /超时.*10 分钟.*--timeout/);
    assert.equal(calls.length, 4);
    assert.ok(phases.includes("theme_continue"));
    const resumed = await run();
    assert.equal(calls.length, 5);
    assert.equal(JSON.parse(calls[4].context.messages.at(-1).content).prefix, source.slice(0, cut));
    assert.equal(resumed.theme.source, source);
    assert.equal(resumed.theme.recovery, "continued");
    const pending = run();
    const stopped = assert.rejects(pending, /cancelled|aborted/i);
    await Promise.race([started.promise, pending]);
    await wrapper.send({ type: "abort" });
    await stopped;
    assert.equal(cancelled, true);
    assert.equal(getThemeReceiver(session.sessionId), undefined);
    assert.equal(wrapper.getActivePromptRunId(), undefined);
    const ref = { mimeType: "image/png", data: "YWJj" };
    const render = () => executeChatCommandOperation({
      commandId: "with-image-" + calls.length, targetSessionId: session.sessionId, uiLocale: "zh-CN", images: [ref],
      operation: { ...createChatCommandOperation(raw, catalog, parsed), arguments: "--rounds 0 样图" },
    }, { session: wrapper, assertActive() {}, phase() {}, prompt() { assert.fail("unexpected chat turn"); }, copy() {} });
    await assert.rejects(render(), /不支持图片输入/);
    assert.equal(calls.length, 6);
    const { writeConfiguredImageInput } = await jiti.import("../../model-capabilities.ts");
    writeConfiguredImageInput("theme-fixture", "artist", true, agentDir);
    const illustrated = await render();
    assert.equal(illustrated.theme.referenceCount, 1);
    assert.deepEqual(calls.at(-1).context.messages.at(-1).content, [
      { type: "text", text: "样图" }, { type: "image", ...ref },
    ]);
    assert.equal(getThemeReceiver(session.sessionId), undefined);
    assert.equal(session.sessionManager.getBranch().filter(e => e.type === "message").length, 0);
    await executeChatCommandOperation({
      commandId: "disable-theme", targetSessionId: session.sessionId,
      operation: { command: { name: "reload", source: "builtin" }, arguments: "" },
    }, { session: wrapper, assertActive() {}, phase() {}, prompt() { assert.fail("unexpected chat turn"); }, copy() {} });
    const afterReload = await wrapper.send({ type: "get_commands" });
    assert.ok(!afterReload.catalog.commands.some(command => command.name === "Theme"));
    await assert.rejects(run(), /Piora Theme 扩展不可用/);
    assert.equal(calls.length, 7, "a stale queued command must never start a model turn");
    assert.equal(session.sessionManager.getBranch().filter(e => e.type === "message").length, 0);
  } finally {
    if (router) await Promise.allSettled([...router.operationExecutions.values()]);
    await wrapper?.shutdownForFileMutation();
    globalThis.__piSessions = previousSessions;
    resetSessionInboxesForTests();
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(dir, { recursive: true, force: true });
  }
});
