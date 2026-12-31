import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";

const { NestedToolCallsStore } = await createJiti(import.meta.url).import("../lib/nested-tool-calls.ts");
const { buildLocalFilePrompt } = await createJiti(import.meta.url).import("../lib/file-attachments.ts");
const { normalizeToolCalls } = await createJiti(import.meta.url).import("../lib/normalize.ts");
const { replaceFailedPromptMessage } = await createJiti(import.meta.url).import("../lib/prompt-recovery.ts");
const { chatHistoryUrl, isSessionChatHistory, readChatHistorySnapshot } = await createJiti(import.meta.url).import("../lib/chat-history-client.ts");
const { createChatCommandCatalog, persistentChatInputOptions } = await createJiti(import.meta.url).import("../lib/chat-command-input.ts");
const { resolveSlashCommandCatalog } = await createJiti(import.meta.url).import("../lib/commands.ts");
const { PromptErrorNotices } = await createJiti(import.meta.url).import("../lib/prompt-error-notices.ts");
const { getAssistantErrorMessage } = await createJiti(import.meta.url).import("../lib/message-display.ts");
const { formatModelFallback, readModelFallback } = await createJiti(import.meta.url).import("../lib/model-change-notices.ts");
const { interruptionFromCommandState } = await createJiti(import.meta.url).import("../lib/prompt-interruption.ts");
const { classifyWorkflowLoadException, parseWorkflowLoadResponseError } = await createJiti(import.meta.url).import("../lib/workflow-client-error.ts");
const { clearWorkflowSnapshotCache, mergeWorkflowSnapshot } = await createJiti(import.meta.url).import("../lib/workflow/client-cache.ts");
const {
  EventStreamConnectionError: RealEventStreamConnectionError,
  observeEventStreamNonBlocking,
  shouldRetryEventStreamHandshake,
} = await createJiti(import.meta.url).import("./session/event-stream-connection.ts");

const source = (await readFile(new URL("./useAgentSession.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const commandSource = (await readFile(new URL("./useChatCommandOperations.ts", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const inlineWorkflowCallback = source.slice(
  source.indexOf("  const applyInlineWorkflow = useCallback"),
  source.indexOf("  const viewMountedRef = useRef"),
);

function historyHarness(overrides = {}) {
  const callbacks = source.slice(source.indexOf("  const switchHistoryBranch = useCallback"), source.indexOf("  const handleModelChange = useCallback"));
  const events = [];
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 },
    editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [],
    useCallback: callback => callback, sessionIdRef: { current: "session" }, agentRunningRef: { current: false }, bashRunningRef: { current: false }, isCompacting: false,
    t: key => key, sendAgentCommand: async (_id, command) => { events.push(command.type); return command.type === "fork" ? { newSessionId: "new-session" } : {}; },
    loadContext: async () => { events.push("context"); return true; }, setActiveLeafId: id => events.push(`leaf:${id}`),
    notifySessionHistoryChanged: id => events.push(`preview:${id}`),
    setDraft: (id, draft) => events.push({ id, draft }), onSessionForked: id => events.push(`open:${id}`), ...overrides,
  };
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return { ...new Function("env", `with(env) { ${js}; return { switchHistoryBranch, forkHistoryQuestion }; }`)(env), events };
}

test("history switches only after success and preserves the preview on cancellation or load failure", async () => {
  const success = historyHarness();
  assert.equal(await success.switchHistoryBranch("leaf"), true);
  assert.deepEqual(success.events, ["navigate_tree", "context", "leaf:leaf", "preview:session"]);
  const cancelled = historyHarness({ sendAgentCommand: async () => ({ cancelled: true }) });
  assert.equal(await cancelled.switchHistoryBranch("leaf"), false);
  assert.deepEqual(cancelled.events, []);
  const failed = historyHarness({ loadContext: async () => false });
  await assert.rejects(failed.switchHistoryBranch("leaf"), /history.loadError/);
  assert.deepEqual(failed.events, ["navigate_tree"]);
});

test("history fork seeds the original question and attachments without sending; busy sessions cannot fork", async () => {
  const draft = { value: "检查图片", images: [{ data: "YWJj", mimeType: "image/png" }], files: [{ name: "note.txt", text: "备注", size: 6 }] };
  const fork = historyHarness();
  assert.equal(await fork.forkHistoryQuestion("question", draft), true);
  assert.deepEqual(fork.events, ["fork", { id: "new-session", draft }, "open:new-session"]);
  const busy = historyHarness({ agentRunningRef: { current: true } });
  await assert.rejects(busy.forkHistoryQuestion("question", draft), /history.busy/);
  assert.deepEqual(busy.events, []);
});

test("command catalog requests cannot overwrite a switched session or a newer catalog", async () => {
  const callbacks = source.slice(source.indexOf("  const loadSlashCommands = useCallback"), source.indexOf("  const closeEvents = useCallback"));
  const pending = [];
  const env = {
    editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [],
    useCallback: callback => callback, ensureNewSession: async () => "old", sessionIdRef: { current: "old" },
    commandCatalogLoadRef: { current: 0 }, commandCatalogRef: { current: null }, commandCatalogErrorRef: { current: null },
    setSlashCommands(value) { env.commands = value; }, setCommandCatalog(value) { env.catalog = value; },
    setSlashCommandsError(value) { env.error = value; }, setSlashCommandsLoading(value) { env.loading = value; },
    sendAgentCommand: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    resolveSlashCommandCatalog,
  };
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const load = new Function("env", `with(env) { ${js}; return loadSlashCommands; }`)(env);
  const old = load();
  env.sessionIdRef.current = "new";
  const fresh = load();
  const emptyCatalog = createChatCommandCatalog([]);
  const addedSkill = { name: "skill:xiaoyi-env", source: "skill" };
  pending[1].resolve({ commands: [addedSkill], catalog: { ...emptyCatalog, revision: "new" } });
  await fresh;
  pending[0].resolve({ commands: [{ name: "old-command", source: "extension" }], catalog: { ...emptyCatalog, revision: "old" } });
  await old;
  assert.equal(env.catalog.revision, "new");
  assert.deepEqual(env.commands, [addedSkill]);
  assert.equal(env.catalog.commands.find(command => command.name === addedSkill.name)?.source, "skill");
  const staleFailure = load();
  const newest = load();
  pending[3].resolve({ commands: [addedSkill], catalog: { ...emptyCatalog, revision: "newest" } });
  await newest;
  pending[2].reject(new Error("old request failed"));
  await staleFailure;
  assert.equal(env.catalog.revision, "newest");
  assert.equal(env.error, null);
  assert.equal(env.loading, false);

  // Subsequent reload failure preserves previously loaded commands and surfaces the error.
  const previousCatalog = env.catalog;
  const failing = load();
  pending[4].reject(new Error("rpc unavailable"));
  await failing;
  assert.deepEqual(env.commands, [addedSkill]);
  assert.equal(env.catalog, previousCatalog);
  assert.equal(env.error, "rpc unavailable");
  assert.equal(env.loading, false);

  // New-session creation failure surfaces error and clears loading instead of throwing silently.
  env.sessionIdRef.current = null;
  env.ensureNewSession = async () => { throw new Error("cwd unavailable"); };
  await load();
  assert.equal(env.error, "cwd unavailable");
  assert.equal(env.loading, false);
});

function sendHarness(overrides = {}) {
  const send = source.slice(source.indexOf("  const handleSend = useCallback"), source.indexOf("  const handleWorkflowAction = useCallback"));
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 }, buildLocalFilePrompt, useCallback: (callback) => callback, isNew: false, newSessionCwd: null, session: { id: "session" }, crypto: { randomUUID },
    t: (key) => key, userMessageKey: JSON.stringify, dispatch() {}, promoteNewSession() {}, addNotice() {}, closeEvents() {},
    ensureNewSession: async () => "session", ensureEventsConnected: async () => {}, waitForPromptSettlement() {},
    observeEventStreamNonBlocking,
    uploadPromptMaterialFiles: async () => [], AgentCommandError: class extends Error {}, EventStreamConnectionError: RealEventStreamConnectionError,
    savePendingPrompt: async (record) => { env.saved = structuredClone(record); }, sendAgentCommand: async () => {},
    submitChatCommand: async () => { throw new Error("Unexpected command submission in ordinary prompt test"); },
    persistentChatInputOptions, replaceFailedPromptMessage, workflowEnabled: true, workflowReady: true, locale: "zh-CN",
    classifyWorkflowLoadException, parseWorkflowLoadResponseError,
  };
  for (const name of new Set(send.match(/\b\w+Ref\b/g))) env[name] = { current: null };
  for (const name of new Set(send.match(/\bset[A-Z]\w+(?=\()/g))) env[name] = () => {};
  env.promptRunIdRef.current = 0;
  env.viewMountedRef.current = true;
  env.failedPromptErrorsRef.current = new Map();
  env.sessionIdRef.current = "session";
  env.promptSettlementByRunRef.current = new Map(); env.promptSettlementPollByRunRef.current = new Map();
  env.entryIds = [];
  env.messages = [];
  env.setMessages = (update) => { env.messages = typeof update === "function" ? update(env.messages) : update; };
  Object.assign(env, overrides);
  const js = ts.transpileModule(send, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const run = new Function("env", `with(env) { ${js}; return handleSend; }`)(env);
  return { env, run };
}

test("prompt submissions snapshot UI language without altering text or durable drafts", async () => {
  for (const [locale, inputMode, type] of [["zh-CN", undefined, "prompt"], ["en", "text", "submit_input"]]) {
    const sent = [];
    const { env, run } = sendHarness({ locale, sendAgentCommand: async (_sid, command) => sent.push(command) });
    const text = locale === "zh-CN" ? "Run the checks" : "执行检查";
    assert.equal(await run(text, undefined, undefined, undefined, undefined, { inputMode }), true);
    assert.equal(sent[0].type, type);
    assert.equal(sent[0].uiLocale, locale);
    assert.equal(sent[0].message, text);
    assert.equal(env.saved.draft.value, text);
  }
});

test("sending while reading an old message keeps the full transcript and uses the latest recovery anchor", async () => {
  const oldUser = { role: "user", content: "older" };
  const latestUser = { role: "user", content: "latest question" };
  const latestReply = { role: "assistant", content: [{ type: "text", text: "latest reply" }] };
  const messages = [oldUser, latestUser, latestReply];
  const { env, run } = sendHarness({
    entryIds: ["searched-entry", "nearby-user", "latest-entry"], messages,
  });
  assert.equal(await run("continue"), true);
  assert.equal(env.saved.branchAnchorId, "latest-entry");
  assert.deepEqual(env.messages.slice(0, 3), messages);
  assert.equal(env.messages.at(-1).content, "continue");
});

test("actual send callback commits recovery before network and keeps input after stop during acknowledgement", async () => {
  let acknowledge;
  let requestStarted;
  const started = new Promise((resolve) => { requestStarted = resolve; });
  const { env, run } = sendHarness({ sendAgentCommand: async (_sid, command) => {
    assert.equal(command.idempotencyKey, env.saved.id);
    assert.equal(env.saved.draft.value, "long original\n".repeat(5000));
    requestStarted(); await new Promise((resolve) => { acknowledge = resolve; });
  } });
  const sending = run("long original\n".repeat(5000), [{ data: "YWJj", mimeType: "image/png" }], [{ name: "file", text: "full attachment", size: 15 }]);
  await started;
  env.cancelledPromptRunIdRef.current = env.promptRunIdRef.current;
  acknowledge();
  assert.equal(await sending, false, "composer must not clear after a late acknowledgement");
  assert.equal(env.messages.length, 1);
  assert.equal(env.saved.draft.files[0].text, "full attachment");
  assert.equal(env.saved.draft.images[0].data, "YWJj");
});

test("actual send callback never starts the network when its durable recovery commit fails", async () => {
  let requested = false;
  const { env, run } = sendHarness({ savePendingPrompt: async () => { throw new Error("quota exceeded"); }, sendAgentCommand: async () => { requested = true; } });
  assert.equal(await run("retain me"), false);
  assert.equal(requested, false);
  assert.equal(env.messages[0].content, "retain me");
  assert.equal(env.messages[0].sendError, "quota exceeded");
});

test("resumed queue text uses durable prompt submission without reinterpreting a leading bang as a shell command", async () => {
  const commands = [];
  const { env, run } = sendHarness({ sendAgentCommand: async (_sid, command) => { commands.push(command); } });
  assert.equal(await run("!This is guidance, not a shell command", undefined, undefined, undefined, undefined, undefined, "queue-handoff"), true);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].type, "prompt");
  assert.equal(commands[0].idempotencyKey, env.saved.id);
  assert.equal(env.saved.id, "queue-handoff", "a retried handoff uses the same durable submission identity");
  assert.equal(env.saved.draft.value, commands[0].message);
});

test("direct shell shortcuts reject selected Plan and Goal without losing the draft or starting a command", async () => {
  for (const mode of ["plan", "goal"]) for (const prefix of ["!", "!!"]) {
    const notices = [];
    const { env, run } = sendHarness({
      fetch: async () => { throw new Error("Explicit mode must not require a read"); },
      executeBashRef: { current: async () => { throw new Error("Shell must not run"); } },
      addNotice: notice => notices.push(notice),
    });
    let durable = false;
    assert.equal(await run(`${prefix} echo test`, undefined, undefined, () => { durable = true; }, undefined, { workflow: { mode, turnBudget: 5 } }), false);
    assert.equal(durable, false);
    assert.equal(env.saved, undefined);
    assert.deepEqual(notices, [{ type: "error", message: "workflow.shellRequiresAgent" }]);
  }
});

test("laboratory readiness protects restored drafts and confirmed disable sends ordinary Agent", async () => {
  const blocked = sendHarness({ workflowReady: false, workflowEnabled: false, sendAgentCommand: async () => { throw new Error("Settings are not confirmed"); } });
  assert.equal(await blocked.run("restored plan", undefined, undefined, undefined, undefined, { workflow: { mode: "plan" } }), false);
  assert.equal(blocked.env.saved, undefined);
  const commands = [];
  const disabled = sendHarness({ workflowEnabled: false, sendAgentCommand: async (_sid, command) => commands.push(command) });
  assert.equal(await disabled.run("continue this as Agent", undefined, undefined, undefined, undefined, { workflow: { mode: "goal", turnBudget: 5 } }), true);
  assert.deepEqual(commands[0].workflow, { mode: "agent" });
  assert.deepEqual(disabled.env.saved.draft.commandInput.workflow, { mode: "agent" });
  const extension = sendHarness({ workflowEnabled: false, submitChatCommand: async (_text, _images, _files, _durable, options) => { assert.equal(options.workflow.mode, "agent"); return true; } });
  assert.equal(await extension.run("/third-party", undefined, undefined, undefined, undefined, { workflow: { mode: "plan" } }), true);
});

test("shell shortcuts without new options honor restored workflow mode and fail closed on read errors", async () => {
  for (const mode of ["plan", "goal"]) {
    const { run } = sendHarness({
      fetch: async url => { assert.equal(url, "/api/agent/session/workflow"); return { ok: true, json: async () => ({ sessionId: "session", mode }) }; },
      executeBashRef: { current: async () => { throw new Error("Restored workflow must block shell"); } },
    });
    assert.equal(await run("!! echo restored"), false);
  }
  const failed = sendHarness({ fetch: async () => { throw new Error("offline"); }, executeBashRef: { current: async () => { throw new Error("No mode proof"); } } });
  assert.equal(await failed.run("! echo offline"), false);
});

test("Agent shell shortcuts remain available and a delayed workflow read cannot execute in another chat", async () => {
  const calls = [];
  const existing = sendHarness({
    fetch: async () => ({ ok: true, json: async () => ({ sessionId: "session", mode: "agent" }) }),
    executeBashRef: { current: async (...args) => calls.push(args) },
  });
  assert.equal(await existing.run("!! echo current"), true);
  assert.equal(await existing.run("! echo selected", undefined, undefined, undefined, undefined, { workflow: { mode: "agent" } }), true);
  assert.deepEqual(calls, [["echo current", true, undefined], ["echo selected", false, { mode: "agent" }]]);
  let release;
  const late = sendHarness({
    fetch: () => new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ sessionId: "session", mode: "agent" }) }); }),
    executeBashRef: { current: async () => { throw new Error("Old chat read must not execute"); } },
  });
  const pending = late.run("! echo old");
  late.env.sessionIdRef.current = "another-session";
  release();
  assert.equal(await pending, false);
  let rejectRead;
  const staleNotices = [];
  const staleFailure = sendHarness({
    fetch: () => new Promise((_resolve, reject) => { rejectRead = reject; }),
    addNotice: notice => staleNotices.push(notice),
  });
  const staleSend = staleFailure.run("! echo stale");
  staleFailure.env.sessionIdRef.current = "another-session";
  rejectRead(new Error("old session offline"));
  assert.equal(await staleSend, false);
  assert.deepEqual(staleNotices, [], "a failed old-session mode check must not add a notice to the current chat");
  const fresh = sendHarness({ sessionIdRef: { current: null }, executeBashRef: { current: async (...args) => calls.push(args) } });
  assert.equal(await fresh.run("! echo new"), true);
  assert.deepEqual(calls.at(-1), ["echo new", false, undefined]);
});

test("shell dispatch carries an explicit Agent selection to the server before executing", async () => {
  const callback = source.slice(source.indexOf("  const executeBash = useCallback"), source.indexOf("  const handleAbort = useCallback"));
  const commands = [];
  const env = {
    useCallback: value => value, agentRunningRef: { current: false }, bashRunningRef: { current: false }, executeBashRef: {},
    viewMountedRef: { current: true }, observeEventStreamNonBlocking,
    sessionIdRef: { current: "session" }, session: { id: "session" }, activityClockRef: {}, opts: {},
    setStatusClock() {}, setPendingBash() {}, setBashRunning() {}, ensureNewSession() {},
    ensureEventsConnected: async () => {}, sendAgentCommand: async (sid, command) => commands.push({ sid, command }),
    loadSession: async () => {}, promoteNewSession() {}, addNotice() {}, closeEvents() {},
  };
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const run = new Function("env", `with(env) { ${js}; return executeBash; }`)(env);
  await run("echo selected", true, { mode: "agent" });
  await run("echo restored", false);
  env.ensureEventsConnected = async () => { throw new RealEventStreamConnectionError("closed", "transport_error"); };
  await run("echo fallback", false);
  assert.deepEqual(commands, [
    { sid: "session", command: { type: "bash", command: "echo selected", excludeFromContext: true, workflow: { mode: "agent" } } },
    { sid: "session", command: { type: "bash", command: "echo restored", excludeFromContext: false } },
    { sid: "session", command: { type: "bash", command: "echo fallback", excludeFromContext: false } },
  ]);
});

test("literal slash handoffs keep one identity and retries do not retain that identity", async () => {
  const commands = [];
  const { env, run } = sendHarness({ sendAgentCommand: async (_sid, command) => { commands.push(command); } });
  assert.equal(await run("/reload", undefined, undefined, undefined, undefined, { inputMode: "text", submissionId: "landing-id" }), true);
  assert.equal(env.saved.id, "landing-id");
  assert.deepEqual(env.saved.draft.commandInput, { inputMode: "text" });
  assert.equal(commands[0].type, "submit_input");
  assert.equal(commands[0].inputMode, "text");
});

test("resumed SDK slash guidance stays literal rather than becoming a fresh command", async () => {
  const commands = [];
  const { env, run } = sendHarness({ sendAgentCommand: async (_sid, command) => { commands.push(command); } });
  assert.equal(await run("/reload", undefined, undefined, undefined, undefined, undefined, "queue-slash-id"), true);
  assert.equal(env.saved.id, "queue-slash-id");
  assert.equal(commands[0].type, "submit_input");
  assert.equal(commands[0].inputMode, "text");
});

function abortHarness(overrides = {}) {
  const handler = source.slice(source.indexOf("  const handleAbort = useCallback"), source.indexOf("  const handleDeleteMessage = useCallback"));
  const calls = [];
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 },
    editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [],
    useCallback: callback => callback, t: key => key, addNotice: notice => calls.push(notice), crypto: { randomUUID },
    normalizeQueuedMessages: queue => ({ steering: queue?.steering ?? [], followUp: queue?.followUp ?? [] }),
    sendAgentCommand: async () => ({ queuedMessages: { id: "queue-handoff", steering: ["correct this", "correct this"], followUp: ["then verify"] } }),
    opts: { chatInputRef: { current: { prependText: (text, ids) => calls.push(["restore", text, ids]) } } },
    getDraft: () => ({ value: "new draft", images: [], files: [{ name: "keep.txt", text: "attachment", size: 10 }] }),
    setDraft: (sid, draft) => calls.push(["draft", sid, draft]),
    finishPromptWithoutStream: () => { calls.push("finish"); env.agentRunningRef.current = false; return new Promise(() => {}); },
    handleSend: async (text, ...args) => { assert.equal(env.agentRunningRef.current, false); calls.push(["send", text, args.at(-1)]); env.promptRunIdRef.current += 1; return true; },
  };
  for (const name of new Set(handler.match(/\b\w+Ref\b/g))) {
    if (name !== "chatInputRef") env[name] = { current: null };
  }
  for (const name of new Set(handler.match(/\bset[A-Z]\w+(?=\()/g))) {
    if (!(name in env)) env[name] = () => {};
  }
  env.sessionIdRef.current = "session";
  env.promptRunIdRef.current = 1;
  env.agentRunningRef.current = true;
  Object.assign(env, overrides);
  const js = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return { env, calls, run: new Function("env", `with(env){${js};return handleAbort;}`)(env) };
}

test("stop never resubmits queued input or changes drafts, including repeated stops and session switches", async () => {
  const stopped = abortHarness();
  await stopped.run();
  assert.deepEqual(stopped.calls, ["finish"]);
  stopped.env.agentRunningRef.current = true;
  await stopped.run();
  assert.deepEqual(stopped.calls, ["finish", "finish"]);
  const delivered = abortHarness({ sendAgentCommand: async () => ({ accepted: true }) });
  await delivered.run();
  assert.deepEqual(delivered.calls, ["finish"]);
  let reply;
  let stops = 0;
  const pending = abortHarness({ sendAgentCommand: async () => { stops++; return new Promise(resolve => { reply = resolve; }); } });
  const stopping = pending.run();
  await pending.run();
  assert.equal(stops, 1);
  pending.env.sessionIdRef.current = "other-session";
  pending.env.promptRunIdRef.current++;
  reply({ queuedMessages: { id: "queue-once", steering: ["same", "same"] } });
  await stopping;
  assert.deepEqual(pending.calls, [], "late stop replies cannot edit either session's composer or start a run");
});

test("the unified stop cancels a pure background child through the parent without finishing a foreground prompt", async () => {
  const commands = [];
  const background = abortHarness({ agentRunningRef: { current: false }, backgroundSubagentsRef: { current: true },
    sendAgentCommand: async (id, command) => { commands.push({ id, command }); } });
  await background.run();
  assert.deepEqual(commands, [{ id: "session", command: { type: "abort" } }]);
  assert.deepEqual(background.calls, []);
});

test("stop falls back to aborting the live run when the tracked submission has already completed", async () => {
  const commands = [];
  const stale = abortHarness({
    promptSubmissionRef: { current: { runId: 1, sid: "session", idempotencyKey: "old-key", pending: false, commandId: "cmd_11111111-1111-4111-8111-111111111111" } },
    serverPromptRef: { current: { sid: "session", id: "live-server-run" } },
    sendAgentCommand: async (id, command) => {
      commands.push({ id, command });
      if (command.type === "cancel_prompt_submission") return { accepted: true, status: "completed", commandId: command.promptCommandId };
      return { accepted: true };
    },
  });
  await stale.run();
  assert.deepEqual(commands, [
    { id: "session", command: { type: "cancel_prompt_submission", idempotencyKey: "old-key", promptCommandId: "cmd_11111111-1111-4111-8111-111111111111" } },
    { id: "session", command: { type: "abort", runId: "live-server-run" } },
  ]);
  assert.deepEqual(stale.calls, ["finish"]);
});

test("retry lineage is durable before the replacement prompt is admitted", async () => {
  let acknowledged;
  const { env, run } = sendHarness();
  assert.equal(await run("retry contents", undefined, undefined, id => { acknowledged = id; }, ["failed-send"]), true);
  assert.equal(acknowledged, env.saved.id);
  assert.deepEqual(env.saved.draft.retryOfPromptIds, ["failed-send"]);
  assert.notEqual(env.saved.id, "failed-send", "a retry remains a new idempotent send");
});

test("composer acknowledgement follows durable storage but precedes slow network setup", async () => {
  let commit, connect;
  let durable = false;
  const order = [];
  const { run } = sendHarness({
    savePendingPrompt: () => new Promise((resolve) => { commit = () => { order.push("stored"); resolve(); }; }),
    ensureEventsConnected: () => new Promise((resolve) => { order.push("connecting"); connect = resolve; }),
    sendAgentCommand: async () => { order.push("sent"); },
  });
  const sending = run("original", undefined, undefined, () => { durable = true; order.push("clear"); });
  assert.equal(durable, false);
  commit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(durable, true);
  assert.deepEqual(order, ["stored", "clear", "connecting"]);
  connect(); assert.equal(await sending, true);
});

test("closes the session event stream only after prompt settlement or a pre-prompt failure", () => {
  const finishSource = source.slice(
    source.indexOf("const finishPromptWithoutStream"),
    source.indexOf("const waitForPromptSettlement"),
  );
  const agentEndSource = source.slice(
    source.indexOf('case "agent_end"'),
    source.indexOf('case "prompt_done"'),
  );
  const sendSource = source.slice(
    source.indexOf("  const handleSend = useCallback"),
    source.indexOf("  const executeBash = useCallback"),
  );

  assert.match(finishSource, /closeEvents\(\)/);
  assert.match(finishSource, /promptSettlementByRunRef\.current\.get\(runId\)/);
  assert.match(finishSource, /loadSession\(sid, false, true\)/);
  assert.doesNotMatch(agentEndSource, /closeEvents\(\)/);
  assert.doesNotMatch(agentEndSource, /loadSession\(/);
  assert.doesNotMatch(agentEndSource, /fetch\(/);
  assert.match(agentEndSource, /Keep the stream open until prompt_done/);
  assert.match(sendSource, /e instanceof AgentCommandError && e\.status >= 400 && e\.status < 500/);
  assert.match(sendSource, /if \(promptRequestStarted && sentSessionId && !definitivelyRejected\) \{[\s\S]*?waitForPromptSettlement/);
  assert.match(sendSource, /if \(promptRequestStarted && sentSessionId && !definitivelyRejected\) \{[\s\S]*?return false;[\s\S]*?\}[\s\S]*?closeEvents\(\)/);
});

function promptSettlementHarness() {
  const commandGuard = source.indexOf("  const isPromptCommandSettled = useCallback");
  const settlement = source.slice(commandGuard < 0 ? source.indexOf("  const finishPromptWithoutStream = useCallback") : commandGuard, source.indexOf("  const waitForBashSettlement = useCallback"));
  const reconciliation = source.slice(source.indexOf("  const reconcileAgentState = useCallback"), source.indexOf("  // Recovery net for missed SSE events"));
  const callbacks = `${settlement}\n${reconciliation}`;
  const calls = [], delays = [];
  let now = 0;
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 },
    editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [],
    useCallback: callback => callback, AbortController, AbortSignal, Date: { now: () => now },
    PROMPT_SETTLE_INITIAL_DELAY_MS: 800, PROMPT_SETTLE_POLL_MS: 600, PROMPT_SETTLE_MAX_MS: 20000,
    delay: ms => new Promise(resolve => delays.push({ ms, resolve })),
    closeEvents: () => calls.push(["close"]), loadSession: async sid => calls.push(["load", sid]),
    dispatch() {}, restoreStatusClock() {}, selectionFromSystemPromptBinding: () => null,
    interruptionFromCommandState,
    acceptToolPermission: permission => calls.push(["permission", permission]),
    normalizeQueuedMessages: queue => ({ steering: queue?.steering ?? [], followUp: queue?.followUp ?? [] }),
    onAgentEnd() {}, response: { running: true, state: { runtime: "running", isStreaming: false, isPromptRunning: false, isCompacting: false } },
  };
  for (const name of new Set(callbacks.match(/\b\w+Ref\b/g))) env[name] = { current: null };
  for (const name of new Set(callbacks.match(/\bset[A-Z]\w+(?=\()/g))) env[name] = () => {};
  env.sessionIdRef.current = "session-a"; env.promptRunIdRef.current = 1; env.agentRunningRef.current = true;
  env.phaseEventRevisionRef.current = 0; env.suppressCompletionNotificationRef.current = true;
  env.promptSettlementByRunRef.current = new Map(); env.promptSettlementPollByRunRef.current = new Map();
  env.fetch = async () => ({ ok: true, json: async () => env.response });
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const actual = new Function("env", `with(env) { ${js}; return { reconcileAgentState, waitForPromptSettlement, finishPromptWithoutStream }; }`)(env);
  return { env, calls, ...actual, advanceDelay: async () => {
    assert.ok(delays.length, "the actual settlement callback must request its next delay");
    const next = delays.shift(); now += next.ms; next.resolve();
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test("reconciliation keeps SSE open while server runtime is running after the model ends, then closes once at idle", async () => {
  const h = promptSettlementHarness();
  await h.reconcileAgentState("session-a");
  assert.deepEqual(h.calls, [], "server prompt cleanup is still running even though all model flags are false");
  assert.equal(h.env.agentRunningRef.current, true);
  h.env.response.state.runtime = "idle";
  await h.reconcileAgentState("session-a");
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
  await h.reconcileAgentState("session-a");
  assert.equal(h.calls.length, 2, "the same idle run must settle only once");
});

test("prompt settlement polling keeps SSE open while server runtime is running after the model ends", async () => {
  const h = promptSettlementHarness();
  const pending = h.waitForPromptSettlement("session-a");
  await h.advanceDelay();
  assert.deepEqual(h.calls, [], "prompt_done polling cannot close a still-running server cleanup");
  assert.equal(h.env.agentRunningRef.current, true);
  h.env.response.state.runtime = "idle";
  await h.advanceDelay(); await pending;
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
  assert.equal(h.env.promptSettlementPollByRunRef.current.size, 0);
});

test("old reconciliation responses cannot close a new prompt run", async () => {
  const h = promptSettlementHarness();
  let respond;
  h.env.fetch = () => new Promise(resolve => { respond = resolve; });
  const old = h.reconcileAgentState("session-a");
  h.env.promptRunIdRef.current = 2;
  respond({ ok: true, json: async () => ({ running: true, state: { runtime: "idle" } }) });
  await old;
  assert.deepEqual(h.calls, []); assert.equal(h.env.agentRunningRef.current, true);
  h.env.fetch = async () => ({ ok: true, json: async () => ({ running: true, state: { runtime: "idle" } }) });
  await h.reconcileAgentState("session-a");
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
});

test("old prompt settlement responses cannot close a new prompt run", async () => {
  const h = promptSettlementHarness();
  let respond;
  h.env.fetch = () => new Promise(resolve => { respond = resolve; });
  const old = h.waitForPromptSettlement("session-a");
  await h.advanceDelay();
  h.env.promptRunIdRef.current = 2;
  respond({ ok: true, json: async () => ({ running: true, state: { runtime: "idle" } }) });
  await old;
  assert.deepEqual(h.calls, []); assert.equal(h.env.agentRunningRef.current, true);
  assert.equal(h.env.promptSettlementPollByRunRef.current.size, 0);
});

function sessionMountHarness(response) {
  const h = promptSettlementHarness();
  const mountEnd = "}, [sessionLoadAttempt]);";
  const mount = source.slice(source.indexOf("  // Load session on mount"), source.indexOf(mountEnd) + mountEnd.length);
  for (const name of new Set(mount.match(/\b\w+Ref\b/g))) {
    if (!(name in h.env)) h.env[name] = { current: null };
  }
  for (const name of new Set(mount.match(/\bset[A-Z]\w+(?=\()/g))) {
    if (!(name in h.env)) h.env[name] = () => {};
  }
  h.env.agentRunningRef.current = false;
  Object.assign(h.env, {
    session: { id: "session-a" }, initialSessionData: null, initiallyRunning: false, sessionLoadAttempt: 0, response,
    useEffect: callback => { h.cleanup = callback(); }, cancelPendingSessionPrefetch() {},
    connectEvents: async sid => h.calls.push(["connect", sid]),
    loadSession: async (sid, _showLoading, _includeState, _session, observeRuntime) => {
      h.calls.push(["load", sid]);
      observeRuntime?.(h.env.response);
      return h.env.response;
    },
  });
  const js = ts.transpileModule(mount, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  new Function("env", `with(env) { ${js}; }`)(h.env);
  return h;
}

test("mount recovery reconnects SSE during server runtime cleanup and settles the same run only at idle", async () => {
  const h = sessionMountHarness({ running: true, state: { runtime: "running", isStreaming: false, isPromptRunning: false, isCompacting: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.env.agentRunningRef.current, true, "a refresh during prompt cleanup must restore the running span");
  assert.deepEqual(h.calls, [["load", "session-a"], ["connect", "session-a"]]);
  await h.reconcileAgentState("session-a");
  assert.equal(h.calls.length, 2, "the restored stream stays open until server cleanup completes");
  h.env.response.state.runtime = "idle";
  await h.reconcileAgentState("session-a");
  assert.deepEqual(h.calls, [["load", "session-a"], ["connect", "session-a"], ["close"], ["load", "session-a"]]);
  await h.reconcileAgentState("session-a");
  assert.equal(h.calls.length, 4, "the restored run settles only once");
});

test("mount recovery does not reconnect an idle server runtime", async () => {
  const h = sessionMountHarness({ running: true, state: { runtime: "idle", isStreaming: false, isPromptRunning: false, isCompacting: false } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.env.agentRunningRef.current, false);
  assert.deepEqual(h.calls, [["load", "session-a"]]);
});

function promptSubmissionHarness(overrides = {}) {
  const h = promptSettlementHarness();
  for (const extra of [sendHarness().env, abortHarness().env]) {
    for (const [name, value] of Object.entries(extra)) if (!(name in h.env)) h.env[name] = value;
  }
  const reviewCallback = source.slice(source.indexOf("  const acceptToolReviews = useCallback"), source.indexOf("  useEffect(() => {", source.indexOf("  const acceptToolReviews = useCallback")));
  const callbacks = inlineWorkflowCallback + reviewCallback
    + source.slice(source.indexOf("  const handleAgentEvent = useCallback"), source.indexOf("  handleAgentEventRef.current = handleAgentEvent;"))
    + source.slice(source.indexOf("  const resumeQueuedInput = useCallback"), source.indexOf("  const [pageTimingIds, setPageTimingIds]"))
    + source.slice(source.indexOf("  const handleSend = useCallback"), source.indexOf("  const executeBash = useCallback"))
    + source.slice(source.indexOf("  const handleAbort = useCallback"), source.indexOf("  const handleDeleteMessage = useCallback"));
  for (const name of new Set(callbacks.match(/\b\w+Ref\b/g))) if (!(name in h.env)) h.env[name] = { current: null };
  for (const name of new Set(callbacks.match(/\bset[A-Z]\w+(?=\()/g))) if (!(name in h.env)) h.env[name] = () => {};
  h.env.agentRunningRef.current = false; h.env.promptRunIdRef.current = 0; h.env.session = { id: "session-a" };
  Object.assign(h.env, {
    finishPromptWithoutStream: h.finishPromptWithoutStream, waitForPromptSettlement: h.waitForPromptSettlement,
    savePendingPrompt: async record => { h.env.saved = structuredClone(record); },
    setMessages: update => { h.env.messages = typeof update === "function" ? update(h.env.messages) : update; },
    reviews: [], setToolReviews: update => { h.env.reviews = typeof update === "function" ? update(h.env.reviews) : update; },
    reduceAgentPhase: (_phase, event) => ({ kind: event.type }), isRunProgressEvent: () => true,
    handleExtensionUiRequest() {}, refreshContextUsage() {},
    clearWorkflowSnapshotCache, mergeWorkflowSnapshot,
    onPromptStarted: undefined,
    userMessageHasPromptMaterialMarker: () => false,
    normalizeToolCalls,
    promptErrorNoticesRef: { current: new PromptErrorNotices() }, getAssistantErrorMessage,
    dispatchNotice() {},
    sendAgentCommand: async () => ({ accepted: true, sessionId: "session-a", commandId: "cmd-current", status: "queued" }),
    response: { running: true, state: { runtime: "idle", isStreaming: false, isPromptRunning: false, isCompacting: false }, promptCommand: { commandId: "cmd-current", status: "queued" } },
    ...overrides,
  });
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return { ...h, ...new Function("env", `with(env) { ${js}; return { handleSend, handleAbort, handleAgentEvent, resumeQueuedInput, handleWorkflowAction }; }`)(h.env) };
}

test("workflow approval clears optimistic running when startup fails or the server reports no prompt", async () => {
  const action = { action: "approve", runId: "plan", expectedRevision: 2 };
  for (const outcome of ["connection-failure", "conflict", "not-started"]) {
    const h = promptSubmissionHarness({
      ensureEventsConnected: async () => { if (outcome === "connection-failure") throw new Error("offline"); },
      fetch: async () => ({ ok: outcome !== "conflict", status: outcome === "conflict" ? 409 : 200,
        json: async () => outcome === "conflict" ? { snapshot: { sessionId: "session-a", mode: "plan" }, promptStarted: false, error: "Workflow execution was interrupted before admission" } : { snapshot: { sessionId: "session-a", mode: "agent" }, promptStarted: false } }),
    });
    if (outcome === "not-started") await h.handleWorkflowAction(action);
    else await assert.rejects(h.handleWorkflowAction(action), outcome === "conflict" ? { message: "Workflow execution was interrupted before admission" } : /offline/);
    assert.equal(h.env.agentRunningRef.current, false, outcome);
    assert.equal(h.env.promptSubmissionRef.current.pending, false);
    assert.equal(h.env.preparingPromptRunIdRef.current, null);
    assert.equal(h.env.promptSettlementPollByRunRef.current.size, 0, "known failure requires no successful poll to stop");
    assert.deepEqual(h.calls, [["close"], ["close"], ["load", "session-a"]]);
  }
});

test("workflow admission tracks its receipt until terminal and fences cancelled preparation or navigation", async () => {
  const action = { action: "resume", runId: "goal", expectedRevision: 4 };
  const h = promptSubmissionHarness();
  const stateFetch = h.env.fetch;
  h.env.fetch = async (url, options) => options?.method === "POST"
    ? { ok: true, status: 200, json: async () => ({ snapshot: { sessionId: "session-a", mode: "goal" }, promptStarted: true, commandId: "cmd-current" }) }
    : stateFetch(url, options);
  await h.handleWorkflowAction(action);
  assert.equal(h.env.promptSubmissionRef.current.idempotencyKey, "workflow:session-a:goal:4:resume");
  await h.advanceDelay();
  assert.equal(h.env.agentRunningRef.current, true, "queued receipt cannot settle on an idle wrapper");
  h.env.response.promptCommand.status = "completed";
  await h.advanceDelay();
  assert.equal(h.env.agentRunningRef.current, false);
  for (const change of ["cancel", "navigate"]) {
    let connect;
    const late = promptSubmissionHarness({ ensureEventsConnected: () => new Promise(resolve => { connect = resolve; }), fetch: async () => { throw new Error("Preparation must not submit"); } });
    const pending = late.handleWorkflowAction(action);
    if (change === "cancel") await late.handleAbort();
    else { late.env.sessionIdRef.current = "new-session"; late.env.promptRunIdRef.current++; }
    const before = [...late.calls];
    connect();
    await assert.rejects(pending, /chat.sendCancelled/);
    assert.deepEqual(late.calls, before, "late preparation cannot close or hydrate the new view");
    if (change === "cancel") assert.equal(late.env.agentRunningRef.current, false);
  }
});

test("fallback events update only their active prompt and identify the failed request in the notice", () => {
  const notices = [], models = [];
  const h = promptSubmissionHarness({
    formatModelFallback, readModelFallback, translateRef: { current: (key, values) => key + JSON.stringify(values) },
    addNotice: notice => notices.push(notice), setCurrentModelOverride: model => models.push(model),
  });
  h.env.agentRunningRef.current = true;
  h.env.promptSubmissionRef.current = { commandId: "cmd-current" };
  const event = { type: "model_fallback", sessionId: "session-a", runId: "server-run", commandId: "cmd-current",
    from: "one/B", to: "two/C", model: { provider: "two", id: "C" }, attempt: 1, reason: "HTTP 503" };
  h.handleAgentEvent({ ...event, sessionId: "other" });
  h.handleAgentEvent({ ...event, commandId: "old" });
  h.handleAgentEvent(event);
  assert.deepEqual(models, [{ provider: "two", modelId: "C" }]);
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /one\/B.*two\/C.*HTTP 503/);
  h.env.cancelledPromptRunIdRef.current = h.env.promptRunIdRef.current;
  h.handleAgentEvent(event);
  assert.equal(models.length, 1);
});

test("the actual event handler shows one terminal error and retires it when the failed reply arrives", () => {
  for (const historyFirst of [true, false]) {
    const notices = new Map();
    const h = promptSubmissionHarness({
      addNotice: notice => notices.set(notice.id, notice),
      dispatchNotice: action => { if (action.type === "remove") notices.delete(action.id); },
    });
    h.env.agentRunningRef.current = true;
    const failure = { type: "prompt_error", errorMessage: "timeout", runId: "server-run", commandId: "cmd-current" };
    const message = { type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "Error: timeout" } };
    if (historyFirst) h.handleAgentEvent(message);
    h.handleAgentEvent(failure); h.handleAgentEvent(failure);
    assert.equal(notices.size, historyFirst ? 0 : 1);
    if (!historyFirst) h.handleAgentEvent(message);
    assert.equal(notices.size, 0);
    assert.equal(h.env.messages.filter(item => item.role === "assistant").length, 1);
    h.handleAgentEvent({ ...failure, errorMessage: "separate command failure" });
    assert.equal(notices.size, 1);
    h.env.promptRunIdRef.current++;
    h.handleAgentEvent(failure);
    assert.equal(notices.size, 2, "an identical error in a new request is still surfaced");
  }
});

test("notice removal also removes a pending duplicate rather than resurfacing it later", () => {
  const reducerSource = source.slice(source.indexOf("function markOldestNoticeExiting"), source.indexOf("function extractMessageText"));
  const js = ts.transpileModule(reducerSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const reduce = new Function("MAX_NOTICES", `${js};return noticeReducer`)(5);
  const notice = { id: "error", message: "timeout", type: "error" };
  const state = { visible: [{ id: "old", exiting: true }], pending: [notice] };
  assert.equal(reduce(state, { type: "add", notice }), state);
  assert.deepEqual(reduce(state, { type: "remove", id: "error" }).pending, []);
});

test("reconciled history suppresses only the exact current prompt's error notice", () => {
  const start = source.indexOf("  useEffect(() => {\n    // Reconciliation can restore the failed reply");
  const effect = source.slice(start, source.indexOf("\n\n  const phaseEventRevisionRef", start));
  const js = ts.transpileModule(effect, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const run = new Function("env", `with(env) { ${js} }`);
  const failure = { role: "assistant", content: [], stopReason: "error", errorMessage: "timeout" };
  for (const mode of ["current", "old-prompt", "old-run", "other-session"]) {
    const tracker = new PromptErrorNotices();
    const removals = [];
    run({
      useEffect: callback => callback(), getAssistantErrorMessage,
      messages: [{ role: "user", clientPromptId: "old" }, failure, { role: "user", clientPromptId: "current" }, ...(mode === "old-prompt" ? [] : [failure])],
      promptSubmissionRef: { current: { runId: mode === "old-run" ? 0 : 1, sid: mode === "other-session" ? "other" : "session", idempotencyKey: "current" } },
      promptRunIdRef: { current: 1 }, sessionIdRef: { current: "session" }, promptErrorNoticesRef: { current: tracker },
      dispatchNotice: action => removals.push(action),
    });
    assert.equal(removals.length, mode === "current" ? 1 : 0);
    assert.equal(tracker.record("session:1", "timeout", "notice").show, mode !== "current");
  }
});

// Exercise both hooks together: draft restoration must belong to the same
// cancellable operation as the later event connection and queue mutation.
function queueResumeHarness() {
  const h = promptSubmissionHarness();
  const requests = [];
  let releaseDraft;
  const draftRequested = Promise.withResolvers();
  const draft = { value: "original queued text", files: [], images: [] };
  const record = { commandId: "queued-cmd", targetSessionId: "session-a", idempotencyKey: "original-key", acceptedAt: 123, status: "queued", queuePaused: true, revision: 2 };
  h.env.sendAgentCommand = async (_sid, command) => { requests.push(command); return { ...record, queuePaused: false }; };
  h.env.ensureEventsConnected = async () => { requests.push({ type: "connect" }); };
  const env = {
    useCallback: callback => callback, latest: { current: { resumeQueuedInput: h.resumeQueuedInput } },
    sessionRef: h.env.sessionIdRef, generation: { current: 0 }, readPendingPrompts: async () => [],
    fetch: () => new Promise(resolve => {
      releaseDraft = () => resolve({ ok: true, json: async () => draft });
      draftRequested.resolve();
    }),
    sendAgentCommand: (...args) => h.env.sendAgentCommand(...args),
    refresh: async () => {}, t: key => key, AgentCommandError: class extends Error {}, observeEventStreamNonBlocking,
    setRecords() {}, setStreamIntent() {}, mergeChatCommandViews: (_current, records) => records,
  };
  const callbacks = commandSource.slice(commandSource.indexOf("  const restore = useCallback"), commandSource.indexOf("  const edit = useCallback"));
  const js = ts.transpileModule(callbacks, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const queueAction = new Function("env", `with(env) { ${js}; return queueAction; }`)(env);
  return { ...h, requests, record, draft, queueAction, generation: env.generation, draftRequested: draftRequested.promise, releaseDraft: () => releaseDraft() };
}

for (const action of ["resume", "steer"]) {
  for (const running of [false, true]) {
    test(`stop during queued draft restoration cancels ${action} (${running ? "active" : "idle"} run)`, async () => {
      const h = queueResumeHarness();
      h.env.agentRunningRef.current = running;
      const resumed = h.queueAction(h.record, action);
      await h.draftRequested;
      await h.handleAbort();
      const stoppedRun = h.env.promptRunIdRef.current;
      h.releaseDraft();
      await assert.rejects(resumed, /Queue resume cancelled/);
      assert.equal(h.env.promptRunIdRef.current, stoppedRun, "late restoration must not create a new run");
      assert.equal(h.env.agentRunningRef.current, false);
      assert.equal(h.env.messages.length, 0, "cancelled restoration must not insert a user bubble");
      assert.deepEqual(h.requests.map(request => request.type), running ? ["abort"] : []);
    });
  }
}

test("queued draft restoration cannot outlive its conversation or overwrite a newer run", async () => {
  for (const change of [h => { h.generation.current++; }, h => { h.env.sessionIdRef.current = "session-b"; }, h => { h.env.promptRunIdRef.current++; }]) {
    const h = queueResumeHarness();
    const resumed = h.queueAction(h.record, "resume");
    await h.draftRequested;
    change(h);
    h.releaseDraft();
    await assert.rejects(resumed, /Queue resume cancelled/);
    assert.deepEqual(h.requests, []);
    assert.equal(h.env.messages.length, 0);
  }
});

test("queued restoration renews a naturally completed run and renders its live reply", async () => {
  for (const finishDuring of ["restore", "connect"]) {
    const h = queueResumeHarness();
    h.env.agentRunningRef.current = true;
    const previousRun = h.env.promptRunIdRef.current;
    if (finishDuring === "connect") {
      let first = true;
      h.env.ensureEventsConnected = async () => {
        h.requests.push({ type: "connect" });
        if (first) { first = false; await h.finishPromptWithoutStream("session-a"); }
      };
    }
    const resumed = h.queueAction(h.record, "resume");
    await h.draftRequested;
    if (finishDuring === "restore") await h.finishPromptWithoutStream("session-a");
    h.releaseDraft();
    await resumed;
    assert.equal(h.env.promptRunIdRef.current, previousRun + 1);
    assert.equal(h.env.agentRunningRef.current, true);
    const mutations = h.requests.filter(request => request.type === "queued_input_action");
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].commandId, h.record.commandId);
    assert.equal(h.env.messages[0].clientPromptId, h.record.idempotencyKey);
    h.handleAgentEvent({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "live reply" }] } });
    assert.equal(h.env.messages.at(-1).content[0].text, "live reply");
  }
});

test("stop then resume reconnects before releasing the original queued input and renders live output", async () => {
  const h = promptSubmissionHarness();
  h.env.promptRunIdRef.current = 4;
  h.env.cancelledPromptRunIdRef.current = 4;
  const order = [];
  let connect;
  h.env.ensureEventsConnected = () => new Promise(resolve => { connect = () => { order.push("connected"); resolve(); }; });
  const record = { commandId: "queued-cmd", targetSessionId: "session-a", idempotencyKey: "original-key", acceptedAt: 123 };
  const draft = { value: "same text", files: [{ name: "note.txt", text: "kept", size: 4 }], images: [{ mimeType: "image/png", data: "YWJj" }] };
  const resumed = h.resumeQueuedInput(record, async () => draft, async () => { order.push("resume"); return { ...record, status: "queued" }; });
  assert.equal(h.env.cancelledPromptRunIdRef.current, null);
  assert.equal(h.env.promptRunIdRef.current, 5);
  await h.reconcileAgentState("session-a");
  assert.deepEqual(order, []);
  connect(); await resumed;
  assert.deepEqual(order, ["connected", "resume"]);
  assert.equal(h.env.messages.at(-1).clientPromptId, "original-key");
  assert.deepEqual(h.env.messages.at(-1).recoveryDraft, draft);
  h.handleAgentEvent({ type: "message_end", message: { role: "user", content: "same text", clientPromptId: "original-key", timestamp: 123 } });
  assert.equal(h.env.messages.filter(message => message.clientPromptId === "original-key").length, 1);
  h.handleAgentEvent({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "live reply" }] } });
  assert.equal(h.env.messages.at(-1).content[0].text, "live reply");
  h.env.ensureEventsConnected = async () => {};
  await h.resumeQueuedInput({ ...record, commandId: "second-cmd", idempotencyKey: "second-key" }, async () => draft, async () => ({ status: "queued" }));
  assert.equal(h.env.messages.filter(message => message.role === "user").length, 1, "a busy run's queue acceptance must not insert another bubble");
  h.handleAgentEvent({ type: "message_end", message: { role: "user", content: "same text", clientPromptId: "second-key", timestamp: 124 } });
  assert.equal(h.env.messages.filter(message => message.role === "user").length, 2, "identical text with distinct submission ids stays distinct");
});

test("active queue mode changes wait for consumption, including failed steering and repeated switches", async () => {
  const h = queueResumeHarness();
  h.env.agentRunningRef.current = true;
  const steering = h.queueAction(h.record, "steer");
  await h.draftRequested; h.releaseDraft(); await steering;
  assert.equal(h.env.messages.length, 0, "steering acceptance is not a delivered chat message");
  h.env.sendAgentCommand = async () => { throw new Error("steer failed"); };
  const failed = h.queueAction(h.record, "steer");
  await new Promise(resolve => setImmediate(resolve)); h.releaseDraft();
  await assert.rejects(failed, /steer failed/);
  assert.equal(h.env.messages.length, 0, "failed mode changes must not create ghost bubbles");
  const delivered = { role: "user", content: h.draft.value, clientPromptId: h.record.idempotencyKey, timestamp: 456 };
  h.handleAgentEvent({ type: "message_start", message: delivered });
  assert.equal(h.env.messages.length, 0);
  h.handleAgentEvent({ type: "message_end", message: delivered });
  h.handleAgentEvent({ type: "message_end", message: delivered });
  assert.deepEqual(h.env.messages, [delivered], "consumption adds exactly one message with its original identity");
});

test("consumed queued attachments load their display history instead of exposing runtime markers", async () => {
  const loads = [];
  const h = promptSubmissionHarness({
    userMessageHasPromptMaterialMarker: () => true,
    loadSession: async (...args) => { loads.push(args); },
  });
  h.env.agentRunningRef.current = true;
  h.env.ensureEventsConnected = async () => {};
  await h.resumeQueuedInput({ commandId: "attachment", idempotencyKey: "attachment-key", targetSessionId: "session-a" },
    async () => ({ value: "read attachment", files: [{ name: "notes.txt", path: "C:/notes.txt", size: 42 }], images: [] }),
    async () => ({ status: "delivered" }));
  assert.equal(h.env.messages.length, 0);
  assert.deepEqual(loads, [], "queue acceptance does not load a premature chat bubble");
  h.handleAgentEvent({ type: "message_end", message: { role: "user", content: "[[PIORA_PROMPT_MATERIALS_V1:fixture]]" } });
  assert.deepEqual(loads, [["session-a", false, true]]);
  assert.equal(h.env.messages.length, 0, "raw runtime attachment markers are never rendered");
});

test("stop while resume reconnects prevents a late queue mutation", async () => {
  const h = promptSubmissionHarness();
  let release;
  h.env.ensureEventsConnected = () => new Promise(resolve => { release = resolve; });
  let sent = false;
  const resumed = h.resumeQueuedInput({ commandId: "queued", targetSessionId: "session-a", idempotencyKey: "key", acceptedAt: 1 }, async () => ({ value: "resume", files: [], images: [] }), async () => { sent = true; return {}; });
  await new Promise(resolve => setImmediate(resolve));
  await h.handleAbort();
  release();
  await assert.rejects(resumed, /Queue resume cancelled/);
  assert.equal(sent, false);
});

test("review status settles after cancellation without reviving streaming", () => {
  const h = promptSubmissionHarness();
  h.env.cancelledPromptRunIdRef.current = h.env.promptRunIdRef.current;
  const review = { id: "review", sessionId: "session-a", status: "reviewing", startedAt: 1, updatedAt: 1 };
  h.handleAgentEvent({ type: "tool_review", review });
  h.handleAgentEvent({ type: "tool_review", review: { ...review, status: "cancelled", updatedAt: 2 } });
  h.handleAgentEvent({ type: "tool_review", review });
  h.handleAgentEvent({ type: "tool_review", review: { ...review, sessionId: "other", updatedAt: 3 } });
  assert.deepEqual(h.env.reviews, [{ ...review, status: "cancelled", updatedAt: 2 }]);
  assert.equal(h.env.agentRunningRef.current, false);
});

test("actual send keeps SSE open through a delayed prompt POST in both existing and new sessions", async () => {
  for (const isNew of [false, true]) {
    let acknowledge;
    const h = promptSubmissionHarness({ isNew, newSessionCwd: isNew ? "workspace" : null,
      sendAgentCommand: () => new Promise(resolve => { acknowledge = resolve; }) });
    const sending = h.handleSend("prepare the session");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof acknowledge, "function", "the real send callback must reach the prompt POST");
    await h.reconcileAgentState("session-a"); await h.reconcileAgentState("session-a");
    assert.deepEqual(h.calls, [], "idle before POST acknowledgement must not close or hydrate the stream");
    const polling = h.waitForPromptSettlement("session-a");
    await h.advanceDelay();
    assert.deepEqual(h.calls, [], "terminal polling must also wait for the in-flight POST");
    acknowledge({ accepted: true, sessionId: "session-a", commandId: "cmd-current", status: "queued" });
    assert.equal(await sending, true);
    h.env.response.promptCommand.status = "completed";
    await h.advanceDelay(); await polling;
    await h.reconcileAgentState("session-a");
    assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
  }
});

test("actual accepted prompt stays open through every nonterminal command state and missing receipts", async () => {
  const starts = [];
  const h = promptSubmissionHarness({ onPromptStarted: (...start) => starts.push(start) });
  assert.equal(await h.handleSend("prepare the session"), true);
  const urls = [];
  h.env.fetch = async url => {
    urls.push(url);
    return { ok: true, json: async () => h.env.response };
  };
  for (const status of ["accepted", "queued", "dispatching", "delivered", "running"]) {
    h.env.response.promptCommand = { commandId: "cmd-current", status };
    await h.reconcileAgentState("session-a");
    assert.deepEqual(h.calls, [], `${status} must not settle an idle wrapper before this command finishes`);
  }
  for (const promptCommand of [null, undefined, { commandId: "cmd-other", status: "completed" }]) {
    h.env.response.promptCommand = promptCommand;
    await h.reconcileAgentState("session-a"); assert.deepEqual(h.calls, []);
  }
  h.handleAgentEvent({ type: "prompt_started", commandId: "cmd-current", runId: "server-run" });
  assert.deepEqual(starts, [], "an incomplete event cannot replace the displayed run");
  h.handleAgentEvent({ type: "prompt_started", commandId: "cmd-current", sessionId: "session-a", runId: "server-run", timestamp: 50 });
  assert.deepEqual(starts, [["session-a", "server-run", 50]]);
  h.handleAgentEvent({ type: "agent_start" });
  h.env.response.state.runtime = "running";
  h.env.response.promptCommand = { commandId: "cmd-current", status: "completed" };
  await h.reconcileAgentState("session-a"); assert.deepEqual(h.calls, [], "command completion still requires server idle");
  h.env.response.state.runtime = "idle";
  await h.reconcileAgentState("session-a"); await h.reconcileAgentState("session-a");
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
  assert.ok(urls.every(url => url === "/api/agent/session-a?view=chat&promptCommandId=cmd-current"));
});

test("actual settlement polling waits for the exact accepted command to become terminal", async () => {
  const h = promptSubmissionHarness();
  await h.handleSend("prepare the session");
  const urls = [];
  h.env.fetch = async url => { urls.push(url); return { ok: true, json: async () => h.env.response }; };
  const polling = h.waitForPromptSettlement("session-a");
  await h.advanceDelay(); assert.deepEqual(h.calls, []);
  h.env.response.promptCommand = null;
  await h.advanceDelay(); assert.deepEqual(h.calls, []);
  h.env.response.promptCommand = { commandId: "cmd-current", status: "failed" };
  await h.advanceDelay(); await polling;
  assert.ok(urls.every(url => url === "/api/agent/session-a?view=progress&promptCommandId=cmd-current"));
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
});

test("every exact terminal command state settles an actual idle submission", async () => {
  for (const status of ["completed", "failed", "cancelled", "expired", "interrupted"]) {
    const h = promptSubmissionHarness();
    await h.handleSend("prepare the session");
    h.env.response.promptCommand.status = status;
    await h.reconcileAgentState("session-a");
    assert.deepEqual(h.calls, [["close"], ["load", "session-a"]], `${status} is terminal for this exact command`);
  }
});

test("old actual prompt POST acknowledgements cannot replace a newer run's command identity", async () => {
  let firstReply;
  let posts = 0;
  const h = promptSubmissionHarness({ sendAgentCommand: () => ++posts === 1
    ? new Promise(resolve => { firstReply = resolve; })
    : Promise.resolve({ accepted: true, sessionId: "session-a", commandId: "cmd-new", status: "queued" }) });
  const first = h.handleSend("first");
  await new Promise(resolve => setImmediate(resolve));
  h.env.agentRunningRef.current = false;
  assert.equal(await h.handleSend("second"), true);
  firstReply({ accepted: true, sessionId: "session-a", commandId: "cmd-old", status: "queued" });
  assert.equal(await first, false);
  const urls = [];
  h.env.fetch = async url => {
    urls.push(url);
    return { ok: true, json: async () => ({ running: true, state: { runtime: "idle" }, promptCommand: { commandId: "cmd-new", status: "queued" } }) };
  };
  await h.reconcileAgentState("session-a"); assert.deepEqual(h.calls, []);
  assert.deepEqual(urls, ["/api/agent/session-a?view=chat&promptCommandId=cmd-new"]);
});

test("an old command GET cannot settle the next actual submission", async () => {
  const h = promptSubmissionHarness();
  await h.handleSend("first");
  let reply;
  h.env.fetch = () => new Promise(resolve => { reply = resolve; });
  const stale = h.reconcileAgentState("session-a");
  h.env.agentRunningRef.current = false;
  h.env.sendAgentCommand = async () => ({ accepted: true, sessionId: "session-a", commandId: "cmd-new", status: "queued" });
  await h.handleSend("second");
  reply({ ok: true, json: async () => ({ running: true, state: { runtime: "idle" }, promptCommand: { commandId: "cmd-current", status: "completed" } }) });
  await stale;
  assert.deepEqual(h.calls, []); assert.equal(h.env.agentRunningRef.current, true);
});

test("Stop during an actual prompt POST cancels its exact durable key rather than only cancelling preparation", async () => {
  let acknowledge;
  const commands = [];
  const h = promptSubmissionHarness({ sendAgentCommand: (_sid, command) => {
    commands.push(command);
    return command.type === "prompt" ? new Promise(resolve => { acknowledge = resolve; }) : Promise.resolve({ accepted: true });
  } });
  const sending = h.handleSend("prepare the session");
  await new Promise(resolve => setImmediate(resolve));
  await h.handleAbort();
  assert.equal(commands.length, 2);
  assert.equal(commands[0].type, "prompt");
  assert.deepEqual(commands[1], { type: "cancel_prompt_submission", idempotencyKey: h.env.saved.id });
  assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
  acknowledge({ accepted: true, sessionId: "session-a", commandId: "cmd-current", status: "queued" });
  assert.equal(await sending, false);
});

test("tracked Stop never auto-submits the queued guidance or issues a second abort", async () => {
  const commands = [];
  const h = promptSubmissionHarness({ sendAgentCommand: async (_sid, command) => {
    commands.push(command);
    return command.type === "cancel_prompt_submission"
      ? { queuedMessages: { id: "queue-handoff", steering: ["continue safely"], followUp: [] } }
      : { accepted: true, sessionId: "session-a", commandId: commands.length === 1 ? "cmd-current" : "cmd-new", status: "queued" };
  } });
  await h.handleSend("original");
  const originalKey = h.env.saved.id;
  await h.handleAbort();
  assert.deepEqual(commands.map(command => command.type), ["prompt", "cancel_prompt_submission"]);
  assert.deepEqual(commands[1], { type: "cancel_prompt_submission", idempotencyKey: originalKey, promptCommandId: "cmd-current" });


});

test("actual ambiguous prompt failures retain idle recovery and definite 4xx failures close immediately", async () => {
  for (const status of [0, 409]) {
    const h = promptSubmissionHarness();
    h.env.sendAgentCommand = async () => { const error = new h.env.AgentCommandError("send failed"); error.status = status; throw error; };
    assert.equal(await h.handleSend("prepare the session"), false);
    if (status === 0) {
      assert.deepEqual(h.calls, [], "an ambiguous POST keeps the event stream alive");
      const polling = h.env.promptSettlementPollByRunRef.current.get(h.env.promptRunIdRef.current);
      assert.ok(polling);
      await h.advanceDelay(); await polling;
      assert.deepEqual(h.calls, [["close"], ["load", "session-a"]]);
    } else {
      assert.deepEqual(h.calls, [["close"]]);
      assert.equal(h.env.promptSettlementPollByRunRef.current.size, 0);
    }
  }
});

// Load the real router before the per-case admission/cancellation deadline.
// Cold TypeScript/SDK compilation is fixture setup, not prompt dispatch latency.
const routerJiti = createJiti(import.meta.url);
const { beginInterruptSubmission } = await routerJiti.import("./session/interrupt-submission.ts");
const { POST: postAgentCommand } = await createJiti(import.meta.url, { alias: { "@": process.cwd() } }).import("../app/api/agent/[id]/route.ts");
const [{ SessionMessageRouter }, { SessionControlStore }, { SessionCommandEventHub }, { dispatchChatInput }] = await Promise.all([
  routerJiti.import("../lib/session-message-router.ts"), routerJiti.import("../lib/session-control-store.ts"),
  routerJiti.import("../lib/session-command-events.ts"), routerJiti.import("../lib/chat-input-dispatch.ts"),
]);

async function routerSubmissionHarness() {
  const root = await mkdtemp(join(tmpdir(), "piora-hook-prompt-cancel-"));
  const sid = randomUUID();
  const listeners = new Set();
  let acknowledgeStart;
  const started = new Promise(resolve => { acknowledgeStart = resolve; });
  const session = {
    sessionId: sid, active: false, starts: [], aborts: [],
    isAlive: () => true, isRunning: () => session.active,
    getActivePromptRunId: () => session.runId,
    getTaskRuntimeSnapshot: () => ({ runtime: session.active ? "running" : "idle", pendingApproval: false, lastPromptFailed: false }),
    onEvent: listener => { listeners.add(listener); return () => listeners.delete(listener); }, onDestroy: () => () => {},
    emit: event => { for (const listener of listeners) listener(event); },
    startTrackedPrompt: async input => {
      session.active = true; session.runId = randomUUID(); session.starts.push(input);
      acknowledgeStart();
      session.emit({ type: "prompt_started", commandId: input.commandId, runId: session.runId });
      return { accepted: true, sessionId: sid, commandId: input.commandId, runId: session.runId };
    },
    send: async command => {
      session.aborts.push(command); session.active = false;
      session.emit({ type: "prompt_done", commandId: session.starts.at(-1)?.commandId, runId: session.runId, aborted: true });
      session.runId = undefined;
      return { accepted: true };
    },
    finish: () => {
      session.active = false;
      session.emit({ type: "prompt_done", commandId: session.starts.at(-1)?.commandId, runId: session.runId });
      session.runId = undefined;
    },
  };
  globalThis.__piSessions ??= new Map(); globalThis.__piSessions.set(sid, session);
  const store = new SessionControlStore({ root });
  const events = new SessionCommandEventHub(store);
  const router = new SessionMessageRouter({ store, events, resolver: async () => ({ session, realSessionId: sid, cwd: root }) });
  const previousRouter = globalThis.__pioraSessionMessageRouter;
  globalThis.__pioraSessionMessageRouter = router;
  const h = promptSubmissionHarness({ session: { id: sid } });
  h.env.sessionIdRef.current = sid;
  h.env.sendAgentCommand = async (_sid, command) => {
    assert.equal(_sid, sid);
    if (command.type === "prompt") return router.dispatchSessionMessage({ targetSessionId: sid, content: command.message, source: "ui", idempotencyKey: command.idempotencyKey });
    if (command.type === "submit_input") return dispatchChatInput(sid, command);
    assert.equal(command.type, "cancel_prompt_submission", "tracked cancellation must never fall through to generic abort");
    return router.cancelPromptSubmission({ targetSessionId: sid, idempotencyKey: command.idempotencyKey, ...(command.promptCommandId ? { promptCommandId: command.promptCommandId } : {}) });
  };
  return { ...h, sid, session, started, router, store, events, cleanup: async () => {
    globalThis.__pioraSessionMessageRouter = previousRouter;
    globalThis.__piSessions.delete(sid); globalThis.__piSessionInboxes?.delete(sid);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  } };
}

test("actual Stop intent prevents a late prompt POST from entering the real router while a new run proceeds", { timeout: 15_000 }, async () => {
  const h = await routerSubmissionHarness();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const send = h.env.sendAgentCommand;
  let firstKey;
  h.env.sendAgentCommand = async (sid, command) => {
    if (["prompt", "submit_input"].includes(command.type) && command.message === "first") { firstKey = command.idempotencyKey; await gate; }
    return send(sid, command);
  };
  try {
    const first = h.handleSend("first");
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(firstKey);
    await h.handleAbort();
    assert.equal(h.env.saved.id, firstKey, "a cancellation intent must not replace the original durable recovery record");
    assert.equal(await h.handleSend("second"), true);
    await h.started;
    assert.equal(h.session.starts.length, 1);
    const currentSubmission = h.env.promptSubmissionRef.current;
    release(); assert.equal(await first, false);
    assert.deepEqual(h.session.starts.map(input => input.message), ["second"], "cancelled late admission must never start a model or tool span");
    assert.equal(h.session.aborts.length, 0, "the old cancelled key cannot abort the new running command");
    assert.equal(h.env.promptSubmissionRef.current, currentSubmission);
    const cancelled = h.store.loadCommands(h.sid).find(command => command.idempotencyKey === firstKey);
    assert.equal(cancelled?.status, "cancelled");
    h.session.finish(); await h.router.resumeSession(h.sid);
  } finally { release(); if (h.session.active) h.session.finish(); await h.cleanup(); }
});

for (const target of ["running", "before start event", "restored", "superseded", "no known identity"]) {
  test("Stop during interrupt upload fences the replacement and only stops its original turn: " + target, { timeout: 15_000 }, async () => {
    const h = await routerSubmissionHarness();
    try {
      assert.equal(await h.handleSend("A"), true);
      await h.started;
      const original = h.session.runId;
      const unknown = target === "no known identity";
      const server = target === "before start event" || unknown ? null : { sid: h.sid, id: original };
      h.env.serverPromptRef.current = server;
      if (target === "restored" || unknown) h.env.promptSubmissionRef.current = null;
      const upload = beginInterruptSubmission(h.env.promptSubmissionRef, h.sid, h.env.promptRunIdRef.current, server, "B");
      h.env.sendAgentCommand = async (id, command) => {
        const response = await postAgentCommand(
          new Request("http://localhost/api/agent/" + id, { method: "POST", body: JSON.stringify(command) }),
          { params: Promise.resolve({ id }) });
        assert.equal(response.status, 200);
        if (target === "superseded" && command.idempotencyKey === "B") {
          h.session.runId = "C";
          h.env.serverPromptRef.current = { sid: h.sid, id: "C" };
        }
        return (await response.json()).data;
      };
      await h.handleAbort();
      const late = await dispatchChatInput(h.sid, {
        type: "submit_input", message: "B", idempotencyKey: "B", delivery: "interrupt", ...upload.target,
      });
      upload.finish(late);
      assert.equal(late.status, "cancelled");
      assert.deepEqual(h.session.starts.map(input => input.message), ["A"]);
      const keepRunning = target === "superseded" || unknown;
      assert.deepEqual(h.session.aborts.map(command => command.runId), keepRunning ? [] : [original]);
      assert.equal(h.session.active, keepRunning);
      assert.equal(h.env.agentRunningRef.current, h.session.active);
    } finally {
      if (h.session.active) h.session.finish();
      await h.router.resumeSession(h.sid);
      await h.cleanup();
    }
  });
}

test("an invalid run ID must not turn a targeted Stop into a generic abort", async () => {
  const h = await routerSubmissionHarness();
  try {
    h.session.active = true;
    for (const runId of [" ", 123, null, "a".repeat(513)]) {
      const response = await postAgentCommand(
        new Request("http://localhost/api/agent/" + h.sid, { method: "POST", body: JSON.stringify({ type: "abort", runId }) }),
        { params: Promise.resolve({ id: h.sid }) });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(h.session.aborts, []);
  } finally {
    h.session.finish();
    await h.cleanup();
  }
});

test("actual queued Stop removes only its exact real router command before idle drain", { timeout: 15_000 }, async () => {
  const h = await routerSubmissionHarness();
  h.session.active = true;
  try {
    assert.equal(await h.handleSend("queued"), true);
    const key = h.env.saved.id;
    await h.handleAbort();
    h.session.active = false; h.session.emit({ type: "session_idle" });
    await h.router.resumeSession(h.sid);
    assert.equal(h.session.starts.length, 0, "a cancelled queued command must not begin after the wrapper returns idle");
    assert.equal(h.session.aborts.length, 0, "queued cancellation must not abort an unrelated running span");
    assert.equal(h.store.loadCommands(h.sid).find(command => command.idempotencyKey === key)?.status, "cancelled");
  } finally { await h.cleanup(); }
});

test("actual Stop during the real router's dispatching await fences admission", { timeout: 15_000 }, async () => {
  const h = await routerSubmissionHarness();
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const dispatching = new Promise(resolve => { entered = resolve; });
  const publish = h.events.publish.bind(h.events);
  h.events.publish = async event => {
    if (event.type === "command_dispatching") { entered(); await gate; }
    return publish(event);
  };
  try {
    assert.equal(await h.handleSend("dispatching"), true);
    await dispatching;
    await h.handleAbort();
    release(); await h.router.resumeSession(h.sid);
    assert.equal(h.session.starts.length, 0, "cancelled canonical command state must win over an older local dispatching record");
    assert.equal(h.store.loadCommands(h.sid).find(command => command.idempotencyKey === h.env.saved.id)?.status, "cancelled");
  } finally { release(); await h.cleanup(); }
});

test("cancels stale session loads when switching tasks", () => {
  const loadSource = source.slice(
    source.indexOf("  const loadSession = useCallback"),
    source.indexOf("  const loadContext = useCallback"),
  );

  assert.match(loadSource, /sessionLoadAbortRef\.current\?\.abort\(\)/);
  assert.match(loadSource, /signal: controller\.signal/);
  assert.match(loadSource, /if \(controller\.signal\.aborted\) return null/);
  assert.match(loadSource, /throw await sessionResponseError\(res\)/);
});

function sessionLoadHarness(overrides = {}) {
  const load = inlineWorkflowCallback
    + source.slice(source.indexOf("  const loadSession = useCallback"), source.indexOf("  const loadContext = useCallback"));
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 },
    chatHistoryUrl,
    editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [],
    useCallback: callback => callback, AbortController, AbortSignal, URLSearchParams,
    acceptToolPermission: value => { env.permission = value; },
    acceptToolReviews: value => { env.reviews = value; }, permissionSavingRef: { current: false },
    chatTimingPromptIds: messages => messages.flatMap(message => message.role === "user" && message.clientPromptId ? [message.clientPromptId] : []),
    fetchChatStateBundle: async (_id, ids) => { env.bundleStarted = true; env.queriedTimingIds = ids; return await env.bundle ?? null; },
    fetchChatStateFallback: async () => { env.fallbackStarted = true; return await env.fallback ?? null; },
    peekSessionHistory: () => env.cachedHistory ?? null,
    sessionLoadAbortRef: { current: null }, sessionIdRef: { current: "session" }, promptRunIdRef: { current: 0 },
    liveHistoryRevisionRef: { current: 0 }, initialSessionView: undefined, eventSourceRef: { current: null },
    agentRunningRef: { current: false },
    failedPromptErrorsRef: { current: new Map() },
    translateRef: { current: key => key }, invalidatePrefetchedSession() {}, cancelPendingSessionPrefetch() {}, forgetSessionHistory() {}, retainSessionHistory() {},
    isSessionChatHistory, readChatHistorySnapshot,
    clearWorkflowSnapshotCache, mergeWorkflowSnapshot, workflowSnapshot: null, workflowCorrupt: false,
    setLiveWorkflowSnapshot: update => {
      env.workflowSnapshot = typeof update === "function" ? update(env.workflowSnapshot) : update;
    },
    setLiveWorkflowCorrupt: value => { env.workflowCorrupt = value; },
    takePrefetchedSession: async (_session, options) => {
      env.initialRevalidation = options?.revalidate;
      const data = await env.history;
      return data ? { data, byteLength: 100, etag: null } : null;
    },
    setTimeout: callback => { env.expire = callback; return 1; }, clearTimeout() {},
    readPendingPrompts: async () => [], mergePendingPrompts: messages => ({ messages, entryIds: [], confirmedIds: [] }),
    restoreChatHistory: async (sid, data) => env.mergePendingPrompts(data.context.messages, data.context.entryIds, await env.readPendingPrompts(sid), data.persistedPromptIds),
    confirmPendingPrompts: async () => {}, selectionFromSystemPromptBinding: () => null, systemPromptSelectionRef: { current: null },
  };
  for (const name of new Set(load.match(/\bset[A-Z]\w+(?=\()/g))) {
    if (!(name in env)) env[name] = value => { env[name + "Value"] = value; };
  }
  Object.assign(env, overrides);
  const js = ts.transpileModule(load, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const run = new Function("env", `with(env) { ${js}; return loadSession; }`)(env);
  return { env, run };
}

test("session hydration restores model-change metadata and clears it for an older branch", async () => {
  const { env, run } = sessionLoadHarness();
  const notices = [{ id: "switch", afterEntryId: "reply", from: { provider: "p", modelId: "a" }, to: { provider: "p", modelId: "b" } }];
  const selected = { id: "session", modified: "one" };
  env.history = Promise.resolve({ context: { messages: [], entryIds: [], modelChanges: notices }, leafId: "switch" });
  await run("session", false, false, selected);
  assert.deepEqual(env.setModelChangesValue, notices);
  env.history = Promise.resolve({ context: { messages: [], entryIds: [] }, leafId: "reply" });
  await run("session", false, false, selected);
  assert.deepEqual(env.setModelChangesValue, []);
});

test("session history seeds the current workflow and reports corruption without dropping the chat", async () => {
  const { env, run } = sessionLoadHarness();
  const selected = { id: "session", modified: "one" };
  const chat = { context: { messages: [], entryIds: [] }, leafId: null };
  const snapshot = { sessionId: "session", revision: 4, mode: "goal", turnBudget: 8, current: null, history: [] };
  env.history = Promise.resolve({ ...chat, workflowSnapshot: snapshot, workflowStateStatus: "ok" });
  await run("session", false, false, selected);
  assert.deepEqual(env.workflowSnapshot, snapshot);
  assert.equal(env.workflowCorrupt, false);

  env.history = Promise.resolve({ ...chat, workflowStateStatus: "corrupt" });
  await run("session", false, false, selected);
  assert.equal(env.workflowSnapshot, null);
  assert.equal(env.workflowCorrupt, true);
  assert.deepEqual(env.setMessagesValue, []);
  assert.equal(env.setErrorValue, null);
});

test("history paints while the bundled permission, reviews and timings are still pending", async () => {
  const { env, run } = sessionLoadHarness();
  const deferred = Promise.withResolvers();
  env.bundle = deferred.promise;
  const message = { role: "user", content: "question", clientPromptId: "visible-key" };
  env.cachedHistory = { context: { messages: [message], entryIds: ["entry"] }, leafId: "entry" };
  env.history = Promise.resolve(env.cachedHistory);
  const pending = run("session", true, true, { id: "session", modified: "current" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(env.setLoadingValue, false, "waiting for auxiliary state does not hold the history spinner");
  assert.deepEqual(env.setMessagesValue, [message]);
  assert.deepEqual(env.queriedTimingIds, ["visible-key"]);
  const bundle = { running: false, sessionId: "session", toolPermission: { mode: "ask", revision: 1 }, toolReviews: [{ id: "review" }] };
  deferred.resolve(bundle);
  assert.equal(await pending, bundle);
  assert.deepEqual(env.permission, bundle.toolPermission);
  assert.deepEqual(env.reviews, bundle.toolReviews);
});

test("cold history starts the bundle in parallel and a failed bundle restores permission and runtime via fallback", async () => {
  const { env, run } = sessionLoadHarness();
  const history = Promise.withResolvers();
  env.history = history.promise;
  env.fallback = { running: false, state: { runtime: "idle", thinkingLevel: "high" },
    toolPermission: { mode: "ask", revision: 2 }, toolReviews: [] };
  const loading = run("session", true, true, { id: "session", modified: "current" });
  assert.equal(env.bundleStarted, true);
  assert.equal(env.queriedTimingIds, undefined, "a cold bundle selects timings from the shared server tail");
  assert.equal(env.setMessagesValue, undefined);
  history.resolve({ context: { messages: [], entryIds: [] }, leafId: null });
  assert.equal(await loading, env.fallback);
  assert.equal(env.fallbackStarted, true);
  assert.deepEqual(env.permission, env.fallback.toolPermission);
  assert.equal(env.setThinkingLevelValue, "high");
  assert.equal(env.setErrorValue, null);
});

test("resumes a running session from the bundle before history and replaces an older in-flight transcript", async () => {
  const { env, run } = sessionLoadHarness();
  const history = Promise.withResolvers();
  const observed = Promise.withResolvers();
  const reply = { role: "assistant", content: [{ type: "text", text: "new persisted reply" }] };
  const state = { running: true, state: { runtime: "running", isStreaming: true }, sessionId: "session" };
  env.bundle = state;
  env.agentRunningRef.current = true;
  env.history = history.promise;
  let historyReads = 0;
  env.fetch = async url => {
    assert.equal(url, chatHistoryUrl("session"));
    historyReads++;
    return Response.json({ sessionId: "session", context: { messages: [reply], entryIds: ["reply"] }, leafId: "reply" });
  };
  const loading = run("session", true, true, { id: "session", modified: "current" }, runtime => {
    observed.resolve(runtime);
    env.liveHistoryRevisionRef.current++;
  });
  assert.equal(await observed.promise, state);
  assert.equal(env.initialRevalidation, true, "a session already known to be running revalidates its tail");
  assert.equal(env.setMessagesValue, undefined, "the stream is observable while the historical request is still blocked");
  history.resolve({ context: { messages: [], entryIds: [] }, leafId: null });
  assert.equal(await loading, state);
  assert.equal(historyReads, 1);
  assert.deepEqual(env.setMessagesValue, [reply]);
  assert.equal(env.setErrorValue, null);
});

test("model selection refreshes saved notices after success and keeps the reply visible", async () => {
  const { runModelChange } = await createJiti(import.meta.url).import("../lib/model-change-coordinator.ts");
  const callback = source.slice(source.indexOf("  const handleModelChange = useCallback"), source.indexOf("  const handleCompact = useCallback"));
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const compacted of [false, true]) {
    const events = [];
    const env = { useCallback: fn => fn, runModelChange, isNew: false, sessionIdRef: { current: "session" },
      observeEventStreamNonBlocking,
      ensureEventsConnected: async () => {}, sendAgentCommand: async () => { events.push("saved"); return { compacted }; },
      setCurrentModelOverride: model => events.push(model), loadSession: async (sid, loading) => events.push({ sid, loading }),
      refreshContextUsage: async () => {}, agentRunningRef: { current: false }, bashRunningRef: { current: false }, closeEvents() {},
      addNotice() {}, newSessionDefaultModel: null, setNewSessionModel() {}, t: key => key };
    const change = new Function("env", `with(env) { ${js}; return handleModelChange; }`)(env);
    assert.equal(await change("provider", "model"), true);
    assert.deepEqual(events, ["saved", { provider: "provider", modelId: "model" }, { sid: "session", loading: compacted }]);
  }
});

test("a stalled prefetch or recovery read releases session loading and reports a retryable timeout", async () => {
  const payload = { context: { messages: [], entryIds: [] }, leafId: null };
  for (const phase of ["prefetch", "recovery"]) {
    const never = new Promise(() => {});
    const { env, run } = sessionLoadHarness(phase === "recovery" ? { readPendingPrompts: () => never } : {});
    env.history = phase === "prefetch" ? never : Promise.resolve(payload);
    const pending = run("session", true, false, { id: "session", modified: "one" });
    await Promise.resolve();
    env.expire();
    assert.equal(await pending, null);
    assert.equal(env.setLoadingValue, false);
    assert.equal(env.setErrorValue, "chat.loadSessionTimeout");
    assert.equal(env.sessionLoadAbortRef.current, null);
  }
});

test("a silent replacement load clears an initial spinner without showing a cancelled load error", async () => {
  const { env, run } = sessionLoadHarness();
  let release;
  const selected = { id: "session", modified: "one" };
  env.history = new Promise(resolve => { release = resolve; });
  const initial = run("session", true, false, selected);
  env.history = Promise.resolve({ context: { messages: [], entryIds: [] }, leafId: null });
  const replacement = run("session", false, false, selected);
  await replacement;
  release(null);
  await Promise.all([initial, replacement]);
  assert.equal(env.setLoadingValue, false);
  assert.equal(env.setErrorValue, null);
});

test("settles an untracked restored run only after the server accepts its ordinary abort", async () => {
  let acknowledge;
  const h = abortHarness({ sendAgentCommand: async (_sid, command) => {
    assert.equal(command.type, "abort");
    return new Promise(resolve => { acknowledge = resolve; });
  } });
  const stopping = h.run();
  assert.equal(typeof acknowledge, "function");
  assert.deepEqual(h.calls, [], "a restored run must stay visible until its real server stop is acknowledged");
  acknowledge({ accepted: true }); await stopping;
  assert.deepEqual(h.calls, ["finish"]);
  const failed = abortHarness({ sendAgentCommand: async () => { throw new Error("offline"); } });
  await failed.run();
  assert.deepEqual(failed.calls, [{ type: "error", message: "chat.stopFailed" }]);
  assert.equal(failed.env.agentRunningRef.current, true, "a rejected stop must not claim local settlement");
});

test("visible termination precedes a stalled history reload and is idempotent", async () => {
  const finishSource = source.slice(source.indexOf("const finishPromptWithoutStream"), source.indexOf("const waitForPromptSettlement"));
  // Execute the actual hook callback with isolated refs/setters (no DOM or model).
  const js = finishSource.replace("sid: string | null =", "sid =");
  const calls = [];
  let releaseHistory;
  const history = new Promise((resolve) => { releaseHistory = resolve; });
  const refs = {
    sessionIdRef: { current: "session" }, promptRunIdRef: { current: 1 },
    serverPromptRef: { current: { sid: "session", id: "first" } },
    agentRunningRef: { current: true }, optimisticUserMessageKeyRef: { current: "user" },
    suppressCompletionNotificationRef: { current: true }, promptSettlementByRunRef: { current: new Map() },
  };
  const deps = {
    nestedCallsStore: new NestedToolCallsStore(),
    ...refs, useCallback: (callback) => callback,
    closeEvents: () => calls.push("close"),
    setAgentRunning: (value) => calls.push(["running", value]),
    setReplyHistorySettling: (value) => calls.push(["replySettling", value]),
    setAgentPhase: () => {}, setRetryInfo: () => {}, setIsCompacting: () => {}, setCompactionStartedAt: () => {},
    setExtensionDialog: () => {}, setExtensionCustomUi: () => {},
    dispatch: (action) => calls.push(action.type), onAgentEnd: () => calls.push("notify"),
    loadSession: () => { calls.push("history"); return history; },
  };
  const finish = new Function(...Object.keys(deps), `${js}; return finishPromptWithoutStream;`)(...Object.values(deps));
  const pending = finish("session", 1);
  assert.equal(refs.agentRunningRef.current, false);
  assert.equal(refs.serverPromptRef.current, null);
  assert.ok(calls.indexOf("end") < calls.indexOf("history"));
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === "replySettling" && call[1] === true));
  assert.equal(calls.includes("notify"), false);
  assert.equal(finish("session", 1), pending);
  refs.promptRunIdRef.current = 2;
  refs.agentRunningRef.current = true;
  refs.serverPromptRef.current = { sid: "session", id: "second" };
  await finish("session", 1);
  assert.equal(refs.agentRunningRef.current, true, "a late old settlement must not stop the next run");
  releaseHistory();
  await pending;
  assert.equal(refs.agentRunningRef.current, true);
  assert.equal(refs.serverPromptRef.current.id, "second");
  assert.equal(calls.some((call) => Array.isArray(call) && call[0] === "replySettling" && call[1] === false), false, "old hydration must not enable suggestions for a newer run");
});

function coldEventStreamHarness() {
  const connect = source.slice(source.indexOf("  const closeEvents = useCallback"), source.indexOf("  const respondToExtensionUi = useCallback"));
  const sources = [];
  const messages = [];
  const warnings = [];
  class EventSource {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    readyState = EventSource.CONNECTING;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = EventSource.CLOSED; }
    connected() {
      this.readyState = EventSource.OPEN;
      this.onmessage({ data: JSON.stringify({ type: "connected" }) });
    }
  }
  const EventStreamConnectionError = RealEventStreamConnectionError;
  const env = {
    useCallback: callback => callback, EventSource, EventStreamConnectionError,
    shouldRetryEventStreamHandshake,
    logEventStreamHandshakeFailure: details => warnings.push(details),
    delay: async () => {},
    EVENT_STREAM_RETRY_DELAY_MS: 0,
    eventSourceRef: { current: null }, eventHandshakeRef: { current: null },
    viewMountedRef: { current: true }, agentRunningRef: { current: false },
    backgroundSubagentsRef: { current: false }, sessionIdRef: { current: "cold" },
    applyConnectedStateRef: { current: (sid) => messages.push(sid) }, handleAgentEventRef: { current: null },
    createAgentEventDecoder: () => event => event,
    sharedCommandStream: { activate() {}, deactivate() {}, emitError() {} },
    EVENT_STREAM_CONNECT_TIMEOUT_MS: 30_000,
  };
  const js = ts.transpileModule(connect, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return { ...new Function("env", `with(env) { ${js}; return { connectEvents, ensureEventsConnected, closeEvents }; }`)(env), env, sources, messages, warnings, EventStreamConnectionError };
}

test("cold session hydration and first composer send share one pending event handshake", async () => {
  const stream = coldEventStreamHarness();
  const posts = [];
  const { run, env } = sendHarness({
    session: { id: "cold" }, sessionIdRef: { current: "cold" },
    EventStreamConnectionError: stream.EventStreamConnectionError,
    ensureEventsConnected: stream.ensureEventsConnected,
    sendAgentCommand: async (sid, command) => { posts.push([sid, command.idempotencyKey]); },
  });
  // Runtime recovery and a send reach the actual connection callbacks before
  // the server delivers the cold session's connected frame.
  for (const readyState of [0, 1]) {
    const hydration = stream.connectEvents("cold");
    stream.sources.at(-1).readyState = readyState; // HTTP OPEN can precede the application frame.
    env.agentRunningRef.current = false;
    posts.length = 0;
    stream.messages.length = 0;
    const sending = run("first while cold");
    await new Promise(resolve => setImmediate(resolve));
    try {
      assert.equal(stream.sources.length, readyState + 1);
      assert.equal(stream.sources.at(-1).readyState, readyState);
      assert.deepEqual(posts, []);
      stream.sources.at(-1).connected();
      assert.equal((await hydration).status, "connected");
      assert.equal(await sending, true);
      assert.deepEqual(posts, [["cold", env.saved.id]]);
      assert.deepEqual(stream.messages, ["cold"]);
    } finally { stream.closeEvents(true); }
  }
});

test("transient cold event-stream failure retries once before sending and connects live", async () => {
  const stream = coldEventStreamHarness();
  const calls = [];
  const { run, env } = sendHarness({
    session: { id: "cold" }, sessionIdRef: { current: "cold" },
    EventStreamConnectionError: stream.EventStreamConnectionError,
    ensureEventsConnected: stream.ensureEventsConnected,
    sendAgentCommand: async (sid, command) => {
      calls.push(["POST", sid, command.idempotencyKey]);
      return { sessionId: sid, commandId: "receipt" };
    },
    waitForPromptSettlement: (sid, runId) => calls.push(["settle", sid, runId]),
  });
  const sending = run("transient cold drop");
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(stream.sources.length, 1);
    stream.sources[0].readyState = 2;
    stream.sources[0].onerror();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stream.sources.length, 2, "a transient transport failure retries once before falling back");
    assert.deepEqual(calls, []);
    stream.sources[1].connected();
    assert.equal(await sending, true);
    assert.deepEqual(calls, [["POST", "cold", env.saved.id]]);
    assert.deepEqual(stream.messages, ["cold"]);
    assert.deepEqual(stream.warnings.map(item => ({ status: item.status, reason: item.reason, attempt: item.attempt, willRetry: item.willRetry })), [
      { status: "closed", reason: "transport_error", attempt: 1, willRetry: true },
    ]);
  } finally { stream.closeEvents(true); }
});

test("first send submits once on a failed cold handshake and restarts only observation", async () => {
  const stream = coldEventStreamHarness();
  const calls = [];
  const { run, env } = sendHarness({
    session: { id: "cold" }, sessionIdRef: { current: "cold" },
    EventStreamConnectionError: stream.EventStreamConnectionError,
    ensureEventsConnected: stream.ensureEventsConnected,
    sendAgentCommand: async (sid, command) => {
      calls.push(["POST", sid, command.idempotencyKey]);
      return { sessionId: sid, commandId: "receipt" };
    },
    waitForPromptSettlement: (sid, runId) => calls.push(["settle", sid, runId, env.promptSubmissionRef.current.commandId]),
  });
  const sending = run("first while cold");
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(stream.sources.length, 1);
    stream.sources[0].readyState = 2;
    stream.sources[0].onerror();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(stream.sources.length, 2);
    stream.sources[1].readyState = 2;
    stream.sources[1].onerror();
    assert.equal(await sending, true);
    assert.deepEqual(calls, [["POST", "cold", env.saved.id], ["settle", "cold", 1, "receipt"]]);
    assert.equal(stream.sources.length, 3);
    stream.sources[2].connected();
    assert.deepEqual(stream.messages, ["cold"]);
    assert.deepEqual(stream.warnings.map(item => ({ reason: item.reason, attempt: item.attempt, willRetry: item.willRetry })), [
      { reason: "transport_error", attempt: 1, willRetry: true },
      { reason: "transport_error", attempt: 2, willRetry: false },
    ]);
  } finally { stream.closeEvents(true); }
});

test("event-stream close reasons distinguish manual/unmount stops from replacement", async () => {
  for (const reason of ["manual", "unmount"]) {
    const stream = coldEventStreamHarness();
    const pending = stream.ensureEventsConnected("cold");
    await new Promise(resolve => setImmediate(resolve));
    if (reason === "unmount") stream.env.viewMountedRef.current = false;
    stream.closeEvents(true, reason);
    await assert.rejects(pending, error => error instanceof stream.EventStreamConnectionError && error.status === "closed" && error.reason === reason);
    assert.equal(stream.sources.length, 1, `${reason} close must not trigger a retry`);
  }

  // Replacing an in-flight connection while staying on the same session follows the replacement cleanly.
  const replaced = coldEventStreamHarness();
  const pending = replaced.ensureEventsConnected("cold");
  await new Promise(resolve => setImmediate(resolve));
  replaced.closeEvents(true, "replaced");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(replaced.sources.length, 2);
  replaced.sources[1].connected();
  await pending;
  assert.deepEqual(replaced.warnings.map(item => ({ reason: item.reason, willRetry: item.willRetry })), [
    { reason: "replaced", willRetry: true },
  ]);
  replaced.closeEvents(true);
});

test("workflow, queued resume, model switch, and slash commands degrade non-blockingly on EventStreamConnectionError", async () => {
  // 1. Workflow action starting a run still POSTs and restores observation when SSE fails.
  let workflowConnectAttempts = 0;
  let workflowPosted = 0;
  const workflowHarness = promptSubmissionHarness({
    ensureEventsConnected: async () => {
      workflowConnectAttempts += 1;
      if (workflowConnectAttempts === 1) throw new RealEventStreamConnectionError("closed", "transport_error");
    },
    fetch: async (_url, options) => {
      if (options?.method === "POST") {
        assert.equal(JSON.parse(options.body).uiLocale, "zh-CN");
        workflowPosted += 1;
        return { ok: true, status: 200, json: async () => ({ snapshot: { sessionId: "session-a", mode: "goal" }, promptStarted: true, commandId: "cmd-wf" }) };
      }
      return { ok: true, status: 200, json: async () => ({ running: true, state: { runtime: "idle" }, promptCommand: { commandId: "cmd-wf", status: "completed" } }) };
    },
  });
  await workflowHarness.handleWorkflowAction({ action: "approve", runId: "plan", expectedRevision: 2 });
  assert.equal(workflowPosted, 1);
  assert.equal(workflowConnectAttempts, 2, "workflow action reopens observation in the background after POST");

  // 2. Queued resume still sends mutation and restores observation when SSE fails.
  let resumeConnectAttempts = 0;
  let resumeSent = 0;
  const resumeHarness = promptSubmissionHarness({
    ensureEventsConnected: async () => {
      resumeConnectAttempts += 1;
      if (resumeConnectAttempts === 1) throw new RealEventStreamConnectionError("closed", "transport_error");
    },
  });
  await resumeHarness.resumeQueuedInput(
    { commandId: "queued-1", targetSessionId: "session-a", idempotencyKey: "idem-1", acceptedAt: 10 },
    async () => ({ value: "hello", files: [], images: [] }),
    async () => { resumeSent += 1; return { commandId: "queued-1", status: "queued" }; },
  );
  assert.equal(resumeSent, 1);
  assert.equal(resumeConnectAttempts, 2, "queued resume reopens observation after sending mutation");

  // 3. Cold-session model switch still runs set_model even if initial SSE handshake fails.
  const { runModelChange } = await createJiti(import.meta.url).import("../lib/model-change-coordinator.ts");
  const modelCallback = source.slice(source.indexOf("  const handleModelChange = useCallback"), source.indexOf("  const handleCompact = useCallback"));
  const modelJs = ts.transpileModule(modelCallback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let modelConnectAttempts = 0;
  const modelEvents = [];
  const modelEnv = {
    useCallback: fn => fn, runModelChange, isNew: false, sessionIdRef: { current: "session" },
    observeEventStreamNonBlocking,
    ensureEventsConnected: async () => {
      modelConnectAttempts += 1;
      throw new RealEventStreamConnectionError("closed", "transport_error");
    },
    sendAgentCommand: async (_sid, command) => { modelEvents.push(command.type); return { compacted: false }; },
    setCurrentModelOverride: model => modelEvents.push(model),
    loadSession: async () => {}, refreshContextUsage: async () => {},
    agentRunningRef: { current: false }, bashRunningRef: { current: false }, closeEvents() {},
    addNotice() {}, newSessionDefaultModel: null, setNewSessionModel() {}, t: key => key,
  };
  const changeModel = new Function("env", `with(env) { ${modelJs}; return handleModelChange; }`)(modelEnv);
  assert.equal(await changeModel("openai", "gpt-5"), true);
  assert.deepEqual(modelEvents, ["set_model", { provider: "openai", modelId: "gpt-5" }]);
  assert.equal(modelConnectAttempts, 2);

  // 4. observeEventStreamNonBlocking catches EventStreamConnectionError and rethrows unexpected errors.
  assert.equal(await observeEventStreamNonBlocking(async () => { throw new RealEventStreamConnectionError("timeout", "timeout"); }, "s", () => true), false);
  await assert.rejects(observeEventStreamNonBlocking(async () => { throw new Error("unexpected"); }, "s", () => true), /unexpected/);
  assert.equal(await observeEventStreamNonBlocking(async () => { throw new Error("ignored-after-unmount"); }, "s", () => false), false);
  assert.match(commandSource, /observeEventStreamNonBlocking\(initial\.connectModelEvents, sid/);
  assert.match(commandSource, /if \(needsModelStream && !modelStreamReady\) void initial\.connectModelEvents\(sid\)\.catch/);
});

test("first-send recovery does not reopen after switch or admit a stopped preparation", async () => {
  for (const boundary of ["navigate", "stop"]) {
    let close;
    const calls = [];
    const h = sendHarness({
      ensureEventsConnected: () => new Promise((_resolve, reject) => { close = reject; }),
      sendAgentCommand: async (sid, command) => { calls.push(["POST", sid, command.idempotencyKey]); },
      waitForPromptSettlement: () => calls.push(["settle"]),
    });
    const sending = h.run("retain original");
    await new Promise(resolve => setImmediate(resolve));
    if (boundary === "navigate") h.env.viewMountedRef.current = false;
    else h.env.cancelledPromptRunIdRef.current = h.env.promptRunIdRef.current;
    close(new h.env.EventStreamConnectionError("closed"));
    assert.equal(await sending, boundary === "navigate");
    assert.deepEqual(calls, boundary === "navigate" ? [["POST", "session", h.env.saved.id]] : []);
  }
});

test("cancelled preparation and replaced SSE connections cannot restart a prompt", () => {
  const sendSource = source.slice(source.indexOf("const handleSend"), source.indexOf("const executeBash ="));
  assert.match(sendSource, /await uploadPromptMaterialFiles\(materialFiles\)[\s\S]*?if \(!isCurrentPrompt\(\)\) return/);
  assert.match(sendSource, /await observePrompt\(sid\);\s*if \(!isCurrentPrompt\(\)\) return/);
  assert.match(sendSource, /await observePrompt\(session.id\);\s*if \(!isCurrentPrompt\(\)\) return/);
  assert.match(sendSource, /if \(viewMountedRef.current && !\(error instanceof EventStreamConnectionError\)\) throw error/);
  assert.match(source, /if \(eventSourceRef.current !== es\) return/);
  assert.match(source, /if \(cancelledPromptRunIdRef.current === promptRunIdRef.current\) return/);
});

test("keeps the first prompt as the new-session title and restores failed material drafts", () => {
  const sendSource = source.slice(
    source.indexOf("  const handleSend = useCallback"),
    source.indexOf("  const executeBash = useCallback"),
  );
  assert.ok(sendSource.indexOf("promoteNewSession(0, displayMessage.slice(0, 2_000))") < sendSource.indexOf("await observePrompt(sid)"));
  assert.match(sendSource, /uploadPromptMaterialFiles\(materialFiles\)/);
  assert.match(sendSource, /await savePendingPrompt\(recovery\)/);
  assert.match(sendSource, /recoveryDraft/);
});

test("refreshes context usage during streaming and after assistant messages", () => {
  const reconcileSource = source.slice(
    source.indexOf("const reconcileAgentState"),
    source.indexOf("// Recovery net for missed SSE events"),
  );
  const messageUpdateSource = source.slice(
    source.indexOf('case "message_update"'),
    source.indexOf('case "message_end"'),
  );
  const messageEndSource = source.slice(
    source.indexOf('case "message_end"'),
    source.indexOf('case "tool_execution_start"'),
  );

  assert.ok(
    reconcileSource.indexOf("setContextUsage(state.contextUsage ?? null)")
      < reconcileSource.indexOf("if (busy || !agentRunningRef.current) return"),
  );
  assert.match(messageUpdateSource, /CONTEXT_USAGE_REFRESH_MS/);
  assert.match(messageUpdateSource, /refreshContextUsage\(sessionIdRef\.current\)/);
  assert.match(messageEndSource, /completed\?\.role === "assistant"[\s\S]*refreshContextUsage/);
});

test("background child subscription stays open after the foreground finishes and closes on unmount", () => {
  let closed = 0;
  const env = { useCallback: callback => callback, backgroundSubagentsRef: { current: true }, eventSourceRef: { current: { close() { closed++; } } } };
  const callback = source.slice(source.indexOf("  const closeEvents = useCallback"), source.indexOf("  const connectEvents = useCallback"));
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const close = new Function("env", `with(env) { ${js}; return closeEvents; }`)(env);
  close(); assert.equal(closed, 0);
  close(true); assert.equal(closed, 1); assert.equal(env.eventSourceRef.current, null);
});

test("background completion hydrates durable history but stale polls cannot settle a new foreground run", async () => {
  for (const boundary of ["run", "event", "preparing", "session", "unmount"]) {
    let poll, cleanup;
    const calls = [], listeners = new Map();
    const env = {
      backgroundSubagents: true, backgroundSubagentsRef: { current: true }, sessionIdRef: { current: "parent" },
      promptRunIdRef: { current: 1 }, phaseEventRevisionRef: { current: 0 }, preparingPromptRunIdRef: { current: null },
      promptSubmissionRef: { current: null }, agentRunningRef: { current: false },
      ensureEventsConnected: async () => {}, closeEvents: () => calls.push("close"),
      finishPromptWithoutStream: async () => calls.push("finish"), loadSession: async () => calls.push("load"),
      setBackgroundSubagents: active => calls.push(active), AGENT_STATE_RECONCILE_MS: 2500, AbortSignal,
      fetch: async () => ({ ok: true, json: async () => ({ state: { subagentsRunning: true } }) }),
      useEffect: callback => { cleanup = callback(); },
      window: { setInterval: callback => { poll = callback; return 1; }, clearInterval() {}, addEventListener: (key, value) => listeners.set(key, value), removeEventListener: key => listeners.delete(key) },
      document: { visibilityState: "visible", addEventListener: (key, value) => listeners.set(key, value), removeEventListener: key => listeners.delete(key) },
    };
    const effect = source.slice(source.indexOf("  // A background child outlives"), source.indexOf("  const resumeQueuedInput = useCallback"));
    const js = ts.transpileModule(effect, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function("env", `with(env) { ${js} }`)(env);
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(calls, []);
    let release;
    env.fetch = () => new Promise(resolve => { release = resolve; }); poll();
    await new Promise(resolve => setImmediate(resolve));
    if (boundary === "run") env.promptRunIdRef.current++;
    if (boundary === "event") env.phaseEventRevisionRef.current++;
    if (boundary === "preparing") env.preparingPromptRunIdRef.current = 1;
    if (boundary === "session") env.sessionIdRef.current = "other";
    if (boundary === "unmount") cleanup();
    release({ ok: true, json: async () => ({ state: { subagentsRunning: false } }) });
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(calls, [], boundary);
    if (boundary !== "unmount") {
      env.sessionIdRef.current = "parent"; env.preparingPromptRunIdRef.current = null;
      env.fetch = async () => ({ ok: true, json: async () => ({ state: { subagentsRunning: false } }) }); poll();
      await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(calls, [false, "close", "load"]);
      assert.equal(env.backgroundSubagentsRef.current, false);
      cleanup();
    }
    assert.equal(listeners.size, 0);
  }
});

function compactionRecoveryHarness() {
  const end = "  }, [agentRunning, closeEvents, isCompacting, loadSession]);";
  const effect = source.slice(source.indexOf("  // A manual compaction"), source.indexOf(end) + end.length);
  let cleanup, poll;
  const calls = [];
  const listeners = new Map();
  const env = {
    nestedCallsStore: new NestedToolCallsStore(), statsRefreshSequence: { current: 0 },
    isCompacting: true, agentRunning: false,
    sessionIdRef: { current: "session-a" }, phaseEventRevisionRef: { current: 0 },
    agentRunningRef: { current: false }, bashRunningRef: { current: false }, manualCompactionPendingRef: { current: false },
    response: { state: { isCompacting: true, compactionStartedAt: 100_000 } },
    fetch: async () => ({ ok: true, json: async () => env.response }),
    useEffect: callback => { cleanup = callback(); },
    setCompactionStartedAt: value => calls.push(["startedAt", value]), setIsCompacting: value => calls.push(["active", value]),
    closeEvents: () => calls.push(["close"]), loadSession: async sid => calls.push(["load", sid]),
    AGENT_STATE_RECONCILE_MS: 2500, AbortSignal,
    window: {
      setInterval: callback => { poll = callback; return 1; }, clearInterval() {},
      addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name),
    },
    document: { visibilityState: "visible", addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) },
  };
  const js = ts.transpileModule(effect, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  new Function("env", `with(env) { ${js} }`)(env);
  return { env, calls, listeners, poll: () => poll(), cleanup: () => cleanup() };
}

test("manual compaction recovers its original clock and settles after a missed end event", async () => {
  const h = compactionRecoveryHarness();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls, [["startedAt", 100_000]]);
  h.env.response = { state: { isCompacting: false, compactionStartedAt: null } };
  h.env.manualCompactionPendingRef.current = true;
  h.poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.calls.length, 1, "a command awaiting admission/response stays locked");
  h.env.manualCompactionPendingRef.current = false;
  h.listeners.get("online")();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.slice(1), [["active", false], ["startedAt", null], ["close"], ["load", "session-a"]]);
  h.cleanup();
  assert.equal(h.listeners.size, 0);
});

test("old compaction snapshots cannot overwrite newer events or a switched-away view", async () => {
  for (const boundary of ["event", "unmount", "session"]) {
    const h = compactionRecoveryHarness();
    await new Promise(resolve => setImmediate(resolve));
    let release;
    h.env.fetch = () => new Promise(resolve => { release = resolve; });
    h.poll();
    if (boundary === "event") h.env.phaseEventRevisionRef.current += 1;
    if (boundary === "session") h.env.sessionIdRef.current = "session-b";
    if (boundary === "unmount") h.cleanup();
    release({ ok: true, json: async () => ({ state: { isCompacting: false } }) });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.calls, [["startedAt", 100_000]], boundary);
    h.cleanup();
  }
});

test("browser tool execution does not force open the workspace panel", () => {
  const start = source.indexOf('case "tool_execution_start"');
  const toolSource = source.slice(start, source.indexOf('case "queue_update"', start));
  assert.match(toolSource, /case "tool_execution_start":\s*case "tool_execution_end":/);
  assert.doesNotMatch(toolSource, /dispatchEvent|piora:show-browser|piora:open-agent-browser/);
  assert.match(toolSource, /setAgentPhase/);
  assert.match(toolSource, /if \(event\.toolName === "browser"\) refreshBrowserPreview\(sessionIdRef\.current\)/);
});

test("browser refresh only reaches subscribed readers in the executing session", async () => {
  const { refreshBrowserPreview, subscribeBrowserPreview } = await createJiti(import.meta.url).import("../lib/browser/preview-signals.ts");
  const seen = [];
  const stopCard = subscribeBrowserPreview("A", () => seen.push("card"));
  const stopPanel = subscribeBrowserPreview("A", () => seen.push("panel"));
  const stopOther = subscribeBrowserPreview("B", () => seen.push("other"));
  refreshBrowserPreview("A");
  stopCard();
  refreshBrowserPreview("A");
  stopPanel();
  refreshBrowserPreview("A");
  stopOther();
  assert.deepEqual(seen, ["card", "panel", "panel"]);
});

test("shows steering and follow-up messages in the composer tray immediately", () => {
  const steerSource = source.slice(
    source.indexOf("  const handleSteer = useCallback"),
    source.indexOf("  const handlePromptWithStreamingBehavior = useCallback"),
  );
  const promptSource = source.slice(
    source.indexOf("  const handlePromptWithStreamingBehavior = useCallback"),
    source.indexOf("  const handleFollowUp = useCallback"),
  );
  const followUpSource = source.slice(
    source.indexOf("  const handleFollowUp = useCallback"),
    source.indexOf("  const handleAbortCompaction = useCallback"),
  );

  assert.match(steerSource, /setQueuedMessages[\s\S]*appendQueuedMessage\(current, "steering", message\)[\s\S]*await sendAgentCommand/);
  assert.match(steerSource, /catch[\s\S]*removeLastQueuedMessage\(current, "steering", message\)/);
  assert.match(promptSource, /queueKind = behavior === "steer" \? "steering" : "followUp"/);
  assert.match(promptSource, /setQueuedMessages[\s\S]*appendQueuedMessage\(current, queueKind, message\)/);
  assert.match(followUpSource, /setQueuedMessages[\s\S]*appendQueuedMessage\(current, "followUp", message\)[\s\S]*await sendAgentCommand/);
});

test("waits for the session scroll container before consuming the initial bottom scroll", () => {
  const scrollEffectSource = source.slice(
    source.indexOf("// Loading may publish the message array"),
    source.indexOf("// Load model list"),
  );

  assert.match(scrollEffectSource, /if \(!viewVisible \|\| loading \|\| messages\.length === 0\) return/);
  assert.match(scrollEffectSource, /startInitialBottomPin\(\)/);
  assert.match(scrollEffectSource, /\[viewVisible, messages\.length, agentRunning, liveOutputAutoScrollEnabled, loading,/);
});

test("pins a newly selected session to the bottom while async content settles", () => {
  const pinSource = source.slice(
    source.indexOf("const startInitialBottomPin"),
    source.indexOf("const handleScrollToBottom"),
  );
  const userIntentSource = source.slice(
    source.indexOf("const markUserScrollIntent"),
    source.indexOf("const handleScrollPositionChange"),
  );

  assert.match(pinSource, /followChatBottom\(container, \(\) => scrollToBottom\("instant"\)\)/);
  const jumpSource = source.slice(source.indexOf("const handleScrollToBottom"), source.indexOf("const scrollSentPromptToBottom"));
  assert.match(jumpSource, /startInitialBottomPin\(\)/);
  assert.match(userIntentSource, /stopInitialBottomPin\(\)/);
});

test("keeps live session output pinned to the newest content before paint", async () => {
  const livePinStart = source.lastIndexOf(
    "useLayoutEffect(() => {",
    source.indexOf("const isFollowingLiveOutput"),
  );
  const livePinSource = source.slice(
    livePinStart,
    source.indexOf("// Loading may publish the message array"),
  );

  assert.match(livePinSource, /if \(!viewVisible \|\| !liveOutputAutoScrollEnabled \|\| \(!agentRunning && !bashRunning\) \|\| loading\) return/);
  assert.match(livePinSource, /scrollToBottom\("instant"\)/);
  assert.match(livePinSource, /if \(!liveOutputFollowRef\.current \|\| pendingScrollToUserRef\.current\) return false/);
  assert.match(livePinSource, /measureChatContentScrollHeight\(container\) > promptTop \+ container\.clientHeight/);
  assert.match(livePinSource, /const stopObservingLayout = observeChatBottomLayout\(\s*container,\s*\(\) => scrollToBottom\("instant"\),\s*isFollowingLiveOutput,\s*\);\s*if \(isFollowingLiveOutput\(\)\) scrollToBottom\("instant"\);\s*return stopObservingLayout/);
  assert.doesNotMatch(livePinSource, /requestAnimationFrame|setTimeout/);
  const followSource = await readFile(new URL("../lib/chat-bottom-follow.ts", import.meta.url), "utf8");
  assert.match(followSource, /registerBottomFollower\(container, \{ isActive: isFollowing, pin: update \}\)/);
  assert.match(followSource, /new ResizeObserver\(update\)/);
  assert.match(followSource, /container\.addEventListener\("load", update, true\)/);
  assert.match(followSource, /unregister\?\.\(\);\s*resize\.disconnect\(\);\s*container\.removeEventListener\("load", update, true\)/);
  assert.match(source, /completionScrollAllowedRef\.current && liveOutputAutoScrollEnabled/);
});

test("manual scrolling pauses live follow until jump-to-latest resumes it", () => {
  const scrollIntentSource = source.slice(
    source.indexOf("const markUserScrollIntent"),
    source.indexOf("// Load session on mount"),
  );
  const jumpSource = source.slice(
    source.indexOf("const handleScrollToBottom"),
    source.indexOf("const scrollSentPromptToBottom"),
  );

  assert.match(scrollIntentSource, /event instanceof WheelEvent/);
  assert.match(scrollIntentSource, /isChatScrollRailTarget\(container, target\)/);
  assert.match(scrollIntentSource, /getChatWheelDirection\(container, event\)/);
  assert.match(scrollIntentSource, /liveOutputFollowRef\.current = false/);
  assert.match(scrollIntentSource, /setLiveOutputFollowPaused\(true\)/);
  assert.match(jumpSource, /liveOutputFollowRef\.current = true/);
  assert.match(jumpSource, /setLiveOutputFollowPaused\(false\)/);
  assert.match(source, /case "agent_start":[\s\S]*liveOutputFollowRef\.current = true;[\s\S]*setLiveOutputFollowPaused\(false\)/);
  assert.match(source, /window\.addEventListener\("pointerdown", markUserScrollIntent, \{ capture: true, passive: true \}\)/);
  assert.match(source, /window\.addEventListener\("wheel", markUserScrollIntent, \{ capture: true, passive: true \}\)/);
});

test("clamps the native chat scroller before it enters the live tail spacer", () => {
  const clampSource = source.slice(
    source.indexOf("const clampLiveTailScroll"),
    source.indexOf("const markUserScrollIntent"),
  );
  const positionChangeSource = source.slice(
    source.indexOf("const handleScrollPositionChange"),
    source.indexOf("// Load session on mount"),
  );
  const keydownSource = source.slice(
    source.indexOf("const onKeyDown = (event: KeyboardEvent)"),
    source.indexOf("window.addEventListener(\"pointerdown\""),
  );

  assert.match(clampSource, /clampLiveTailScrollPosition\(container, liveTailPinnedScrollTopRef\.current\)/);
  assert.match(positionChangeSource, /if \(clampLiveTailScroll\(\)\) return/);
  assert.match(keydownSource, /scrollLiveTailKey\(container, event, liveTailPinnedScrollTopRef\.current\)/);
});


test("nested live events stay under their parent and cancellation rejects late child events", () => {
  const h = promptSubmissionHarness();
  h.env.agentRunningRef.current = true; h.env.messages = [];
  h.handleAgentEvent({ type: "tool_execution_start", toolCallId: "root/0", parentToolCallId: "root", toolName: "read" });
  h.handleAgentEvent({ type: "tool_execution_update", toolCallId: "root/0", parentToolCallId: "root", partialResult: { content: [{ type: "text", text: "progress" }] } });
  assert.deepEqual(h.env.messages, [], "child output must not create a transcript message");
  assert.equal(h.env.nestedCallsStore.getSnapshot("root").calls[0].status, "running");
  h.env.cancelledPromptRunIdRef.current = h.env.promptRunIdRef.current;
  h.env.nestedCallsStore.finish();
  h.handleAgentEvent({ type: "tool_execution_end", toolCallId: "root/0", parentToolCallId: "root", isError: false });
  assert.equal(h.env.nestedCallsStore.getSnapshot("root").calls[0].status, "unfinished");
  h.env.nestedCallsStore.reset();
});

test("whole-session stats reject delayed responses across refreshes and run boundaries", async () => {
  const handler = source.slice(source.indexOf("  const refreshContextUsage = useCallback"), source.indexOf("  // Reconcile client streaming state"));
  const requests = [], snapshots = [];
  const env = { editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [], useCallback: callback => callback, promptRunIdRef: { current: 1 }, sessionIdRef: { current: "session" }, statsRefreshSequence: { current: 0 },
    fetch: () => new Promise(resolve => requests.push(resolve)), setSessionStatsOverride: stats => snapshots.push(stats), setContextUsage() {} };
  const js = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const refresh = new Function("env", `with(env) { ${js}; return refreshContextUsage; }`)(env);
  const response = cost => ({ ok: true, json: async () => ({ state: { stats: { cost } } }) });
  const first = refresh("session"), second = refresh("session");
  requests[1](response(2)); await second;
  requests[0](response(1)); await first;
  assert.deepEqual(snapshots, [{ cost: 2 }]);
  const oldRun = refresh("session"); env.promptRunIdRef.current++;
  requests[2](response(3)); await oldRun;
  assert.deepEqual(snapshots, [{ cost: 2 }]);
});


test("shell progress replaces cumulative snapshots and final result settles the same card", () => {
  const h = promptSubmissionHarness();
  h.env.agentRunningRef.current = true;
  h.env.messages = [];
  for (const text of ["first line", "first line\nsecond line"]) {
    h.handleAgentEvent({ type: "tool_execution_update", toolCallId: "shell-live", toolName: "powershell",
      partialResult: { content: [{ type: "text", text }] } });
    assert.equal(h.env.messages.length, 1);
    assert.equal(h.env.messages[0].content[0].text, text);
    assert.equal(h.env.messages[0].isStreaming, true);
  }
  h.handleAgentEvent({ type: "message_end", message: { role: "toolResult", toolCallId: "shell-live", toolName: "powershell",
    content: [{ type: "text", text: "first line\nsecond line\ndone" }] } });
  assert.equal(h.env.messages.length, 1);
  assert.equal(h.env.messages[0].content[0].text, "first line\nsecond line\ndone");
  assert.notEqual(h.env.messages[0].isStreaming, true);
});


test("queue submissions reuse only the matching open model event stream", async () => {
  const callback = source.slice(source.indexOf("  const ensureEventsConnected = useCallback"), source.indexOf("  const respondToExtensionUi = useCallback"));
  const calls = [];
  const original = { readyState: 1, url: 'http://localhost/api/agent/session/events?transport=delta', close() { calls.push('closed-original'); } };
  const env = { editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [], useCallback: callback => callback, EventSource: { OPEN: 1 }, eventSourceRef: { current: original }, eventHandshakeRef: { current: null },
    connectEvents: async sid => { calls.push(sid); return { status: 'connected', source: { readyState: 1 } }; },
    sessionIdRef: { current: 'session' }, promptRunIdRef: { current: 1 },
    agentRunningRef: { current: false }, bashRunningRef: { current: false },
    closeEvents() { env.eventSourceRef.current.close(); env.eventSourceRef.current = null; },
    EventStreamConnectionError: Error,
  };
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const { ensureEventsConnected: ensure, connectActionEvents } = new Function('env',
    'with(env) { ' + js + '; return { ensureEventsConnected, connectActionEvents }; }')(env);
  await ensure('session');
  assert.deepEqual(calls, [], 'queuing must not close or replace the current model stream');
  await ensure('other');
  assert.deepEqual(calls, ['other'], 'an open stream from another session cannot be reused');
  original.readyState = 0;
  await ensure('session');
  assert.deepEqual(calls, ['other', 'session'], 'a disconnected stream must be connected before sending');

  original.readyState = 1;
  const releaseShared = await connectActionEvents('session');
  releaseShared();
  assert.equal(env.eventSourceRef.current, original, 'an approval must leave an existing model stream open');
  await assert.rejects(connectActionEvents('other'), /Session changed/);
  env.eventSourceRef.current = null;
  env.connectEvents = async sid => {
    const source = { readyState: 1, url: '/api/agent/' + sid + '/events?transport=delta&include=commands',
      close() { calls.push('closed-action'); } };
    env.eventSourceRef.current = source;
    return { status: 'connected', source };
  };
  const releaseIdle = await connectActionEvents('session');
  releaseIdle();
  releaseIdle();
  assert.equal(env.eventSourceRef.current, null);
  assert.deepEqual(calls, ['other', 'session', 'closed-action'], 'release an idle approval stream exactly once');
  const releaseDuringRun = await connectActionEvents('session');
  const shared = env.eventSourceRef.current;
  env.promptRunIdRef.current++;
  releaseDuringRun();
  assert.equal(env.eventSourceRef.current, shared, 'a subsequent prompt takes ownership of the connection');
});


test("queue receipts do not replace the live transcript before its run settles", () => {
  const start = source.indexOf('    onFinished: record => {');
  const body = source.slice(start + '    onFinished: '.length, source.indexOf('\n  });', start)).trim().replace(/,$/, '');
  const calls = [];
  const env = { sessionIdRef: {current:'session'}, agentRunningRef:{current:true}, promptRunIdRef:{current:1},
    loadSession: (...args)=>calls.push(['load',...args]), waitForPromptSettlement: (...args)=>calls.push(['settle',...args]) };
  const js = ts.transpileModule('const callback = '+body+';', {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  const callback = new Function('env','with(env){'+js+';return callback;}')(env);
  callback({targetSessionId:'session',status:'completed'});
  callback({targetSessionId:'session',status:'cancelled'});
  assert.equal(calls.filter(call=>call[0]==='load').length,0,'ordinary queue acknowledgements cannot overwrite ongoing messages with a disk snapshot');
  assert.equal(calls.filter(call=>call[0]==='settle').length,2);
  env.agentRunningRef.current=false;
  callback({targetSessionId:'session',status:'completed'});
  assert.equal(calls.filter(call=>call[0]==='load').length,1,'idle receipts still refresh durable history');
  callback({targetSessionId:'other',status:'completed'});
  assert.equal(calls.filter(call=>call[0]==='load').length,1);
});

function editNavigationHarness(overrides = {}) {
  const callback = source.slice(source.indexOf("  const handleNavigate = useCallback"), source.indexOf("  const handleRewindRecovery = useCallback"));
  const events = [];
  const env = { editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [], useCallback: fn => fn, sessionIdRef: { current: "session" }, agentRunningRef: { current: false }, bashRunningRef: { current: false }, isCompacting: false,
    t: key => key, sendAgentCommand: async () => { events.push("navigate"); return {}; }, loadContext: async () => { events.push("context"); return true; }, setActiveLeafId: id => events.push(id),
    notifySessionHistoryChanged: id => events.push(`preview:${id}`), ...overrides };
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return { navigate: new Function("env", `with(env) { ${js}; return handleNavigate; }`)(env), events };
}
test("edit navigation waits for server success and context, and propagates failure without changing the leaf", async () => {
  const ok = editNavigationHarness(); assert.equal(await ok.navigate("parent"), true); assert.deepEqual(ok.events, ["navigate", "context", "parent", "preview:session"]);
  const rejected = editNavigationHarness({ sendAgentCommand: async () => { throw new Error("provider unavailable"); } });
  await assert.rejects(rejected.navigate("parent"), /provider unavailable/); assert.deepEqual(rejected.events, []);
  const cancelled = editNavigationHarness({ sendAgentCommand: async () => ({ cancelled: true }) });
  assert.equal(await cancelled.navigate("parent"), false); assert.deepEqual(cancelled.events, []);
  const failed = editNavigationHarness({ loadContext: async () => false });
  await assert.rejects(failed.navigate("parent"), /history.loadError/); assert.deepEqual(failed.events, ["navigate"]);
});
test("historical context excludes unconfirmed recovery copies without deleting them", async () => {
  const callback = source.slice(source.indexOf("  const loadContext = useCallback"), source.indexOf("  const promoteNewSession = useCallback"));
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const pending = [{ id: "pending" }];
  const env = { editedBranchRef: { current: null }, activeLeafId: null, data: null, entryIds: [], useCallback: fn => fn, promptRunIdRef: { current: 1 }, historyRevisionRef: { current: 0 }, sessionIdRef: { current: "session" }, URLSearchParams,
    chatHistoryUrl, forgetSessionHistory() {},
    fetch: async () => ({ ok: true, json: async () => ({ context: { messages: ["ancestor"], entryIds: ["parent"] } }) }),
    readPendingPrompts: async () => pending, mergePendingPrompts: () => ({ messages: ["ancestor", "later failure"], entryIds: ["parent", ""], confirmedIds: [] }),
    setMessages: value => { env.messages = value; }, setEntryIds: value => { env.ids = value; }, setModelChanges: value => { env.modelChanges = value; }, confirmPendingPrompts: async ids => { assert.deepEqual(ids, []); } };
  const load = new Function("env", `with(env) { ${js}; return loadContext; }`)(env);
  assert.equal(await load("session", "parent"), true); assert.deepEqual(env.messages, ["ancestor"]); assert.deepEqual(env.ids, ["parent"]);
  assert.deepEqual(env.modelChanges, [], "a historical branch clears unrelated switch notices");
  assert.equal(await load("session", null), true); assert.deepEqual(env.messages, ["ancestor", "later failure"]); assert.equal(pending.length, 1);
});

test("edit then failed send and repeated reload retain the new branch and only its recovery message", async () => {
  const { mergePendingPrompts } = await createJiti(import.meta.url).import("../lib/prompt-recovery.ts");
  const pending = [{ id: "old-failure", scope: "session", branchAnchorId: "old-leaf", message: { role: "user", content: "old failure", timestamp: 2 }, draft: { value: "old failure", images: [], files: [] } }];
  const selection = { current: null };
  const nav = editNavigationHarness({ activeLeafId: "old-leaf", data: { leafId: "old-leaf" }, editedBranchRef: selection,
    readPendingPrompts: async () => pending, savePendingPrompt: async () => {} });
  assert.equal(await nav.navigate("parent"), true);
  const send = sendHarness({ entryIds: ["parent"], sendAgentCommand: async () => { throw new Error("provider unavailable"); } });
  assert.equal(await send.run("edited message"), false);
  assert.equal(send.env.saved.branchAnchorId, "parent");
  pending.push(send.env.saved);
  const ancestor = { role: "assistant", content: [], timestamp: 1 };
  const oldDisk = { leafId: "old-leaf", context: { messages: [ancestor, { role: "user", content: "abandoned" }], entryIds: ["parent", "old-leaf"] } };
  const h = sessionLoadHarness({ editedBranchRef: selection, mergePendingPrompts, readPendingPrompts: async () => pending,
    fetch: async () => ({ ok: true, json: async () => ({ context: { messages: [ancestor], entryIds: ["parent"] } }) }) });
  h.env.history = Promise.resolve(oldDisk);
  for (let i = 0; i < 3; i++) {
    await h.run("session", false, false, { id: "session", modified: "one" });
    assert.equal(h.env.setErrorValue, null);
    assert.equal(h.env.setActiveLeafIdValue, "parent");
    assert.equal(h.env.setMessagesValue.length, 2);
    assert.equal(h.env.setMessagesValue[1].clientPromptId, send.env.saved.id);
  }
  assert.equal(pending.length, 2, "branch changes do not delete recovery bytes");
});

test("editing a failed prompt replaces its visible row even when the replacement send fails", async () => {
  const failed = { role: "user", clientPromptId: "original", content: "before", sendError: "error" };
  const h = sendHarness({ messages: [failed, { role: "user", clientPromptId: "unrelated", content: "before", sendError: "error" }], entryIds: ["", ""], sendAgentCommand: async () => { throw Object.assign(new h.env.AgentCommandError("still unavailable"), { status: 409 }); } });
  assert.equal(await h.run("after", undefined, undefined, undefined, ["original"]), false);
  assert.equal(h.env.messages.length, 2);
  assert.equal(h.env.messages[0].content, "after");
  assert.equal(h.env.messages[0].sendError, "still unavailable");
  assert.equal(h.env.messages[1].clientPromptId, "unrelated");
  assert.deepEqual(h.env.saved.draft.retryOfPromptIds, ["original"]);
});

test("edit-from-here rewinds each failed position and archives only its suffix with full recovery bytes retained", async () => {
  const callback = source.slice(source.indexOf("  const handleRewindRecovery = useCallback"), source.indexOf("  const handleLeafChange = useCallback"));
  const js = ts.transpileModule(callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const index of [0, 1, 2]) {
    const messages = [0, 1, 2].map(i => ({ role: "user", clientPromptId: `test${i}`, content: `test${i}`, recoveryDraft: { value: `test${i}`, images: [{ data: "image", mimeType: "image/png" }], files: [] } }));
    const archived = [];
    const env = { useCallback: fn => fn, messages, entryIds: ["", "", ""], agentRunningRef: { current: false }, bashRunningRef: { current: false }, isCompacting: false,
      t: key => key, sessionIdRef: { current: "session" }, historyRevisionRef: { current: 0 }, sessionLoadAbortRef: { current: null }, handleNavigate: async () => { throw new Error("local failures need no server navigation"); },
      dismissPendingPrompt: async id => archived.push(id), setMessages: value => { env.visible = value; }, setEntryIds: value => { env.ids = value; } };
    const rewind = new Function("env", `with(env) { ${js}; return handleRewindRecovery; }`)(env);
    assert.equal(await rewind(messages[index]), true);
    assert.deepEqual(env.visible, messages.slice(0, index));
    assert.deepEqual(archived, messages.slice(index).map(message => message.clientPromptId));
    assert.equal(messages[index].recoveryDraft.images[0].data, "image");
  }
});
