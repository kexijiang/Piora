import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { createJiti } from "jiti";
const { attachmentsFit, ATTACHMENT_LIMITS } = await createJiti(import.meta.url).import("./prompt-input-policy.ts");
const { AgentCommandError } = await createJiti(import.meta.url).import("./agent-client.ts");
const { createChatCommandCatalog, parseChatInput } = await createJiti(import.meta.url).import("./chat-command-input.ts");
const { resolveRunningSendDelivery } = await createJiti(import.meta.url).import("../hooks/useRunningSendMode.ts");
const source = (await readFile(new URL("../components/ChatInput.tsx", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const start = source.indexOf("  const handleSend = useCallback");
const handler = source.slice(start, source.indexOf("  useEffect(() => {\n    submitRef", start));

function harness(onSend) {
  const files = [{ name: "notes.txt", text: "complete attachment", size: 19 }];
  const images = [{ data: "YWJj", mimeType: "image/png", previewUrl: "blob:old" }];
  const env = { useCallback: (fn) => fn, useEffect() {}, submitRef: { current: null }, sendingRef: { current: false },
    value: "full original", attachedFiles: files, attachedImages: images, sendDisabled: false, isStreaming: false, permissionSaving: false, isProcessingImages: false, isAutoModelSelection: false,
    isPending: () => false, attachmentsFit, ATTACHMENT_LIMITS, AgentCommandError, onQueueInput: undefined, commandInputOptions: {}, runningSendMode: "steer", interruptPreserveBackground: false, resolveRunningSendDelivery,
    workflow: undefined, workflowEnabled: true, DEFAULT_WORKFLOW_TURN_BUDGET: 10,
    commandCatalog: createChatCommandCatalog([]), slashCommands: undefined, createChatCommandCatalog, parseChatInput,
    setCommandInputOptions: value => { env.commandInputOptions = typeof value === "function" ? value(env.commandInputOptions) : value; },
    modelChangeCoordinatorRef: { current: { waitForIdle: async () => true } }, onBuiltinCommand: null, shouldMaterializeDirectPrompt: () => false, contextUsage: null,
    localVoiceActiveRef: { current: false }, localVoiceStopRef: { current: async () => true }, speechInsertionRef: { current: null },
    draftKeyRef: { current: "session" }, valueRef: { current: "full original" }, attachedImagesRef: { current: images }, attachedFilesRef: { current: files },
    retryOfPromptIdsRef: { current: [] },
    attachedFileToDraftFile: file => ({ ...file }),
    drafts: new Map(),
    setDraft: (key, draft) => env.drafts.set(key, draft),
    getDraft: key => env.drafts.get(key) ?? null,
    deferDraftPersistence: () => () => {},
    onSend, t: (key) => key, imageToDraftImage: ({ data, mimeType }) => ({ data, mimeType }), draftImagesToAttachedImages: (images) => images.map((image) => ({ ...image, previewUrl: `data:${image.mimeType};base64,${image.data}` })),
  };
  env.replyDraftRef = { current: { value: env.value, spans: [] } };
  env.resetReplyDraft = (draft) => { env.replyDraftRef.current = draft; env.setValue(draft.value); };
  env.setValue = (value) => { env.valueRef.current = value; };
  env.setAttachedFiles = (value) => { env.attachedFilesRef.current = value; };
  env.setAttachedImages = (value) => { env.attachedImagesRef.current = value; };
  env.setAttachmentError = (value) => { env.error = value; };
  env.clearInput = () => { env.commandInputOptions = {}; env.valueRef.current = ""; env.attachedFilesRef.current = []; env.attachedImagesRef.current = []; };
  const js = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  return { env, run: new Function("env", `with(env){${js};return handleSend;}`)(env) };
}

test("actual composer clears before local receipt and late receipts preserve newer typing", async () => {
  let release, acknowledge;
  const { env, run } = harness(async (_text, _images, _files, durable) => { acknowledge = durable; return await new Promise((resolve) => { release = resolve; }); });
  const sending = run(); await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.valueRef.current, "");
  env.valueRef.current = "new draft";
  acknowledge(); assert.equal(env.valueRef.current, "new draft");
  release(true); await sending;
  assert.equal(env.valueRef.current, "new draft");
});
test("rejected or thrown sends restore cleared originals and fresh attachment previews", async () => {
  for (const throws of [false, true]) {
    const { env, run } = harness(async (_text, _images, _files, durable) => { durable(); if (throws) throw new Error("offline"); return false; });
    await run();
    assert.equal(env.valueRef.current, "full original");
    assert.equal(env.attachedFilesRef.current[0].text, "complete attachment");
    assert.equal(env.attachedImagesRef.current[0].previewUrl, "data:image/png;base64,YWJj");
  }
});
test("a rejected steer restores text, files, images and retry identity after local acknowledgement", async () => {
  const { env, run } = harness(() => assert.fail("expected streaming submission"));
  env.isStreaming = true;
  env.onQueueInput = async (_text, _images, _files, durable) => {
    durable("rejected");
    throw new AgentCommandError("Steer requires a running Session.", 409, "STEER_REQUIRES_RUNNING_SESSION");
  };
  await run();
  assert.equal(env.error, "chatCommands.error.STEER_REQUIRES_RUNNING_SESSION");
  assert.equal(env.valueRef.current, "full original");
  assert.equal(env.attachedFilesRef.current[0].text, "complete attachment");
  assert.equal(env.attachedImagesRef.current[0].data, "YWJj");
  assert.deepEqual(env.getDraft("session").retryOfPromptIds, ["rejected"]);
  assert.deepEqual(env.retryOfPromptIdsRef.current, ["rejected"]);
});

test("failure never replaces another session's composer or subsequent input", async () => {
  for (const switchSession of [false, true]) {
    let finish;
    const { env, run } = harness(async (_text, _images, _files, durable) => { durable(); return await new Promise((resolve) => { finish = resolve; }); });
    const sending = run(); await new Promise((resolve) => setImmediate(resolve));
    if (switchSession) env.draftKeyRef.current = "other";
    else env.valueRef.current = "next message";
    finish(false); await sending;
    assert.equal(env.valueRef.current, switchSession ? "" : "next message");
  }
});

test("queued submissions clear immediately and restore failures without overwriting edited or switched drafts", async () => {
  const queuedHandler = source.slice(source.indexOf("  const sendQueued = useCallback"), source.indexOf("  const selectSlashCommand = useCallback"));
  const js = ts.transpileModule(queuedHandler, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  for (const mode of ["steer", "next_turn", "slash"]) {
    for (const outcome of ["accepted", "rejected", "thrown", "edited", "switched"]) {
      let finish;
      let count = 0;
      const files = [], images = [];
      const value = mode === "slash" ? "/skill guidance" : "stop repeating";
      const send = async () => { count += 1; return await new Promise((resolve, reject) => { finish = () => outcome === "thrown" ? reject(new Error("offline")) : resolve(outcome !== "rejected"); }); };
      const env = {
        useCallback: fn => fn, value, attachedImages: images, attachedFiles: files, sendDisabled: false,
        sendingRef: { current: false }, draftKeyRef: { current: "session" }, valueRef: { current: value },
        localVoiceActiveRef: { current: false }, localVoiceStopRef: { current: async () => true }, speechInsertionRef: { current: null },
        attachedImagesRef: { current: images }, attachedFilesRef: { current: files },
        onSteer: send, onFollowUp: send, onPromptWithStreamingBehavior: send, onQueueInput: undefined,
        handleSend: () => { throw new Error("Legacy queue must use its addressed callback"); },
        replyDraftRef: { current: { value, spans: [] } }, retryOfPromptIdsRef: { current: [] },
        resetReplyDraft: draft => { env.valueRef.current = draft.value; },
        drafts: new Map(), setDraft: (key, draft) => env.drafts.set(key, draft),
        getDraft: key => env.drafts.get(key) ?? null,
        deferDraftPersistence: () => () => {},
        clearInput: () => { env.valueRef.current = ""; }, setAttachmentError: error => { env.error = error; },
      };
      const run = new Function("env", `with(env){${js};return sendQueued;}`)(env);
      const pending = run(mode === "next_turn" ? "next_turn" : "steer");
      await run("steer");
      assert.equal(count, 1, "double submission is blocked until the queue reply");
      assert.equal(env.valueRef.current, "", "guidance clears before the queue reply");
      if (outcome === "edited") env.valueRef.current = "newer draft";
      if (outcome === "switched") env.draftKeyRef.current = "other-session";
      finish(); await pending;
      assert.equal(env.valueRef.current, outcome === "accepted" || outcome === "switched" ? "" : outcome === "edited" ? "newer draft" : value, `${mode}: ${outcome}`);
      assert.equal(env.sendingRef.current, false);
    }
  }
});

test("pending selections and over-limit recovered files never clear or submit the original draft", async () => {
  const { env, run } = harness(() => assert.fail("over-budget or pending input was sent"));
  env.isPending = () => true;
  await run();
  assert.equal(env.valueRef.current, "full original");
  env.isPending = () => false;
  env.attachedFiles[0].size = 100 * 1024 * 1024 + 1;
  await run();
  assert.equal(env.error, "chat.attachmentLimits");
  assert.equal(env.valueRef.current, "full original");
  assert.equal(env.attachedFilesRef.current.length, 1);
});
