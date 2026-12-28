import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import registerShellGuard from "../../extensions/piora-shell-guard.ts";
import { commandTitle } from "../command-execution.ts";
import { normalizeToolCalls } from "../normalize.ts";
import { createSdkTestFixture } from "../pi-sdk-test-fixture.mjs";
import { beginPromptRun, finishPromptRun } from "../prompt-run-registry.ts";
import { installShellCallDescriptions } from "./shell-call-description.ts";

test("reopening a chat with unlabelled shell calls requests titles for new calls without rewriting history", async t => {
  const commands = [
    { name: "bash", command: "node scripts/report.mjs", description: "生成月度报告" },
    { name: "powershell", command: "./Verify-Report.ps1", description: "核对报告数据" },
  ];
  const fixture = await createSdkTestFixture(t, {
    toolNames: commands.map(call => call.name),
    step({ index, tools }) {
      if (index !== 0 && index !== 2) return [{ type: "text", text: "Done" }];
      // Model a provider that only fills required arguments, as in the old examples.
      return commands.map(({ name, command, description }) => {
        const schema = tools.find(tool => tool.name === name).parameters;
        return { type: "toolCall", id: `${index}-${name}`, name,
          arguments: { command, ...(schema.required.includes("description") ? { description } : {}) } };
      });
    },
  });
  const executed = [];
  const open = async manager => {
    const session = await fixture.create(manager);
    for (const { name } of commands) {
      session.getToolDefinition(name).execute = async (_id, args) => {
        executed.push(args);
        return { content: [{ type: "text", text: "ok" }], details: {} };
      };
    }
    return session;
  };
  const original = await open();
  await original.prompt("生成报告");
  const resumed = await open(SessionManager.open(original.sessionFile));
  installShellCallDescriptions(resumed);
  const run = beginPromptRun(resumed.sessionId, { source: "ui", uiLocale: "zh-CN" });
  t.after(() => finishPromptRun(run, "destroy"));
  const started = [];
  resumed.subscribe(event => {
    if (event.type === "tool_execution_start") started.push(event.args);
  });
  await resumed.prompt("再生成一份并核对");
  const plain = commands.map(({ command }) => ({ command }));
  const labelled = commands.map(({ command, description }) => ({ command, description }));
  const inputs = messages => messages.filter(m => m.role === "assistant")
    .flatMap(m => normalizeToolCalls(m).content.filter(b => b.type === "toolCall").map(b => b.input));
  assert.deepEqual(inputs(fixture.requests[2].messages), plain);
  assert.deepEqual(started, labelled);
  assert.deepEqual(executed, [...plain, ...plain]);
  const saved = SessionManager.open(resumed.sessionFile).buildSessionProjection().messages;
  assert.deepEqual(inputs(saved), [...plain, ...labelled]);
  assert.deepEqual(inputs(saved).slice(-2).map(input => commandTitle(input, key => key, "zh-CN")),
    commands.map(call => call.description));
  for (const { name } of commands) {
    const schema = fixture.requests[2].tools.find(tool => tool.name === name).parameters;
    assert.match(schema.properties.description.description, /in Simplified Chinese/);
    assert.match(schema.properties.description.description, /每次调用都必须填写.*动作 \+ 对象/);
    assert.match(schema.properties.description.description, /查看 Git 状态.*编译 Release 版本/);
    assert.match(schema.properties.description.description, /禁止使用.*运行命令.*禁止照抄命令.*密码或 Token/);
    assert.deepEqual(getCurrentTools(saved).find(tool => tool.name === name).parameters.required, ["command"]);
  }
});

test("Pi requires descriptions from the model while accepting missing labels at execution time", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-shell-description-"));
  t.after(async () => {
    assert.equal(dirname(root), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  const cwd = join(root, "workspace"), agentDir = join(root, "agent");
  await mkdir(cwd);
  await mkdir(agentDir);
  const requests = [], started = [], reviewed = [], executed = [];
  const calls = [
    { name: "bash", arguments: { description: "查看附件", command: "ls -l attachments" } },
    { name: "powershell", arguments: { description: "解压附件", command: "Expand-Archive reports.zip", timeout: 15 } },
    { name: "bash", arguments: { command: "echo legacy" } },
    { name: "bash", arguments: { command: "npm run dev", description: "查看目录" } },
    { name: "powershell", arguments: { command: "Get-Date", description: { malformed: true } } },
  ].map((call, i) => ({ ...call, type: "toolCall", id: `call-${i}` }));
  const responses = [structuredClone(calls)];
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const services = await createAgentSessionServices({
    cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir),
    resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => {
        registerShellGuard(pi, () => 801);
        pi.on("tool_call", event => {
          reviewed.push(structuredClone(event.input));
          if (event.input.command === "Get-Date") return { block: true, reason: "Declined" };
        });
        pi.registerProvider("shell-fixture", {
          api: "shell-fixture", apiKey: "fixture", baseUrl: "https://unused.invalid",
          models: [{ id: "model", name: "fixture", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 2048, cost }],
          streamSimple(model, context) {
            requests.push(structuredClone(context.messages));
            const content = responses.shift() ?? [{ type: "text", text: "Done" }];
            const message = {
              role: "assistant", api: model.api, provider: model.provider, model: model.id,
              content, stopReason: content[0].type === "toolCall" ? "toolUse" : "stop",
              timestamp: Date.now(), usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
            };
            const stream = createAssistantMessageEventStream();
            queueMicrotask(() => {
              stream.push({ type: "start", partial: message });
              stream.push({ type: "done", reason: message.stopReason, message });
            });
            return stream;
          },
        });
      }],
    },
  });
  const { session } = await createAgentSessionFromServices({
    services, sessionManager: SessionManager.create(cwd, join(agentDir, "sessions")),
    model: services.modelRuntime.getModel("shell-fixture", "model"), tools: ["bash", "powershell", "read"],
  });
  t.after(() => session.dispose());
  installShellCallDescriptions(session);
  session.subscribe(event => {
    if (event.type === "tool_execution_start") started.push({ id: event.toolCallId, args: event.args });
  });
  // Keep the actual SDK tools, replacing only their final I/O so no binaries are needed.
  for (const name of ["bash", "powershell"]) {
    session.getToolDefinition(name).execute = async (id, args, signal) => {
      executed.push({ id, args, signal });
      return { content: [{ type: "text", text: "ok" }], details: {} };
    };
  }
  await session.prompt("检查并解压附件");
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.flatMap(message => message.toolsAdded ?? []).filter(tool => tool.name === "bash").length, 1);
    const tools = getCurrentTools(request);
    for (const name of ["bash", "powershell"]) {
      const schema = tools.find(tool => tool.name === name).parameters;
      assert.equal(schema.properties.description.type, "string");
      assert.match(schema.properties.description.description, /conversation's language/);
      assert.deepEqual(schema.required, ["command", "description"]);
      assert.equal(schema.properties.timeout.type, "number");
    }
    assert.equal(tools.find(tool => tool.name === "read").parameters.properties.description, undefined);
  }
  assert.deepEqual(started, calls.map(call => ({ id: call.id, args: call.arguments })));
  assert.deepEqual(reviewed, [
    { command: "ls -l attachments", timeout: 801 }, { command: "Expand-Archive reports.zip", timeout: 15 },
    { command: "echo legacy", timeout: 801 }, { command: "Get-Date", timeout: 801 },
  ]);
  assert.deepEqual(executed.map(call => call.args), reviewed.slice(0, 3));
  assert.ok(executed.every(call => call.signal instanceof AbortSignal));
  const messages = SessionManager.open(session.sessionFile).buildSessionProjection().messages;
  assert.equal(messages.flatMap(message => message.toolsAdded ?? []).filter(tool => tool.name === "bash").length, 1);
  assert.deepEqual(messages.find(message => message.role === "assistant").content, calls);
  assert.deepEqual(messages.filter(message => message.role === "toolResult").map(message => message.isError),
    [false, false, false, true, true]);
  for (const tools of [getCurrentTools(messages), session.getAllTools()]) {
    assert.equal(tools.find(tool => tool.name === "bash").parameters.properties.description, undefined);
    assert.deepEqual(tools.find(tool => tool.name === "bash").parameters.required, ["command"]);
  }
  session.setActiveToolsByName(["read"]);
  await session.prompt("继续");
  assert.deepEqual(getCurrentTools(requests.at(-1)).map(tool => tool.name), ["read"]);
  session.setActiveToolsByName(["bash"]);
  let cancellation;
  session.getToolDefinition("bash").execute = async (_id, _args, signal) => {
    cancellation = signal;
    session.agent.abort();
    throw new Error("Operation aborted");
  };
  responses.push([{ ...calls[0], id: "cancelled" }]);
  await session.prompt("再次检查附件");
  assert.equal(cancellation?.aborted, true);
  assert.equal(started.at(-1).args.description, "查看附件");
});

test("replayed declarations refresh an old optional label without changing other fields or duplicating requirements", async t => {
  const agent = {};
  const tool = { name: "bash", sourceInfo: { source: "builtin", path: "builtin:bash" },
    parameters: { properties: { command: { type: "string" }, run_in_background: { type: "boolean" } }, required: ["command"] } };
  const declaration = { ...tool, parameters: { ...tool.parameters, properties: {
    ...tool.parameters.properties, description: { type: "string", description: "旧说明" },
  } } };
  const context = { tools: [tool], messages: [
    { role: "user", content: "Old message" },
    { role: "system", toolsAdded: [declaration] },
  ] };
  const original = structuredClone(context);
  const sessionId = "restored-declaration";
  installShellCallDescriptions({ agent, sessionId, getAllTools: () => [tool] });
  const run = beginPromptRun(sessionId, { source: "ui", uiLocale: "en" });
  t.after(() => finishPromptRun(run, "destroy"));
  const first = await agent.prepareRequest({ context });
  const retry = await agent.prepareRequest({ context: first.context });
  for (const request of [first, retry]) {
    const schema = getCurrentTools(request.context.messages)[0].parameters;
    assert.deepEqual(schema.required, ["command", "description"]);
    assert.match(schema.properties.description.description, /in English/);
    assert.deepEqual(schema.properties.run_in_background, { type: "boolean" });
    assert.deepEqual(request.context.tools[0].parameters, tool.parameters);
  }
  assert.deepEqual(context, original);
});

test("shell schema language is isolated per active run, stable for retries and refreshed for the next prompt", async t => {
  const tools = ["bash", "powershell"].map(name => ({
    name, sourceInfo: { source: "builtin", path: `builtin:${name}` }, parameters: { properties: { command: { type: "string" } } },
  }));
  const context = { tools, messages: [{ role: "system", toolsAdded: tools }] };
  const createSession = sessionId => {
    const session = { sessionId, agent: {}, getAllTools: () => tools };
    installShellCallDescriptions(session);
    return session;
  };
  const begin = (session, uiLocale) => {
    const run = beginPromptRun(session.sessionId, { source: "ui", uiLocale });
    t.after(() => finishPromptRun(run, "destroy"));
    return run;
  };
  const check = async (session, language) => {
    const prepared = await session.agent.prepareRequest({ context });
    const declarations = prepared.context.messages[0].toolsAdded;
    assert.equal(declarations.length, 2);
    for (const tool of declarations) assert.match(tool.parameters.properties.description.description, language);
  };
  const a = createSession("locale-a"), b = createSession("locale-b");
  const first = begin(a, "zh-CN");
  begin(b, "en");
  await Promise.all([check(a, /in Simplified Chinese .*解压附件/), check(b, /in English.*Extract/)]);
  await check(a, /in Simplified Chinese/);
  await finishPromptRun(first, "abort");
  await check(a, /conversation's language/);
  begin(a, "en");
  await check(a, /in English/);
  for (const tool of tools) assert.equal(tool.parameters.properties.description, undefined);
});

test("a same-name extension retains its own schema, arguments, and request routing", async () => {
  const controller = new AbortController();
  const extension = { name: "bash", sourceInfo: { source: "extension", path: "extension.ts" } };
  const prepared = { context: { messages: [], tools: [extension] }, model: { id: "routed" }, thinkingLevel: "high" };
  const agent = { prepareRequest: async (_request, signal) => {
    assert.equal(signal, controller.signal);
    return prepared;
  } };
  installShellCallDescriptions({ sessionId: "extension-only", agent, getAllTools: () => [extension] });
  assert.equal(await agent.prepareRequest({}, controller.signal), prepared);
});
