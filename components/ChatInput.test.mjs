import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  alias: {
    "../settings/SettingsPrimitives.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ImageUnsupportedNotice.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ActionNotice.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ToolPermissionControl.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./MemePicker.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ChatCommandCard.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ReplySuggestionBar.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "../ReplySuggestionBar.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./ChatCommandComposer.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./Workflow.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./WorkflowModePicker.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
    "./GeneratedThemes.module.css": fileURLToPath(new URL("../lib/css-module-test-stub.mjs", import.meta.url)),
  },
});
const {
  ChatInput,
  ModelErrorBanner,
  filterModelOptions,
  getAttachmentFileName,
  getContextRemainingPercent,
  isFolderAttachmentFileAllowed,
  joinSpeechText,
} = await jiti.import("./ChatInput.tsx");
// Import through the same tsconfig alias used by the component so Jiti reuses
// the exact context module instead of creating a second provider instance.
const { ChatCommandQueue } = await jiti.import("./ChatCommandCard.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const globalCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const chatInputSource = [
  readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/shared.ts", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ComposerBanners.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ComposerMenus.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ComposerMetrics.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ModelSettingsMenu.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ModelChoices.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/ComposerFooterControls.tsx", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/useFileMentionAutocomplete.ts", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/usePromptOptimization.ts", import.meta.url), "utf8"),
  readFileSync(new URL("./chat-input/useSendModePopover.ts", import.meta.url), "utf8"),
].join("\n");
const agentSessionSource = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");

test("uses an ordinary cursor for the session information hover", () => {
  assert.match(globalCss, /\.session-stats-trigger\s*\{[^}]*cursor:\s*default/s);
  assert.doesNotMatch(globalCss, /\.session-stats-trigger\s*\{[^}]*cursor:\s*help/s);
});

test("image-only guidance displays its attachment count while waiting in the runtime queue", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ChatCommandQueue, {
    records: [{ commandId: "image-guidance", idempotencyKey: "image-guidance", targetSessionId: "session", acceptedAt: 1, status: "delivered", attachments: 2, preview: "" }],
    pendingMessages: { steering: [""], followUp: [], pendingInputs: [{ id: "pending-image", commandId: "image-guidance", text: "", kind: "steer" }] },
    onPendingAction: async () => {}, actions: {},
  })));
  assert.match(html, /2 个附件/);
  assert.match(html, /title="2 个附件"/);
});

test("renders the upstream model error", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ModelErrorBanner, {
      error: "Invalid models.json schema:\nproviders.custom.models.0.id must not be empty",
    })),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /模型错误/);
  assert.match(html, /providers\.custom\.models\.0\.id must not be empty/);
});

test("does not render an empty model error", () => {
  assert.equal(renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ModelErrorBanner, { error: null }))), "");
});

test("does not render enabledModels scope warnings in the main chat composer", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        modelScopeWarnings: ['No models match pattern "ghost-gateway/*"'],
      }),
    ),
  );

  assert.doesNotMatch(html, /模型范围警告/);
  assert.doesNotMatch(html, /ghost-gateway/);
});

test("keeps the model selector visible when a model error leaves no options", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        modelError: "Invalid models.json schema",
        modelList: [],
        modelNames: {},
      }),
    ),
  );

  assert.match(html, />没有可用模型</);
  assert.match(html, /title="没有可用模型"/);
});

test("uses one composer chip for model and reasoning without a speed setting", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        onThinkingLevelChange() {},
        isStreaming: false,
        model: { provider: "openai", modelId: "gpt-5" },
        modelList: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }],
        thinkingLevel: "high",
      }),
    ),
  );

  assert.match(html, /class="model-settings-trigger-label">GPT-5/);
  assert.match(html, /class="model-settings-trigger-reasoning">高/);
  const modelTrigger = chatInputSource.slice(chatInputSource.indexOf('className={`model-settings-trigger'), chatInputSource.indexOf('{dropdownOpen && dropdownRect'));
  assert.doesNotMatch(modelTrigger, /name="arrowdown"/);
  assert.match(modelTrigger, /title=\{dropdownOpen \? undefined/);
  assert.match(chatInputSource, /createPortal\(/);
  assert.match(chatInputSource, /Math\.min\(320, viewportWidth - 16\)/);
  assert.match(chatInputSource, /className="model-settings-tabs"/);
  assert.match(chatInputSource, /className="model-settings-choice-icon"/);
  assert.match(chatInputSource, /className="model-settings-choice-label"/);
  assert.match(globalCss, /\.model-settings-subview\s*\{[^}]*overflow-y:\s*auto;/s);
  assert.doesNotMatch(globalCss, /\.model-settings-choice\s*>\s*span:not/);
  assert.doesNotMatch(chatInputSource, /chat\.speed|model-settings-speed/);
  assert.doesNotMatch(chatInputSource, /model-settings-submenu|submenuOpensRight/);
});

test("filters model options by name, id, provider and channel name", () => {
  const options = [
    { provider: "ollama", providerName: "本地渠道", modelId: "qwen3:latest", name: "Qwen 3" },
    { provider: "anthropic", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { provider: "openai", modelId: "gpt-5.4", name: "GPT-5.4" },
  ];

  assert.deepEqual(filterModelOptions(options, "QWEN"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "本地渠道"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "ollama"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "claude-sonnet"), [options[1]]);
  assert.deepEqual(filterModelOptions(options, "OpenAI"), [options[2]]);
  assert.equal(filterModelOptions(options, "anthropic/claude").length, 0);
  assert.equal(filterModelOptions(options, "missing").length, 0);
  assert.equal(filterModelOptions(options, "  "), options);
});

test("derives remaining context from live token counts", () => {
  assert.equal(getContextRemainingPercent({ percent: 99, contextWindow: 200_000, tokens: 50_000 }), 75);
  assert.equal(getContextRemainingPercent({ percent: 35, contextWindow: 200_000, tokens: null }), 65);
  assert.equal(getContextRemainingPercent({ percent: 130, contextWindow: 200_000, tokens: null }), 0);
  assert.equal(getContextRemainingPercent({ percent: null, contextWindow: 200_000, tokens: null }), null);
});

test("turns long clipboard text into an editable material instead of filling the textarea", () => {
  assert.match(chatInputSource, /LARGE_PASTE_CHARACTER_THRESHOLD/);
  assert.match(chatInputSource, /pastedText\.length <= LARGE_PASTE_CHARACTER_THRESHOLD/);
  assert.match(chatInputSource, /kind: "paste" as const/);
  assert.match(chatInputSource, /restorePastedFile/);
  assert.match(chatInputSource, /maxHeight: "min\(38vh, 360px, max\(48px, 100dvh - 272px\)\)"/);
});

test("offers a folder picker and keeps useful relative paths", () => {
  assert.equal(getAttachmentFileName({
    name: "index.ts",
    webkitRelativePath: "sample-project/src/index.ts",
  }), "sample-project/src/index.ts");
  assert.equal(getAttachmentFileName({ name: "notes.md" }), "notes.md");
  assert.equal(isFolderAttachmentFileAllowed({
    name: "package.json",
    webkitRelativePath: "sample-project/node_modules/pkg/package.json",
  }), false);
  assert.equal(isFolderAttachmentFileAllowed({
    name: "config",
    webkitRelativePath: "sample-project/.git/config",
  }), false);
  assert.equal(isFolderAttachmentFileAllowed({
    name: "settings.json",
    webkitRelativePath: ".config/settings.json",
  }), true);
  assert.match(chatInputSource, /folderInputRef\.current\.webkitdirectory = true/);
  assert.match(chatInputSource, /folderInputRef\.current\?\.click\(\)/);
  assert.match(chatInputSource, /chat\.attachFolderDescription/);
});

test("inserts dictated text at the caret with locale-aware spacing", () => {
  assert.deepEqual(joinSpeechText("请帮我", " 修复这个问题 ", "谢谢", "zh-CN"), {
    value: "请帮我修复这个问题谢谢",
    selection: 9,
  });
  assert.deepEqual(joinSpeechText("Please", " fix this ", "today", "en-US"), {
    value: "Please fix this today",
    selection: 15,
  });
  assert.deepEqual(joinSpeechText("", " hello ", "", "en-US"), {
    value: "hello",
    selection: 5,
  });
});

test("keeps voice dictation user-controlled and local-only", () => {
  assert.match(chatInputSource, /useLocalDictation/);
  assert.match(chatInputSource, /voiceTranscribing/);
  assert.doesNotMatch(chatInputSource, /webkitSpeechRecognition|SpeechRecognitionConstructor/);
  assert.match(chatInputSource, /aria-pressed=\{voiceListening\}/);
  assert.match(chatInputSource, /stopVoiceInput\(true\);[\s\S]*?resetReplyDraft\(\{ value: "", spans: \[\] \}\)/);
});

test("renders an icon-only send control and dynamic context ring", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "openai", modelId: "gpt-5" },
        modelList: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }],
        contextUsage: { percent: 40, contextWindow: 100_000, tokens: 40_000 },
        sessionStats: {
          sessionId: "session-1",
          sessionName: "Icon migration task",
          userMessages: 3,
          assistantMessages: 2,
          toolCalls: 4,
          toolResults: 4,
          totalMessages: 9,
          tokens: { input: 1_000, output: 500, cacheRead: 250, cacheWrite: 0, total: 1_750 },
          cost: 0.0123,
        },
      }),
    ),
  );

  assert.match(html, /aria-label="发送"/);
  assert.doesNotMatch(html, />Send<\/button>/);
  assert.match(html, /data-context-used="40\.00"/);
  assert.match(html, /stroke-dasharray="40 60"/);
  assert.match(html, /上下文窗口/);
  assert.match(html, /40% 已用/);
  assert.match(html, /已用 40k 个令牌，共 100k/);
  assert.match(html, /包含系统提示词、项目指令、工具定义和对话消息/);
  assert.match(globalCss, /\.context-usage-tooltip-note\s*\{/);
  assert.match(html, /data-model-brand="openai"/);
  assert.doesNotMatch(html, /<button[^>]*data-context-used/);
  const modelButton = html.match(/<button\b[^>]*class="model-settings-trigger"[^>]*>/);
  assert.ok(modelButton);
  assert.match(modelButton[0], /aria-label="选择模型，当前为GPT-5"/);
  assert.match(modelButton[0], /title="GPT-5"/);
  assert.ok(html.indexOf("data-context-used") < modelButton.index);
  assert.match(html, /class="session-stats-tooltip"/);
  assert.match(html, /class="session-stats-tooltip-title">会话信息</);
  assert.doesNotMatch(html, /class="session-stats-tooltip-title">Icon migration task</);
  assert.match(html, /width="18" height="18"[^>]*stroke-width="1\.75"[^>]*><path d="M5 21v-6"/);
  assert.match(html, /消息/);
  assert.match(html, /1,750/);
});

test("renders a reconciled context breakdown when the runtime provides one", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        contextUsage: {
          percent: 52,
          contextWindow: 100_000,
          tokens: 52_000,
          breakdown: {
            systemPrompt: 8_000,
            projectInstructions: 12_000,
            toolDefinitions: 20_000,
            conversationMessages: 1_000,
            otherRuntime: 11_000,
          },
        },
      }),
    ),
  );

  assert.match(html, /上下文分项/);
  assert.match(html, /系统提示词/);
  assert.match(html, /项目指令/);
  assert.match(html, /工具定义/);
  assert.match(html, /对话消息/);
  assert.match(html, /其他运行时/);
  assert.match(html, /分项为本地估算，总数以模型供应商返回为准/);
});

test("uses the model family icon even when the provider is a custom gateway", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "acme-gateway", modelId: "deepseek-v4-flash" },
        modelList: [{ provider: "acme-gateway", id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
      }),
    ),
  );

  assert.match(html, /data-model-brand="deepseek"/);
  assert.doesNotMatch(html, /data-model-brand="custom"/);
});

test("renders an icon-only stop control", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: true,
      }),
    ),
  );

  assert.match(html, /aria-label="停止智能体"/);
  assert.doesNotMatch(html, />Steer</);
  assert.doesNotMatch(html, />Send directly</);
});

test("renders runtime guidance literally in the unified composer queue", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: true,
      queueContent: React.createElement(ChatCommandQueue, { records: [], actions: {}, onRecall() {}, pendingMessages: {
        steering: ['*steer* <b>html</b> @file_name.ts'], followUp: ['line one\n# follow-up'],
      } }),
    })));
  assert.match(html, /aria-label="接下来执行"/);
  assert.match(html, />引导</);
  assert.match(html, />排队</);
  assert.match(html, /aria-label="移回输入框"/);
  assert.match(html, /\*steer\* &lt;b&gt;html&lt;\/b&gt; @file_name.ts/);
  assert.match(html, /line one\n# follow-up/);
  assert.doesNotMatch(html, /<b>html<\/b>|<strong|<h1|composer-queue-tray/);
  assert.ok(html.indexOf('aria-label="接下来执行"') < html.indexOf('chat-composer-surface'));
});

test("keeps an unknown context ring visible before runtime usage is available", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
      }),
    ),
  );

  assert.match(html, /data-context-used="unknown"/);
  assert.match(html, /stroke-dasharray="3 6"/);
});

test("designs prompt optimization as a preview before replacing the draft", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        model: { provider: "openai", modelId: "gpt-5" },
      }),
    ),
  );

  assert.match(html, /aria-label="优化提示词"/);
  assert.match(html, /class="prompt-optimize-button"/);
  assert.match(chatInputSource, /fetch\("\/api\/prompts\/optimize"/);
  assert.match(chatInputSource, /prompt-optimization-review/);
  assert.match(chatInputSource, /chat\.keepOriginalPrompt/);
  assert.match(chatInputSource, /chat\.useOptimizedPrompt/);
  assert.match(
    chatInputSource,
    /className="is-primary"[\s\S]*?onClick=\{\(\) => onUseOptimized\(state\.result!\)\}[\s\S]*?chat\.useOptimizedPrompt/,
  );
  assert.match(
    chatInputSource,
    /onUseOptimized=\{\(result\) => \{[\s\S]*?commitReplyDraft\(\{ value: result, spans: \[\] \}\)/,
  );
});

test("renders compact errors above the input as a wrapping alert", () => {
  const error = "Compaction failed: OpenAI API error (403): <html>request forbidden</html>";
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onCompact() {},
        onDismissCompactError() {},
        isStreaming: false,
        compactError: error,
      }),
    ),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /Compaction failed: OpenAI API error/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
  assert.match(html, /white-space:pre-wrap/);
  assert.match(html, /aria-label="关闭压缩错误提示"/);
  assert.ok(html.indexOf('role="alert"') < html.indexOf("<textarea"));
});

test("does not send text before an attached image finishes loading", () => {
  assert.match(chatInputSource, /const \[isProcessingImages, setIsProcessingImages\] = useState\(false\)/);
  assert.match(chatInputSource, /setIsProcessingImages\(true\)[\s\S]*?pendingImageCountRef\.current <= 0[\s\S]*?setIsProcessingImages\(false\)/);
  assert.match(chatInputSource, /if \(sendDisabled \|\| permissionSaving \|\| \(isStreaming && !onQueueInput\) \|\| isProcessingImages \|\| isPending\(\) \|\| \(isAutoModelSelection && !commandSubmission\)\) return/);
  assert.match(chatInputSource, /const canSend = !sendDisabled && !permissionSaving && !isProcessingImages/);
});

test("new conversations wait only until a default or explicit model resolves", () => {
  assert.match(chatInputSource, /if \(sendDisabled \|\| permissionSaving \|\| \(isStreaming && !onQueueInput\) \|\| isProcessingImages \|\| isPending\(\) \|\| \(isAutoModelSelection && !commandSubmission\)\) return/);
  assert.match(chatInputSource, /const canSend = !sendDisabled && !permissionSaving && !isProcessingImages[\s\S]*?&& !isAutoModelSelection/);
  assert.match(chatInputSource, /const displayModelName = model && !isAutoModelSelection/);
  assert.match(chatInputSource, /const canOptimizePrompt = hasInputText[\s\S]*?&& !isAutoModelSelection/);
  assert.match(chatInputSource, /onThinkingLevelChange && !isAutoModelSelection/);
  assert.match(agentSessionSource, /isAutoModelSelection: isNew && displayModel === null/);
  assert.doesNotMatch(agentSessionSource, /isAutoModelSelection: isNew && newSessionModel === null/);
});

test("a rejected submission restores the optimistically cleared composer", () => {
  assert.match(chatInputSource, /const accepted = isStreaming && onQueueInput \? await onQueueInput\([\s\S]*? : await onSend\(/);
  assert.match(chatInputSource, /if \(accepted === false\) \{ restoreSubmittedDraft\(\); return; \}/);
  assert.match(chatInputSource, /clearSubmittedDraft\(\);[\s\S]*?const accepted =[\s\S]*?await onSend\(/);
  assert.match(chatInputSource, /submit\(\) \{[\s\S]*?submitRef\.current\(\)/);
});

test("compaction uses a quiet progress row and closes the model menu when started", () => {
  assert.match(chatInputSource, /className="model-settings-compaction" role="status" aria-live="polite"/);
  assert.match(chatInputSource, /className="model-settings-compaction-spinner"/);
  assert.match(chatInputSource, /setModelDropdownOpen\(false\);[\s\S]*?onCompact\(\)/);
  assert.doesNotMatch(chatInputSource, /model-settings-row\$\{isCompacting \? " is-danger"/);
});

test("composer queue first paint excludes terminal and unconfirmed submissions", () => {
  const terminal = ["failed", "interrupted", "expired", "completed", "cancelled"].map(status => ({ commandId: status, status, preview: `terminal-${status}`, errorMessage: "old failure" }));
  const renderQueue = records => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ChatCommandQueue, { records, actions: {} })));
  assert.equal(renderQueue(terminal), "");
  const html = renderQueue([...terminal, { commandId: "waiting", status: "queued", preview: "still waiting" }, { commandId: "accepted", status: "accepted", preview: "just accepted" }]);
  assert.equal(html, "", "new queue entries wait for the stabilization interval; browser tests cover their controls");
  assert.doesNotMatch(html, /terminal-|old failure/);
});


test("queue keeps a single row across submission and runtime handoff", () => {
  const record = { commandId: "handoff", status: "dispatching", preview: "handoff-message" };
  const render = (status, pendingMessages) => renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(ChatCommandQueue, { records: [{...record,status}], actions: {}, pendingMessages, onPendingAction: async()=>{} })));
  for (const status of ["accepted", "dispatching"]) {
    const before = render(status, {steering:[],followUp:[],pendingInputs:[]});
    assert.equal(before, "", "admission alone must not render a queue placeholder");
    assert.doesNotMatch(before, /正在保存提交|Saving submission/);
    const after = render(status, {steering:["handoff-message"],followUp:[],pendingInputs:[{id:"runtime-id",commandId:"handoff",text:"handoff-message",kind:"steer"}]});
    assert.equal((after.match(/title="handoff-message"/g)??[]).length, 1, "runtime identity replaces rather than duplicates the placeholder");
  }
  assert.equal(render("delivered", {steering:[],followUp:[],pendingInputs:[]}), "", "delivered journal entries are no longer pending placeholders");
  const legacy = render("delivered", {steering:["handoff-message"],followUp:[],pendingInputs:[{id:"legacy-runtime",text:"handoff-message",kind:"steer"}]});
  assert.equal((legacy.match(/title="handoff-message"/g)??[]).length, 1, "runtime snapshots without source identities must not duplicate delivered records");
  assert.equal(render("completed", {steering:[],followUp:[],pendingInputs:[]}), "");
});

test("renders context usage with skills and runtime breakdown rows", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        contextUsage: {
          percent: 60,
          contextWindow: 100_000,
          tokens: 60_000,
          breakdown: {
            systemPrompt: 6_000,
            projectInstructions: 12_000,
            skills: 4_000,
            addendum: 2_000,
            toolDefinitions: 16_000,
            conversationMessages: 18_000,
            otherRuntime: 2_000,
          },
        },
        promptBudget: {
          enabled: true,
          projectContext: { totalFiles: 2, truncatedFiles: [{ path: "AGENTS.md", originalChars: 30_000, keptChars: 12_000 }], omittedFiles: [], originalChars: 30_000, keptChars: 12_000 },
          skills: { totalSkills: 40, visibleSkills: 40, truncatedDescriptions: ["s1"], omittedFromPrompt: ["s31"], originalChars: 10_000, keptChars: 5_000 },
          truncated: true,
          warnings: [
            { kind: "project_context_truncated", truncatedFiles: 1, omittedFiles: 0, originalChars: 30_000, keptChars: 12_000 },
            { kind: "skills_truncated", truncatedDescriptions: 1, omittedSkills: 1, totalVisibleSkills: 40 },
          ],
          fingerprint: "test-budget-fp-1",
        },
      }),
    ),
  );
  assert.match(html, /技能列表/);
  assert.match(html, /运行时附加说明/);
  assert.match(html, /data-context-used="60\.00"/);
  assert.doesNotMatch(html, /data-prompt-budget-hint|技能列表过长|AGENTS\.md 项目指令过长/);
});

test("renders ImageUnsupportedComposerWarning guidance cleanly", async () => {
  const { ImageUnsupportedComposerWarning } = await jiti.import("./chat-input/ImageUnsupportedNotice.tsx");
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ImageUnsupportedComposerWarning, {
        currentModel: { provider: "custom", modelId: "deepseek-r1", name: "DeepSeek R1", supportsImages: false },
        modelOptions: [{ provider: "openai", modelId: "gpt-5", name: "GPT-5", supportsImages: true }],
        onOpenModels() {},
        onSelectModel() {},
        onClearImages() {},
      }),
    ),
  );
  assert.match(html, /DeepSeek R1/);
  assert.match(html, /去模型配置/);
  assert.match(html, /移除图片/);
});

test("ModelChoices collapses all provider groups by default while marking the active provider", async () => {
  const { ModelChoices } = await jiti.import("./chat-input/ModelChoices.tsx");
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelChoices, {
        groups: [
          { provider: "deepseek", options: [{ provider: "deepseek", modelId: "deepseek-r1", name: "DeepSeek R1" }] },
          { provider: "openai", options: [{ provider: "openai", modelId: "gpt-5", name: "GPT-5" }] },
        ],
        model: { provider: "deepseek", modelId: "deepseek-r1" },
        showFilter: true,
        filter: "",
        onFilterChange() {},
        onSelectModel() {},
      }),
    ),
  );
  assert.equal((html.match(/aria-expanded="false"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /aria-expanded="true"/);
  assert.doesNotMatch(html, /role="menuitemradio"/);
  assert.match(html, /aria-current="true"[^>]*aria-expanded="false"[^>]*title="deepseek"/);
});
