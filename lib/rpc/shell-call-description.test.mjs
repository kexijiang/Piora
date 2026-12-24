import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import registerShellGuard from "../../extensions/piora-shell-guard.ts";
import { beginPromptRun, finishPromptRun } from "../prompt-run-registry.ts";
import { installShellCallDescriptions } from "./shell-call-description.ts";

test("Pi exposes an optional shell description to the model while preserving the real guard, events and disk history", async t => {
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
      assert.deepEqual(schema.required, ["command"]);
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
