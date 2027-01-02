import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "./IdentityPanel.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "../settings/SettingsPrimitives.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ImageUnsupportedNotice.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ActionNotice.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./SubagentTaskCard.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "../SubagentTaskCard.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ChatContentContextMenu.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ReplyFiles.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./Workflow.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
  },
});
const { MessageView, getAutomationToolCardDetails } = await jiti.import("./MessageView.tsx");
// Import through the same tsconfig alias used by the component so Jiti reuses
// the exact context module instead of creating a second provider instance.
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { VirtualRowStateContext } = await jiti.import("./VirtualRowState");
const { ComputerStepStateContext } = await jiti.import("./message-view/ComputerStepCard");
const { ComputerTurnSummary } = await jiti.import("./computer/ComputerTurnSummary");
const { createVirtualRowState } = await jiti.import("@/lib/virtual-row-state");
const messageImageSource = readFileSync(new URL("./MessageImage.tsx", import.meta.url), "utf8");
const userMessageViewSource = readFileSync(new URL("./message-view/UserMessageView.tsx", import.meta.url), "utf8");
const messageViewSource = [
  readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./message-view/ThinkingBlock.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./message-view/shared.ts", import.meta.url), "utf8"),
  userMessageViewSource,
  readFileSync(new URL("./message-view/ToolCallBlock.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./message-view/CustomMessageViews.tsx", import.meta.url), "utf8"),
].join("\n");
const userMessageTextSource = readFileSync(new URL("./UserMessageText.tsx", import.meta.url), "utf8");
const commandViewSource = readFileSync(new URL("./CommandExecutionView.tsx", import.meta.url), "utf8");
const commandLogSource = readFileSync(new URL("./CommandLogViewer.tsx", import.meta.url), "utf8");
const globalCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function renderMessage(message, props = {}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(MessageView, { message, ...props }),
    ),
  );
}

test("the desktop turn summary distinguishes computer time, turn tokens and uncertain steps", () => {
  const render = stats => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ComputerTurnSummary, { stats })));
  assert.doesNotMatch(render(undefined), /data-computer-stats/);
  const stats = { attempts: 4, succeeded: 3, uncertain: 2, frames: 3 };
  assert.doesNotMatch(render(stats), /tokens|累计/);
  const html = render({ ...stats, elapsedMs: 1800, tokens: 1123 });
  assert.match(html, /电脑工具成功率 3\/4（75%）/);
  assert.match(html, /2 步效果待核实/);
  assert.match(html, /电脑工具累计 1.8 秒/);
  assert.match(html, /本轮 1,123 tokens/);
});

test("computer steps keep typed data out of the disclosure and only load captures on request", () => {
  const image = { type: "image", source: { type: "url", url: "/api/sessions/s/entries/e/media?block=1" }, deferredImage: true };
  const block = { type: "toolCall", toolName: "computer_control", toolCallId: "step",
    input: { operation: "type", input: { text: "private-typed-value" } } };
  const result = { role: "toolResult", toolName: block.toolName, toolCallId: "step",
    content: [{ type: "text", text: '{"controls":"private-control","changed":false}' }, image],
    details: { operation: "type", backend: "native", dispatch: "sent" }, deferredPayload: true };
  const message = { role: "assistant", content: [block] };
  const props = { message, toolResults: new Map([["step", result]]) };
  const html = renderMessage(message, props);
  assert.match(html, /data-computer-step="type"/);
  assert.match(html, /输入文字/);
  assert.match(html, /Piora Native/);
  assert.match(html, /画面无变化/);
  assert.doesNotMatch(html, /private-|data-tool-result-images|media\?block|成功/);
  assert.doesNotMatch(renderMessage(result), /private-|media\?block/);
  const row = createVirtualRowState();
  row.set("computer:step", true);
  const open = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: row }, React.createElement(MessageView, props))));
  assert.match(open, /重新观察/);
  assert.equal(open.match(/data-tool-result-images/g)?.length, 1);
  assert.match(open, /media\?block=1/);
  assert.doesNotMatch(open, /private-|成功/);
});

test("a computer screenshot stays expanded across live and persisted row keys within this chat only", () => {
  const chat = createVirtualRowState();
  chat.set("computer:call-1", true);
  const render = (store, id, image) => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ComputerStepStateContext.Provider, { value: store },
      React.createElement(VirtualRowStateContext.Provider, { value: createVirtualRowState() },
        React.createElement(MessageView, {
          message: { role: "assistant", content: [{ type: "toolCall", toolName: "computer_control", toolCallId: id, input: { operation: "click" } }] },
          toolResults: new Map([[id, { role: "toolResult", toolName: "computer_control", toolCallId: id, content: [image] }]]),
        })))));
  const saved = { type: "image", source: { type: "url", url: "/api/sessions/s/entries/e/media?block=1" } };
  assert.match(render(chat, "call-1", { type: "image", data: "dGVzdA==", mimeType: "image/png" }), /data:image\/png;base64/);
  assert.match(render(chat, "call-1", saved), /media\?block=1/);
  assert.doesNotMatch(render(chat, "call-2", saved), /data-tool-result-images/);
  assert.doesNotMatch(render(createVirtualRowState(), "call-1", saved), /data-tool-result-images/);
});

test("computer steps distinguish screen evidence, missing results and interrupted input", () => {
  const block = { type: "toolCall", toolName: "computer_control", toolCallId: "step", input: { operation: "click" } };
  const message = { role: "assistant", content: [block] };
  const media = { type: "image", mimeType: "image/png", data: "unused-data" };
  const show = (details, extra = {}, active = false) => renderMessage(message, {
    toolRunActive: active, toolResults: new Map([["step", { role: "toolResult", toolCallId: "step", details, content: [media], ...extra }]]),
  });
  for (const [verification, label] of [["fresh", "已回图"], ["cached", "原图放大"], ["unstable", "画面未稳定"],
    ["changed", "画面有变化"], ["unchanged", "画面无变化"], ["unknown", "效果未确认"]]) {
    const html = show({ verification, backend: "dsh" });
    assert.ok(html.includes(label));
    assert.match(html, /DeepSeek Harness/);
    assert.doesNotMatch(html, /unused-data|成功/);
  }
  assert.match(show({ dispatch: "sent" }, { isError: true }), /效果未确认/);
  assert.match(show({ dispatch: "unknown" }, { isError: true }), /效果未确认/);
  for (const [text, label] of [["Repeat blocked. No new input sent.", "已阻止重复输入"],
    ["Window is not in front.", "窗口不在前台"], ["Stale frame.", "截图已失效"],
    ["Application access declined.", "未获应用授权"], ["The user paused desktop control.", "操作被暂停"]]) {
    const html = show({}, { isError: true, content: [{ type: "text", text: text + " private-token" }] });
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, /private-token/);
  }
  assert.match(show({}, { isError: true }), /失败/);
  assert.match(show(null, { content: [] }), /已返回/);
  assert.match(show({}, { isStreaming: true }, true), /运行中/);
  assert.match(renderMessage(message), /未返回结果/);
});

test("delegation tools render an owned task card with its real completion status", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "delegate-1", toolName: "Agent", input: { description: "Read the client" } }] };
  const html = renderMessage(message, { sessionId: "parent", toolResults: new Map([["delegate-1", {
    role: "toolResult", toolCallId: "delegate-1", content: [{ type: "text", text: "A bounded finding" }],
    details: { subagent: { agentId: "agent_owned", agentType: "Explore", description: "Read the client", status: "completed", startedAt: 1000, endedAt: 4000, totalTokens: 123, totalToolUseCount: 2 } },
  }]]) });
  assert.match(html, /data-subagent-id="agent_owned"/);
  assert.match(html, /data-subagent-status="completed"/);
  assert.match(html, /Read the client/); assert.match(html, /Explore/); assert.match(html, /3s/);
  assert.match(html, /aria-expanded="false"/);
});

test("named assignments share a disclosure without dropping individual failures or grouping across an answer", () => {
  const call = (id, type) => ({ type: "toolCall", toolCallId: id, toolName: "Agent", input: { description: "检查" + id, subagent_type: type } });
  const first = call("a", "@小满-fe093a51"), second = call("b", "expert:交互");
  const render = (content, failed) => renderMessage({ role: "assistant", content }, {
    sessionId: "owner",
    toolResults: new Map([first, second].map(({ toolCallId }) => [toolCallId, {
      role: "toolResult", toolCallId, isError: failed === toolCallId, content: "检查" + toolCallId,
    }])),
  });
  const ok = render([first, second]);
  assert.match(ok, /data-collaboration-group="2"/);
  assert.match(ok, /协作完成|Collaboration complete/);
  assert.match(ok, /小满[、, ]+交互/);
  assert.doesNotMatch(ok, /expert:|fe093a51/);
  assert.match(render([first, second], "b"), /data-state="issue"/);
  assert.match(render([first, second], "b"), /role="alert"/);
  assert.doesNotMatch(render([first, { type: "text", text: "请确认" }, second]), /data-collaboration-group/);
  assert.doesNotMatch(render([first, call("b", "Explore")]), /data-collaboration-group/);
});

test("command cards expose exit-code conflicts, warnings and unknown receipts without guessing from output zero", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "build", toolName: "bash", input: { command: "build; follow-up" } }] };
  const render = (isError, details, output, expanded = false) => {
    const props = { message, toolResults: new Map([["build", { role: "toolResult", toolCallId: "build", isError, details, content: [{ type: "text", text: output }] }]]) };
    const state = createVirtualRowState(); state.set("command:build", expanded);
    return renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(VirtualRowStateContext.Provider, { value: state }, React.createElement(MessageView, props))));
  };
  const warning = render(true, { exitCode: 1 }, "BUILD SUCCESSFUL in 3 min\nCommand exited with code 1");
  assert.match(warning, /is-warning/);
  assert.match(warning, /退出码[^<]*1|[Ee]xit code[^<]*1/);
  assert.match(render(true, { exitCode: 1 }, "BUILD SUCCESSFUL in 3 min\nCommand exited with code 1", true), /命令返回退出码|returned exit code/);
  const unknown = render(true, {}, "BUILD SUCCESSFUL\n0");
  assert.match(unknown, /is-warning/);
  assert.match(unknown, /退出码未提供|Exit code unavailable/);
  assert.doesNotMatch(unknown, /is-success/);
  const success = render(true, { exitCode: 0 }, "BUILD SUCCESSFUL\n0");
  assert.match(success, /is-success/);
  assert.doesNotMatch(success, /is-failed|is-warning/);
});

test("a non-login handoff preserves its reason and only offers cancellation", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "wait-1", toolName: "browser", input: { action: "wait_for_user", reason: "请完成登录", purpose: "confirmation" } }] };
  const running = renderMessage(message, { sessionId: "550e8400-e29b-41d4-a716-446655440000" });
  assert.match(running, /请完成登录/);
  assert.doesNotMatch(running, /我已完成，继续/);
  assert.match(running, /取消/);
  assert.doesNotMatch(running, /打开浏览器/);
  const finished = renderMessage(message, { toolResults: new Map([["wait-1", {
    role: "toolResult",
    toolCallId: "wait-1",
    content: [{ type: "text", text: "The browser is ready to check again." }],
    details: { status: "continued", backend: "desktop" },
  }]]) });
  assert.match(finished, /页面已更新，Agent 将继续检查/);
  assert.doesNotMatch(finished, /我已完成，继续/);
  const unsupported = renderMessage(message, { toolResults: new Map([["wait-1", {
    role: "toolResult",
    toolCallId: "wait-1",
    content: [{ type: "text", text: "The user cannot take over the browser in this mode." }],
    details: { status: "unsupported", backend: "playwright" },
  }]]) });
  assert.match(unsupported, /当前浏览器模式无法手动操作页面/);
  assert.doesNotMatch(unsupported, /我已完成，继续/);
  assert.doesNotMatch(unsupported, /取消/);
  assert.doesNotMatch(unsupported, /打开浏览器/);
});

test("nested tool history restores bounded summaries without inventing child output or success", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "parent", toolName: "codemode", input: {} }] };
  const row = createVirtualRowState(); row.set("tool:parent", true);
  const result = { role: "toolResult", toolCallId: "parent", content: [{ type: "text", text: "script partial output" }], isError: true,
    nestedCalls: { complete: false, calls: [
      { id: "parent/0", name: "search", status: "ok", durationMs: 120 },
      { id: "parent/0/0", name: "read", status: "unfinished", argumentsBytes: 9000 },
      { id: "parent/1", name: "inspect", status: "error", error: "safe fixture failure" },
    ] } };
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: row }, React.createElement(MessageView, { message, mode: "history", toolResults: new Map([["parent", result]]) }))));
  assert.match(html, /已完成 2\/3 个子调用/);
  assert.match(html, /调用记录不完整/);
  assert.match(html, /未确认完成/);
  assert.match(html, /参数因大小限制已省略/);
  assert.match(html, /历史记录仅保存调用摘要，不含完整输出/);
  assert.match(html, /safe fixture failure/);
  assert.doesNotMatch(html, /is-running/);
});

test("live message metadata stays hidden even when the server supplies a generation rate", () => {
  const message = { role: "assistant", model: "model", content: [{ type: "text", text: "already generated ".repeat(1000) }], streamingMetrics: { generation: 3, tokensPerSecond: 42.5 } };
  for (let view = 0; view < 3; view++) assert.doesNotMatch(renderMessage(message, { isStreaming: true }), /≈42\.5|t\/s/);
  assert.doesNotMatch(renderMessage({ ...message, streamingMetrics: undefined }, { isStreaming: true }), /t\/s/);
  assert.doesNotMatch(renderMessage(message), /t\/s/);
});

test("history rendering keeps disclosure and copy while suppressing conversation mutations", () => {
  const html = renderMessage({ role: "user", content: "保留历史问题" }, {
    mode: "history", entryId: "question", prevAssistantEntryId: "answer",
    onFork() {}, onNavigate() {}, onEditContent() {}, onRetry: async () => {},
  });
  assert.match(html, /保留历史问题/);
  assert.doesNotMatch(html, /从这里编辑|重新发送|分叉/);
  const command = renderMessage({ role: "assistant", content: [{ type: "toolCall", toolCallId: "shell", toolName: "bash", input: { command: "echo hello" } }] }, { mode: "history" });
  assert.match(command, /尚无已保存的结果/);
  assert.match(command, /复制完整命令/);
  assert.match(command, /aria-expanded="false"/);
  assert.doesNotMatch(command, /is-running/);
});

test("shell cards stay collapsed until explicitly expanded, including live local commands", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "shell", toolName: "bash", input: { command: "echo hello" } }] };
  for (const isStreaming of [true, false]) {
    const html = renderMessage(message, { toolResults: new Map([["shell", {
      role: "toolResult", toolCallId: "shell", isStreaming,
      content: [{ type: "text", text: "hello from shell" }],
    }]]) });
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /command-output-section|message-response-meta/);
  }
  const local = renderMessage({ role: "bashExecution", command: "echo hello", output: "local live output", excludeFromContext: true });
  assert.match(local, /aria-expanded="false"/);
  assert.doesNotMatch(local, /command-output-section/);
  const rowState = createVirtualRowState();
  rowState.set("command:shell", false);
  const collapsed = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: rowState }, React.createElement(MessageView, { message }))));
  assert.match(collapsed, /aria-expanded="false"/);
  assert.doesNotMatch(collapsed, /command-output-section/);
  rowState.set("command:shell", true);
  const expanded = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: rowState }, React.createElement(MessageView, { message }))));
  assert.match(expanded, /aria-expanded="true"/);
  assert.match(expanded, /command-output-section/);
});

test("intermediate assistant updates omit the footer and message spacing while final replies keep actions", () => {
  const message = { role: "assistant", content: [{ type: "text", text: "checking the next command" }], timestamp: Date.now() };
  const props = { messageActions: React.createElement("button", null, "delete fixture"), showTimestamp: true };
  const intermediate = renderMessage(message, { ...props, intermediate: true });
  assert.doesNotMatch(intermediate, /message-response-meta|delete fixture|复制/);
  assert.match(intermediate, /margin-bottom:0/);
  const final = renderMessage(message, props);
  assert.match(final, /message-response-meta/);
  assert.match(final, /delete fixture/);
});

test("assistant messages omit repeated model and usage metadata", () => {
  for (const isStreaming of [true, false]) {
    const html = renderMessage({ role: "assistant", provider: "test", model: "test-model",
      usage: { input: 674, output: 257, cacheRead: 481280, cacheWrite: 0, cost: { total: 0.0022 } },
      content: [{ type: "text", text: "answer" }] }, { isStreaming });
    assert.doesNotMatch(html, /test-model|cache R|674 in|257 out|0\.0022|message-model-label/);
  }
});

test("the same shell command keeps its own intent on each saved invocation", () => {
  for (const toolName of ["bash", "powershell"]) {
    const command = toolName === "bash" ? "ls -la" : "Get-ChildItem";
    const descriptions = ["查看上传的附件", "检查解压后的文件"];
    const message = { role: "assistant", content: descriptions.map((description, i) => ({
      type: "toolCall", toolCallId: String(i), toolName, input: { command, description },
    })) };
    const html = renderMessage(message, { toolResults: new Map(descriptions.map((_, i) => [
      String(i), { role: "toolResult", toolCallId: String(i), toolName, content: [], details: { exitCode: 0 } },
    ])) });
    assert.deepEqual([...html.matchAll(/class="chat-disclosure-label"[^>]*>([^<]*)<\/span>/g)].map(match => match[1]), descriptions);
    assert.doesNotMatch(html, /command-summary-preview/);
    assert.equal(html.includes(command), false, "the command row shows intent without the concrete command");
  }
});

test("failed shell rows stay collapsed until their details are explicitly opened", () => {
  const command = "npm run check -- --project ./packages/a/tsconfig.json\nnode ./scripts/verify.mjs --all";
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "shell", toolName: "powershell", input: { command } }] };
  const result = { role: "toolResult", toolCallId: "shell", toolName: "powershell", isError: true,
    content: [{ type: "text", text: "src/a.ts(4): error TS2322: wrong type\nCommand exited with code 2" }],
    details: { truncation: { truncated: true }, fullOutputPath: "C:\\Temp\\pi-powershell-a.log" } };
  const defaultCollapsed = renderMessage(message, { toolResults: new Map([["shell", result]]) });
  assert.match(defaultCollapsed, /command-execution-toggle" aria-expanded="false"/);
  assert.match(defaultCollapsed, /失败.*退出码 2/);
  assert.doesNotMatch(defaultCollapsed, /TS2322/);
  const collapsedState = createVirtualRowState();
  collapsedState.set("command:shell", false);
  const collapsed = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: collapsedState }, React.createElement(MessageView, { message, toolResults: new Map([["shell", result]]) }))));
  assert.match(collapsed, /运行命令/);
  assert.doesNotMatch(collapsed, /command-summary-preview/);
  assert.equal(collapsed.includes("npm run check"), false, "the command row hides the concrete command");
  assert.match(collapsed, /失败/);
  assert.match(collapsed, /退出码 2/);
  assert.doesNotMatch(collapsed, /错误摘录|TS2322|command-source-section|诊断信息/);
  assert.match(collapsed, /复制完整命令/);

  const rowState = createVirtualRowState();
  rowState.set("command:shell", true);
  const expanded = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: rowState }, React.createElement(MessageView, { message, cwd: "F:\\Piora", toolResults: new Map([["shell", result]]) }))));
  assert.match(expanded, /command-execution-toggle" aria-expanded="true"/);
  assert.match(expanded, /退出码 2/);
  assert.match(expanded, /错误摘录/);
  assert.match(expanded, /class="command-section-label">命令<\/span>/);
  assert.match(expanded, /npm run check/);
  assert.ok(expanded.includes(`<pre>${command}</pre>`), "expanded details preserve the original multiline command");
  assert.match(expanded, /TS2322/);
  assert.match(expanded, /当前仅显示部分输出/);
  assert.match(expanded, /这条历史记录没有保存完整日志位置/);
  assert.match(expanded, /诊断信息/);
  assert.match(commandViewSource, /createPortal/);
  assert.match(commandLogSource, /lineNumbers\(\)/);
  assert.match(commandLogSource, /setSearchQuery/);
  assert.match(commandLogSource, /followingRef/);
  assert.doesNotMatch(commandLogSource, /scrollIntoView:\s*true/);
  assert.match(commandLogSource, /preventScroll:\s*true/);
});

test("collapses long user queries to the first eighteen lines and adds a disclosure", () => {
  const content = Array.from({ length: 22 }, (_, index) => `log line ${index + 1}`).join("\r\n");
  const html = renderMessage({ role: "user", content, timestamp: Date.now() });

  assert.match(html, /log line 17\r\nlog line 18<\/p>/);
  assert.doesNotMatch(html, /log line 19/);
  assert.match(html, /class="message-user-ellipsis" aria-hidden="true">…<\/div>/);
  assert.match(html, /class="message-user-expand"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /显示更多/);
});

test("fresh message mounts restore the virtual row's expanded and collapsed choices", () => {
  const rowState = createVirtualRowState();
  const message = { role: "user", content: Array.from({ length: 20 }, (_, index) => `saved line ${index + 1}`).join("\n") };
  const mount = () => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(VirtualRowStateContext.Provider, { value: rowState }, React.createElement(MessageView, { message }))));
  assert.match(mount(), /aria-expanded="false"/);
  rowState.set("user-content", true);
  const expanded = mount();
  assert.match(expanded, /aria-expanded="true"[^>]*>收起/);
  assert.match(expanded, /saved line 20<\/p>/);
  assert.doesNotMatch(expanded, /message-user-ellipsis/);
  rowState.set("user-content", false);
  assert.match(mount(), /aria-expanded="false"/);
});

test("renders user messages as escaped plain text and keeps assistant Markdown", () => {
  const content = "a  b\n\n*not bold* _not italic_ # not a heading `not code`\n> not a quote\n- not a list\n[not](https://example.com) <b>not html</b> A & B | cell | ~not strike~\n@src/file_name.ts:1-3";
  const message = {
    role: "user",
    content: [
      { type: "text", text: content },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  };
  const html = renderMessage(message);
  const history = renderMessage(message, { mode: "history" });
  const userSource = userMessageViewSource.slice(
    userMessageViewSource.indexOf("function UserMessageView"),
  );
  const assistantBlockSource = messageViewSource.slice(messageViewSource.indexOf("function BlockView"));

  for (const rendered of [html, history]) {
    assert.match(rendered, /class="user-message-text"/);
    assert.match(rendered, /a {2}b\n\n\*not bold\* _not italic_ # not a heading `not code`/);
    assert.match(rendered, /- not a list\n\[not\]\(<a class="user-message-link" href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">https:\/\/example\.com<\/a>\) &lt;b&gt;not html&lt;\/b&gt; A &amp; B \| cell \| ~not strike~\n@src\/file_name\.ts:1-3/);
    assert.match(rendered, /class="message-image-thumbnail"/);
    assert.equal((rendered.match(/<a\b/g) ?? []).length, 1);
    assert.doesNotMatch(rendered, /<(?:strong|em|h1|h2|code|blockquote|del|table|script)\b|markdown-user-message|markdown-body|dangerouslySetInnerHTML/);
  }
  assert.match(html, /复制/);
  assert.doesNotMatch(history, /复制|从这里编辑|重新发送/);
  assert.match(userSource, /<UserMessageBody\s+text=\{content\}\s+cwd=\{cwd\}\s+onOpenFile=\{onOpenFile\}/);
  assert.match(userSource, /copyContent/);
  assert.doesNotMatch(userSource, /MarkdownBody|dangerouslySetInnerHTML/);
  assert.doesNotMatch(userMessageTextSource, /dangerouslySetInnerHTML|MarkdownBody/);
  assert.match(assistantBlockSource, /if \(block\.type === "text"\)[\s\S]*?<MarkdownBody className="markdown-assistant-message"[\s\S]*?>\{\(block as TextContent\)\.text\}<\/MarkdownBody>/);
  assert.match(globalCss, /\.user-message-text\s*\{[^}]*white-space:\s*pre-wrap/s);
});

test("renders short user queries without an expand control", () => {
  const html = renderMessage({ role: "user", content: "one\ntwo\nthree", timestamp: Date.now() });
  assert.doesNotMatch(html, /message-user-expand/);
});

test("tool screenshots use the image viewer once and diagnostics summarize their bytes", () => {
  const data = "YWJjZA==";
  const url = "/api/sessions/s/entries/e/media?block=1";
  for (const [image, src] of [
    [{ type: "image", data, mimeType: "image/png" }, "data:image/png;base64," + data],
    [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }, "data:image/png;base64," + data],
    [{ type: "image", source: { type: "url", url } }, url],
  ]) {
    const result = { role: "toolResult", toolCallId: "shot", content: [{ type: "text", text: "Capture" }, image] };
    const message = { role: "assistant", content: [{ type: "toolCall", toolName: "browser", toolCallId: "shot", input: { action: "screenshot" } }] };
    const props = { message, toolResults: new Map([["shot", result]]) };
    const store = createVirtualRowState();
    store.set("diagnostics:shot", true);
    const card = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(VirtualRowStateContext.Provider, { value: store }, React.createElement(MessageView, props))));
    assert.match(card, /tool-call-toggle" aria-expanded="true"/);
    for (const html of [card, renderMessage(result), renderMessage(message, { ...props, mode: "history" })]) {
      assert.equal(html.match(/class="message-image-thumbnail"/g)?.length, 1);
      assert.ok(html.includes(`src="${src}"`));
    }
    const diagnostics = card.match(/<pre class="chat-disclosure-diagnostics">([\s\S]*?)<\/pre>/)?.[1];
    assert.match(diagnostics, /Capture/);
    assert.ok(!diagnostics.includes(data));
    if (src !== url) assert.match(diagnostics, /image\/png[\s\S]*bytes&quot;: 4/);
  }
});

test("renders user images as keyboard-accessible zoom controls", () => {
  const html = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  assert.match(html, /class="message-image-thumbnail"/);
  assert.match(html, /aria-label="打开第 1 张图片"/);
  assert.match(messageImageSource, /dialog\.showModal\(\)/);
  assert.match(messageImageSource, /createPortal\([\s\S]*document\.body\)/);
  assert.match(messageImageSource, /onCancel=\{event => \{ event\.preventDefault\(\); onClose\(\); \}\}/);
});

test("renders a disclosure and omission marker when the full prompt material is deferred", () => {
  const html = renderMessage({
    role: "user",
    content: "preview only",
    deferredContent: true,
    deferredLineCount: 12_345,
    deferredByteLength: 500_000,
  }, { sessionId: "session-1", entryId: "entry-1" });
  assert.match(html, /class="user-message-text">preview only<\/p>/);
  assert.match(html, /class="message-user-ellipsis" aria-hidden="true">…<\/div>/);
  assert.match(html, /class="message-user-expand"[^>]*aria-expanded="false"[^>]*>显示更多/);
});

test("renders a provider error when the assistant message has no content", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [],
    stopReason: "error",
    errorMessage: "OpenAI API error (403): <html>request forbidden</html>",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /错误：OpenAI API error \(403\)/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
  assert.doesNotMatch(html, /已停止生成/);
});

test("the failed attempt owns its model label, while proxy diagnostics remain verbatim", () => {
  const message = { role: "assistant", provider: "local-proxy", model: "B", content: [], stopReason: "error" };
  const diagnostic = "input too long [InferSrv.003002008.413] modelId: internal-alias-1214;";
  const html = renderMessage({ ...message, errorMessage: diagnostic });
  assert.match(html, /本次请求模型.*local-proxy\/B/);
  assert.match(html, /服务商返回的 modelId.*internal-alias-1214/);
  assert.ok(html.includes(diagnostic));
  const same = renderMessage({ ...message, errorMessage: "modelId: B;" });
  assert.doesNotMatch(same, /data-provider-model/);
  const stopped = renderMessage({ ...message, stopReason: "aborted", errorMessage: diagnostic });
  assert.doesNotMatch(stopped, /data-request-model|data-provider-model/);
});

test("automatic fallback history shows provider, model and cause without leaking continuation instructions", () => {
  const details = { from: "one/B", to: "two/C", attempt: 1 };
  const message = { role: "custom", customType: "piora-model-fallback", content: "Continue the current task", display: true };
  const html = renderMessage({ ...message, details: { ...details, reason: "HTTP 503" } });
  assert.match(html, /one\/B.*HTTP 503.*已自动切换到 two\/C/);
  assert.doesNotMatch(html, /Continue the current task/);
  assert.match(renderMessage({ ...message, details }), /未记录原因/);
});

test("renders the authoritative task total in the final reply instead of response latency", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    timestamp: 12_500,
    content: [{ type: "text", text: "Done" }],
  }, { showTimestamp: true, taskTiming: { commandId: "task", sessionId: "chat", startedAt: 1000, finishedAt: 155000, outcome: "completed" } });

  assert.match(html, /总用时 2:34/);
  assert.doesNotMatch(html, /响应耗时/);
  assert.match(html, /message-response-meta/);
});

test("running, intermediate and legacy replies do not invent or duplicate a task total", () => {
  const message = { role: "assistant", timestamp: 12500, content: [{ type: "text", text: "Done" }] };
  const taskTiming = { commandId: "task", sessionId: "chat", startedAt: 1000, finishedAt: 155000, outcome: "completed" };
  for (const props of [{}, { taskTiming: { ...taskTiming, outcome: undefined } }, { taskTiming, intermediate: true }, { taskTiming, isStreaming: true }, { taskTiming: { ...taskTiming, outcome: "interrupted", finishedAt: undefined } }]) {
    const html = renderMessage(message, { showTimestamp: true, ...props });
    assert.doesNotMatch(html, /data-response-task-duration|响应耗时/);
  }
  for (const outcome of ["cancelled", "failed"]) {
    assert.match(renderMessage(message, { taskTiming: { ...taskTiming, outcome } }), /总用时 2:34/);
  }
});

test("renders partial assistant content before the provider error", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "Connection closed",
  });

  assert.match(html, /Partial response/);
  assert.match(html, /错误：Connection closed/);
  assert.ok(html.indexOf("Partial response") < html.indexOf("错误：Connection closed"));
});

test("cancelled responses show a Chinese status and retain partial content", () => {
  for (const [stopReason, errorMessage] of [
    ["aborted", "This operation was aborted"],
    ["error", "Error: this operation was abourted"],
  ]) {
    for (const content of [[], [{ type: "text", text: "Partial response" }]]) {
      const html = renderMessage({ role: "assistant", content, stopReason, errorMessage });
      assert.match(html, /role="status"/);
      assert.match(html, /已停止生成/);
      assert.doesNotMatch(html, /role="alert"|operation was ab/);
      if (content.length) assert.match(html, /Partial response/);
    }
  }
});

test("renders thinking as an accessible disclosure whose content uses Markdown", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "thinking", thinking: "## Plan\n\n- inspect\n- fix" }],
  });
  const thinkingBlockSource = messageViewSource.slice(
    messageViewSource.indexOf("function ThinkingBlock"),
    messageViewSource.indexOf("function ToolCallBlock"),
  );

  assert.match(html, /class="[^"]*\bthinking-block\b[^"]*"/);
  assert.match(html, /class="[^"]*\bthinking-block-trigger\b[^"]*"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-controls="[^"]+"/);
  assert.doesNotMatch(html, /thinking-block-content is-streaming/);
  assert.match(thinkingBlockSource, /<MarkdownBody className="markdown-thinking"[^>]*>\{display\.content\}<\/MarkdownBody>/);
  assert.doesNotMatch(thinkingBlockSource, /whiteSpace:\s*"pre-wrap"/);

  const streamingHtml = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "thinking", thinking: "step 1\nstep 2" }],
  }, { isStreaming: true });
  assert.match(streamingHtml, /aria-expanded="true"/);
  assert.match(streamingHtml, /class="thinking-block-content is-streaming"/);
  assert.match(streamingHtml, /data-thinking-streaming="true"/);
  assert.match(globalCss, /\.thinking-block-content\.is-streaming\s*\{[^}]*max-height:[^;]+;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior-y:\s*contain;/s);
});

test("renders file edits as a collapsed change card with line stats", () => {
  const toolCallId = "edit-card-1";
  const patch = [
    "--- a/components/Card.tsx",
    "+++ b/components/Card.tsx",
    "@@ -1 +1,2 @@",
    "-export const value = 1;",
    "+export const value = 2;",
    "+export const ready = true;",
  ].join("\n");
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{
      type: "toolCall",
      toolCallId,
      toolName: "edit",
      input: { path: "components/Card.tsx" },
    }],
  }, {
    toolResults: new Map([[toolCallId, {
      role: "toolResult",
      toolCallId,
      content: [{ type: "text", text: "ok" }],
      details: { patch },
    }]]),
  });

  assert.match(html, /class="[^"]*\bfile-change-card is-complete"/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /已编辑/);
  assert.match(html, /components\/Card\.tsx/);
  assert.match(html, /\+2/);
  assert.match(html, /−1/);
  assert.doesNotMatch(html, /export const ready/);
});

test("shows a direct preview action on completed HTML file change cards", () => {
  const toolCallId = "write-html-1";
  const html = renderMessage({
    role: "assistant",
    content: [{
      type: "toolCall",
      toolCallId,
      toolName: "write",
      input: { path: "reports/dashboard.html", content: "<!doctype html><title>Dashboard</title><h1>OK</h1>" },
    }],
    timestamp: 1_700_000_000_000,
  }, {
    onOpenFile() {},
    toolResults: new Map([[toolCallId, {
      role: "toolResult",
      toolCallId,
      content: [{ type: "text", text: "ok" }],
    }]]),
  });

  assert.match(html, /data-html-preview="true"/);
  assert.match(html, /chat-disclosure-action--preview/);
  assert.match(html, /data-chat-file-path="reports\/dashboard\.html"/);
});

test("derives a persistent scheduled-task card from a successful create tool result", () => {
  const details = getAutomationToolCardDetails({
    toolName: "piora_automation",
    input: { action: "create" },
  }, {
    role: "toolResult",
    toolCallId: "automation-create-1",
    content: [{ type: "text", text: "created" }],
    details: {
      automation: {
        id: "automation-1",
        name: "Monitor release",
        rrule: "RRULE:FREQ=MINUTELY;INTERVAL=5",
      },
    },
  });

  assert.deepEqual(details, {
    id: "automation-1",
    name: "Monitor release",
    rrule: "RRULE:FREQ=MINUTELY;INTERVAL=5",
  });
  assert.equal(getAutomationToolCardDetails({ toolName: "piora_automation", input: { action: "list" } }, undefined), null);
});

test("failed recovery messages offer edit alongside retry, while successful messages do not", () => {
  const message = { role: "user", content: "你好", sendError: "unavailable", recoveryDraft: { value: "你好", images: [], files: [] } };
  const props = { onRetry: async () => {}, onEditFailed: () => {} };
  const html = renderMessage(message, props);
  assert.match(html, /从此处编辑/);
  assert.match(html, /重试/);
  assert.match(html, /unavailable/);
  assert.doesNotMatch(renderMessage({ ...message, sendError: undefined }, props), /从此处编辑/);
});


test("login handoffs render no active or successful confirmation card", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "login-1", toolName: "browser", input: { action: "wait_for_user", purpose: "login", reason: "Sign in to GitHub" } }] };
  const running = renderMessage(message, { sessionId: "550e8400-e29b-41d4-a716-446655440000" });
  assert.doesNotMatch(running, /browser-user-wait|我已完成，继续|Sign in to GitHub/);
  const result = { role: "toolResult", toolCallId: "login-1", content: [], details: { status: "continued", purpose: "login", backend: "desktop" } };
  const complete = renderMessage(message, { toolResults: new Map([["login-1", result]]) });
  assert.doesNotMatch(complete, /browser-user-wait|我已完成，继续/);
  const unsupported = renderMessage(message, { toolResults: new Map([["login-1", {...result, details:{status:"unsupported",backend:"playwright"}}]]) });
  assert.doesNotMatch(unsupported, /<section class="browser-user-wait"|我已完成，继续/);

});

test("write cards distinguish streamed parameters, execution, interruption and a confirmed empty file", () => {
  const message = { role: "assistant", content: [{ type: "toolCall", toolCallId: "write-state", toolName: "write", input: {} }] };
  const preparing = renderMessage(message, { isStreaming: true, toolRunActive: true });
  assert.match(preparing, /准备参数/);
  assert.doesNotMatch(preparing, /\{path\}|0 (?:chars|字符)/);
  const running = renderMessage(message, { isStreaming: false, toolRunActive: true });
  assert.match(running, /运行中/);
  const unfinished = renderMessage(message, { isStreaming: false, toolRunActive: false });
  assert.match(unfinished, /未返回结果/);
  assert.doesNotMatch(unfinished, /is-running|is-ok/);
  const result = { role: "toolResult", toolCallId: "write-state", content: [{ type: "text", text: "Successfully wrote 0 bytes to empty.txt" }] };
  const completed = renderMessage({ ...message, content: [{ ...message.content[0], input: { path: "empty.txt", content: "" } }] }, { toolResults: new Map([["write-state", result]]) });
  assert.match(completed, /empty\.txt/); assert.doesNotMatch(completed, /未完成|准备参数/);
});

test("interrupted assistant messages render durable interruption notices and continue action when tool progress exists", () => {
  const truncated = renderMessage(
    { role: "assistant", model: "m", provider: "p", stopReason: "length", content: [{ type: "text", text: "partial output" }] },
    { isLastMessage: true, onContinueInterrupted: async () => {}, onRetry: async () => {}, retryPrompt: { message: { role: "user", content: "go" } } },
  );
  assert.match(truncated, /data-interruption-kind="output_truncated"/);
  assert.match(truncated, /继续执行（保留已完成步骤）/);
  assert.match(truncated, /从头重试/);

  const emptyFinal = renderMessage(
    { role: "assistant", model: "m", provider: "p", stopReason: "stop", content: [] },
    { isLastMessage: true, onRetry: async () => {}, retryPrompt: { message: { role: "user", content: "go" } } },
  );
  assert.match(emptyFinal, /data-interruption-kind="empty_response"/);
  assert.match(emptyFinal, /模型返回了空回复/);

  const providerErrWithTools = renderMessage(
    { role: "assistant", model: "m", provider: "p", stopReason: "error", errorMessage: "503 upstream failed", content: [] },
    { isLastMessage: true, hasToolProgress: true, onContinueInterrupted: async () => {}, onRetry: async () => {}, retryPrompt: { message: { role: "user", content: "go" } } },
  );
  assert.match(providerErrWithTools, /继续执行（保留已完成步骤）/);
  assert.match(providerErrWithTools, /从头重试/);
});

test("MODEL_IMAGE_UNSUPPORTED failure renders actionable guidance and hides remove-images action for image-only messages", () => {
  const withText = renderMessage(
    {
      role: "user",
      content: [
        { type: "text", text: "请看这张截图" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } },
      ],
      sendError: "The selected model (custom/deepseek-r1) does not support image input.",
      sendErrorCode: "MODEL_IMAGE_UNSUPPORTED",
      sendErrorDetails: { provider: "custom", modelId: "deepseek-r1", modelName: "DeepSeek R1", imageCount: 1 },
      recoveryDraft: { value: "请看这张截图", files: [], images: [{ data: "YWJj", mimeType: "image/png" }] },
    },
    {
      modelList: [{ id: "gpt-4o", name: "GPT-4o", provider: "openai", supportsImages: true }],
      onOpenModels: () => {},
      onSelectModel: async () => true,
      onRetry: async () => {},
      onRetryWithoutImages: async () => {},
    },
  );
  assert.match(withText, /data-image-unsupported-card="true"/);
  assert.match(withText, /去模型配置/);
  assert.match(withText, /切换支持图片的模型/);
  assert.match(withText, /GPT-4o/);
  assert.match(withText, /移除图片继续发送/);
  assert.match(withText, /DeepSeek R1/);
  const withoutDetails = renderMessage({
    role: "user",
    content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }],
    sendError: "The selected model does not support image input.",
    sendErrorCode: "MODEL_IMAGE_UNSUPPORTED",
  });
  assert.match(withoutDetails, /这 1 张图片暂时无法发送/);
  assert.doesNotMatch(withoutDetails, /「模型」/);

  const imageOnly = renderMessage(
    {
      role: "user",
      content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } }],
      sendError: "The selected model (custom/deepseek-r1) does not support image input.",
      sendErrorCode: "MODEL_IMAGE_UNSUPPORTED",
      sendErrorDetails: { provider: "custom", modelId: "deepseek-r1", modelName: "DeepSeek R1", imageCount: 1 },
      recoveryDraft: { value: "", files: [], images: [{ data: "YWJj", mimeType: "image/png" }] },
    },
    {
      modelList: [],
      onOpenModels: () => {},
      onSelectModel: async () => true,
      onRetryWithoutImages: async () => {},
    },
  );
  assert.match(imageOnly, /去模型配置/);
  assert.match(imageOnly, /暂无已启用的视觉模型/);
  assert.doesNotMatch(imageOnly, /移除图片继续发送/);
});
