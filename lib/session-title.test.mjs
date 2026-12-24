import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "..") } });
const {
  appendTitleRequestToTrailingUser,
  buildQuerySessionTitleAgentOptions,
  buildSessionTitleAgentOptions,
  generateSessionTitle,
  parseGeneratedSessionTitle,
  sanitizeTitleMessages,
} = await jiti.import("./session-title.ts");
const {
  SESSION_TITLE_QUERY_MAX_LENGTH,
  extractEarlySessionTitleQuery,
} = await jiti.import("./session-title-prompt.ts");

function assistantMessage(text) {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "test",
    provider: "test",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

test("early and full-history titles see the user's request beyond a long SDK skill expansion", () => {
  const input = '<skill name="report" location="/report/SKILL.md">\nReferences are relative to /report.\n\n'
    + "x".repeat(10_000) + "\n</skill>\n\n整理今天的运行记录";
  const expected = "/skill:report 整理今天的运行记录";
  const user = { role: "user", content: [{ type: "text", text: input }], timestamp: 1 };
  assert.equal(extractEarlySessionTitleQuery(input), expected);
  assert.equal(sanitizeTitleMessages([user])[0].content[0].text, expected);
  assert.equal(user.content[0].text, input);
});

test("cleans common session title response wrappers", () => {
  assert.equal(parseGeneratedSessionTitle("标题：修复 SSE 重连。"), "修复 SSE 重连");
  assert.equal(parseGeneratedSessionTitle('```json\n{"title":"整理 Session 文件夹"}\n```'), "整理 Session 文件夹");
  assert.equal(parseGeneratedSessionTitle('"Improve worktree session grouping"'), "Improve worktree session grouping");
});

test("rejects responses without a usable title", () => {
  assert.throws(() => parseGeneratedSessionTitle("```\n---\n```"), /usable session title/);
});

test("folds the title request into a trailing user message without mutating the source", () => {
  const source = [
    { role: "assistant", content: [], timestamp: 1 },
    { role: "user", content: [{ type: "text", text: "Fix the running-session race" }], timestamp: 2 },
  ];

  const prepared = appendTitleRequestToTrailingUser(source);

  assert.deepEqual(prepared.map((message) => message.role), ["assistant", "user"]);
  assert.match(prepared[1].content.at(-1).text, /precise session title editor/i);
  assert.equal(source[1].content.length, 1);
  assert.notEqual(prepared[1], source[1]);
});

test("leaves a completed conversation unchanged before adding the title turn", () => {
  const source = [
    { role: "user", content: "Fix it", timestamp: 1 },
    { role: "assistant", content: [], timestamp: 2 },
  ];

  assert.equal(appendTitleRequestToTrailingUser(source), source);
});

test("waits for the source reply before sending the title prompt", async () => {
  let sourceReplyFinished = false;
  let providerRoles;
  const sourceAgent = {
    state: {
      systemPrompt: "system",
      model: { provider: "test", id: "test-model" },
      thinkingLevel: "off",
      tools: [],
      messages: [{ role: "user", content: "Implement auto name", timestamp: 1 }],
    },
    waitForIdle: async () => {
      sourceAgent.state.messages.push(assistantMessage("The implementation is complete"));
      sourceReplyFinished = true;
    },
    convertToLlm: (messages) => messages,
    streamFunction: (_model, context) => {
      assert.equal(sourceReplyFinished, true);
      providerRoles = context.messages.map((message) => message.role);
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: assistantMessage("Wait for Complete Agent Reply"),
        });
      });
      return stream;
    },
    sessionId: "source-session-id",
  };

  const result = await generateSessionTitle({ agent: sourceAgent });

  assert.equal(result.title, "Wait for Complete Agent Reply");
  assert.deepEqual(providerRoles, ["system", "user", "assistant", "user"]);
});

test("temporary title agent preserves the provider-facing prefix", async () => {
  const model = { provider: "test", id: "cached-model" };
  const messages = [{ role: "user", content: [{ type: "text", text: "Fix it" }] }];
  const originalExecute = async () => ({ content: [], details: {} });
  const tools = [{
    name: "read",
    label: "read",
    description: "Read a file",
    parameters: { type: "object", properties: {} },
    execute: originalExecute,
  }];
  const convertToLlm = (value) => value;
  const transformContext = async (value) => value;
  const streamFunction = () => { throw new Error("not called"); };
  const source = {
    state: {
      systemPrompt: "cached system prompt",
      model,
      thinkingLevel: "high",
      tools,
      messages,
    },
    convertToLlm,
    transformContext,
    streamFunction,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    sessionId: "source-session-id",
    transport: "sse",
    toolExecution: "parallel",
  };

  const options = buildSessionTitleAgentOptions(source);

  assert.equal(options.initialState.systemPrompt, source.state.systemPrompt);
  assert.equal(options.initialState.model, model);
  assert.equal(options.initialState.thinkingLevel, "off");
  assert.equal(options.initialState.messages, messages);
  assert.equal(options.convertToLlm, convertToLlm);
  assert.equal(options.transformContext, transformContext);
  assert.equal(options.streamFn, streamFunction);
  assert.equal(options.sessionId, "source-session-id");
  const withoutExecute = (tool) => Object.fromEntries(
    Object.entries(tool).filter(([key]) => key !== "execute"),
  );
  assert.deepEqual(
    options.initialState.tools.map(withoutExecute),
    tools.map(withoutExecute),
  );
  assert.notEqual(options.initialState.tools[0].execute, originalExecute);
  await assert.rejects(
    options.initialState.tools[0].execute("call", {}, undefined, undefined),
    /cannot be executed/,
  );

  const titleModel = { provider: "fast-provider", id: "fast-title-model" };
  const overridden = buildSessionTitleAgentOptions(source, { model: titleModel });
  assert.equal(overridden.initialState.model, titleModel);
  assert.equal(overridden.initialState.thinkingLevel, "off");
});

test("cancels while waiting for a busy source session", async () => {
  const controller = new AbortController();
  const sourceAgent = {
    state: {
      systemPrompt: "system",
      model: { provider: "test", id: "test-model" },
      thinkingLevel: "off",
      tools: [],
      messages: [{ role: "user", content: "Rename this", timestamp: 1 }],
    },
    waitForIdle: () => new Promise(() => {}),
  };

  const pending = generateSessionTitle({ agent: sourceAgent }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test("keeps only tool calls with adjacent matching results", () => {
  const messages = [
    { role: "user", content: "inspect both files", timestamp: 1 },
    {
      ...assistantMessage("Inspecting files"),
      content: [
        { type: "text", text: "Inspecting files" },
        { type: "toolCall", id: "call-complete", name: "read", arguments: { path: "a.txt" } },
        { type: "toolCall", id: "call-incomplete", name: "read", arguments: { path: "b.txt" } },
      ],
      stopReason: "toolUse",
    },
    {
      role: "toolResult",
      toolCallId: "call-complete",
      toolName: "read",
      content: [{ type: "text", text: "file contents" }],
      isError: false,
      timestamp: 2,
    },
  ];

  const sanitized = sanitizeTitleMessages(messages);

  assert.deepEqual(
    sanitized[1].content.filter((block) => block.type === "toolCall").map((block) => block.id),
    ["call-complete"],
  );
  assert.equal(sanitized[2], messages[2]);
  assert.equal(messages[1].content.length, 3);
});

test("removes incomplete tool calls before invoking the title provider", async () => {
  let providerMessages;
  const sourceAgent = {
    state: {
      systemPrompt: "system",
      model: { provider: "test", id: "test-model" },
      thinkingLevel: "off",
      tools: [],
      messages: [
        { role: "user", content: "run a command", timestamp: 1 },
        {
          ...assistantMessage(""),
          content: [{
            type: "toolCall",
            id: "call-incomplete",
            name: "bash",
            arguments: { command: "sleep 10" },
          }],
          stopReason: "toolUse",
        },
      ],
    },
    waitForIdle: async () => {},
    convertToLlm: (messages) => messages,
    streamFunction: (_model, context) => {
      providerMessages = context.messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: assistantMessage("Sanitized Tool Call History"),
        });
      });
      return stream;
    },
    sessionId: "source-session-id",
  };

  const result = await generateSessionTitle({ agent: sourceAgent });

  assert.equal(result.title, "Sanitized Tool Call History");
  assert.deepEqual(providerMessages.map((message) => message.role), ["system", "user"]);
  assert.match(providerMessages.at(-1).content, /precise session title editor/i);
});

test("extracts early query seeds cleanly and skips bare slash commands", () => {
  assert.equal(extractEarlySessionTitleQuery(""), null);
  assert.equal(extractEarlySessionTitleQuery("   "), null);
  assert.equal(extractEarlySessionTitleQuery("/compact"), null);
  assert.equal(extractEarlySessionTitleQuery("/session-reload"), null);
  assert.equal(extractEarlySessionTitleQuery("  /src/app.ts fix build  "), "/src/app.ts fix build");
  const overlong = "a".repeat(SESSION_TITLE_QUERY_MAX_LENGTH + 50);
  assert.equal(Array.from(extractEarlySessionTitleQuery(overlong)).length, SESSION_TITLE_QUERY_MAX_LENGTH);
});

test("query title agent omits main prompt, tools, and transformContext while starting immediately", async () => {
  let providerMessages;
  let providerTools;
  let idleWaited = false;
  const transformContext = async () => { throw new Error("should not run"); };
  const sourceAgent = {
    state: {
      systemPrompt: "heavy session system prompt",
      model: { provider: "test", id: "test-model" },
      thinkingLevel: "high",
      tools: [{ name: "bash", label: "bash", description: "run", parameters: {}, execute: async () => ({ content: [], details: {} }) }],
      messages: [],
    },
    waitForIdle: () => {
      idleWaited = true;
      return new Promise(() => {});
    },
    convertToLlm: (messages) => messages,
    transformContext,
    streamFunction: (_model, context) => {
      providerTools = context.tools;
      providerMessages = context.messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: assistantMessage("修复新会话标题延迟"),
        });
      });
      return stream;
    },
    sessionId: "new-session",
  };

  const options = buildQuerySessionTitleAgentOptions(sourceAgent, { instructions: "Custom title rule" });
  assert.equal(options.initialState.systemPrompt, "Custom title rule");
  assert.equal(options.initialState.thinkingLevel, "off");
  assert.deepEqual(options.initialState.tools, []);
  assert.deepEqual(options.initialState.messages, []);
  assert.equal(options.transformContext, undefined);
  assert.equal(options.sessionId, "new-session:title");

  const result = await generateSessionTitle({ agent: sourceAgent }, {
    seedQuery: "帮我排查新会话首条消息之后标题生成太慢的问题",
  });
  assert.equal(idleWaited, false);
  assert.equal(result.title, "修复新会话标题延迟");
  assert.equal(providerTools, undefined);
  assert.deepEqual(providerMessages.map((message) => message.role), ["system", "user"]);
  const promptText = Array.isArray(providerMessages[1].content)
    ? providerMessages[1].content.map((block) => block.text).join("\n")
    : providerMessages[1].content;
  assert.match(promptText, /<user_message>[\s\S]*帮我排查新会话首条消息之后标题生成太慢的问题[\s\S]*<\/user_message>/);
});
