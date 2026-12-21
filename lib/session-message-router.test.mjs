import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { SessionMessageRouter } = await jiti.import("./session-message-router.ts");
const { SessionControlStore } = await jiti.import("./session-control-store.ts");
const { SessionCommandEventHub } = await jiti.import("./session-command-events.ts");
const { resetSessionInboxesForTests, getSessionInboxRegistry, sessionCommandBytes } = await jiti.import("./session-inbox.ts");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const removeTempRoot = (root) => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });

async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!await predicate()) {
    if (Date.now() >= deadline) assert.fail(`Timed out after ${timeoutMs}ms`);
    await wait(20);
  }
}

class FakeSession {
  constructor(id, delay = 25, firstRunGate) {
    this.sessionId = id;
    this.delay = delay;
    this.firstRunGate = firstRunGate;
    this.events = new Set();
    this.destroyListeners = new Set();
    this.starts = [];
    this.active = false;
    this.runId = undefined;
  }
  isAlive() { return true; }
  isRunning() { return this.active; }
  getActivePromptRunId() { return this.runId; }
  getTaskRuntimeSnapshot() { return { id: this.sessionId, runtime: this.active ? "running" : "idle", pendingApproval: false, lastPromptFailed: false }; }
  onEvent(listener) { this.events.add(listener); return () => this.events.delete(listener); }
  onDestroy(listener) { this.destroyListeners.add(listener); return () => this.destroyListeners.delete(listener); }
  emit(event) { for (const listener of this.events) listener(event); }
  async startTrackedPrompt(input) {
    this.active = true;
    this.runId = `run-${this.starts.length + 1}`;
    this.starts.push({ ...input, startedAt: Date.now(), runId: this.runId });
    this.emit({ type: "prompt_started", commandId: input.commandId, runId: this.runId });
    const finish = () => {
      this.active = false;
      this.starts.at(-1).finishedAt = Date.now();
      this.emit({ type: "prompt_done", commandId: input.commandId, runId: this.runId });
      this.runId = undefined;
    };
    if (this.starts.length === 1 && this.firstRunGate) void this.firstRunGate.then(finish);
    else setTimeout(finish, this.delay);
    return { accepted: true, sessionId: this.sessionId, commandId: input.commandId, runId: this.runId };
  }
}

function makeRouter(root, sessions) {
  const store = new SessionControlStore({ root });
  const events = new SessionCommandEventHub(store);
  return new SessionMessageRouter({
    store,
    events,
    resolver: async (sessionId) => ({ session: sessions.get(sessionId), realSessionId: sessionId, cwd: process.cwd() }),
  });
}

test("workflow selection is snapshotted in the durable queue and reaches the admitted prompt", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-workflow-"));
  try {
    const session = new FakeSession("workflow-selection");
    session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const workflow = { mode: "goal", turnBudget: 2 };
    const submission = { targetSessionId: session.sessionId, content: "Keep the full objective", source: "ui", idempotencyKey: "workflow-queue", uiLocale: "zh-CN", workflow };
    const receipt = await router.dispatchSessionMessage(submission);
    const retry = await router.dispatchSessionMessage({ ...submission, uiLocale: "en" });
    assert.equal(retry.commandId, receipt.commandId);
    workflow.mode = "agent";
    workflow.turnBudget = 99;
    assert.deepEqual(new SessionControlStore({ root }).loadCommands(session.sessionId)[0].workflow, { mode: "goal", turnBudget: 2 });
    await waitFor(() => session.events.size > 0);
    session.active = false;
    session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    assert.deepEqual(session.starts[0].workflow, { mode: "goal", turnBudget: 2 });
    assert.equal(session.starts[0].uiLocale, "zh-CN", "a retry after switching languages preserves the admitted submission");
    assert.equal(session.starts[0].message, "Keep the full objective");
    await router.resumeSession(session.sessionId);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("workflow execution decisions are idempotent and a queued cancellation prevents admission", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-workflow-action-"));
  try {
    const session = new FakeSession("workflow-action");
    session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const workflowAction = { action: "approve", runId: "plan-1", expectedRevision: 4 };
    const input = { targetSessionId: session.sessionId, content: "Execute approved plan", source: "ui", delivery: "next_turn", idempotencyKey: "workflow:workflow-action:plan-1:4:approve", workflowAction };
    const [first, retry] = await Promise.all([router.dispatchSessionMessage(input), router.dispatchSessionMessage(input)]);
    assert.equal(first.commandId, retry.commandId);
    assert.deepEqual(new SessionControlStore({ root }).loadCommands(session.sessionId)[0].workflowAction, workflowAction);
    await router.cancelPromptSubmission({ targetSessionId: session.sessionId, idempotencyKey: input.idempotencyKey });
    session.active = false;
    session.emit({ type: "session_idle" });
    await router.resumeSession(session.sessionId);
    assert.equal((await router.getCommand(first.commandId)).status, "cancelled");
    assert.equal(session.starts.length, 0);
    await assert.rejects(router.dispatchSessionMessage({ ...input, source: "system", idempotencyKey: "untrusted-action" }), /workflow execution/i);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("revision feedback is durable, idempotent and admitted exactly once", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-revision-"));
  try {
    const session = new FakeSession("revision-feedback"); session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const feedback = "Add checks\nand retain all requirements.";
    const workflowAction = { action: "revise", runId: "plan-1", expectedRevision: 4, feedback };
    const input = { targetSessionId: session.sessionId, content: feedback, source: "ui", delivery: "next_turn", idempotencyKey: "revision-1", workflowAction };
    const [first, retry] = await Promise.all([router.dispatchSessionMessage(input), router.dispatchSessionMessage(input)]);
    assert.equal(first.commandId, retry.commandId);
    const persisted = new SessionControlStore({ root }).loadCommands(session.sessionId)[0];
    assert.equal(persisted.content, feedback);
    assert.deepEqual(persisted.workflowAction, workflowAction);
    await assert.rejects(router.dispatchSessionMessage({ ...input, content: "different", idempotencyKey: "mismatch" }), /workflow execution/i);
    await assert.rejects(router.dispatchSessionMessage({ ...input, source: "system", idempotencyKey: "untrusted" }), /workflow execution/i);
    await assert.rejects(router.dispatchSessionMessage({ ...input, workflowAction: { ...workflowAction, feedback: undefined }, idempotencyKey: "missing" }), /workflow execution/i);
    await waitFor(() => session.events.size > 0);
    session.active = false; session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(first.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    assert.equal(session.starts.length, 1);
    assert.equal(session.starts[0].message, feedback);
    assert.deepEqual(session.starts[0].workflowAction, workflowAction);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("a cancelled revision attempt does not prevent an explicit retry", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-revision-retry-"));
  try {
    const session = new FakeSession("revision-retry"); session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const feedback = "Keep the checks";
    const base = { targetSessionId: session.sessionId, content: feedback, source: "ui", delivery: "next_turn" };
    const makeInput = submissionId => ({ ...base, idempotencyKey: `workflow:revision-retry:plan-1:4:revise:${submissionId}`,
      workflowAction: { action: "revise", runId: "plan-1", expectedRevision: 4, feedback, submissionId } });
    const firstInput = makeInput("first");
    const first = await router.dispatchSessionMessage(firstInput);
    await router.cancelPromptSubmission({ targetSessionId: session.sessionId, idempotencyKey: firstInput.idempotencyKey });
    const second = await router.dispatchSessionMessage(makeInput("second"));
    assert.notEqual(first.commandId, second.commandId);
    await waitFor(() => session.events.size > 0);
    session.active = false; session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(second.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    assert.equal((await router.getCommand(first.commandId)).status, "cancelled");
    assert.equal(session.starts.length, 1);
    assert.equal(session.starts[0].message, feedback);
    assert.equal(session.starts[0].workflowAction.submissionId, "second");
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("restart interrupts every uncompleted workflow execution decision instead of replaying it", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-workflow-restart-"));
  try {
    const store = new SessionControlStore({ root });
    for (const action of ["approve", "resume", "revise"]) {
      for (const status of ["accepted", "queued", "dispatching", "delivered", "running"]) {
        const session = new FakeSession(`workflow-restart-${action}-${status}`);
        const commandId = `cmd-${action}-${status}`;
        const workflowAction = { action, runId: "saved-workflow", expectedRevision: 4, ...(action === "revise" ? { feedback: "Execute workflow" } : {}) };
        await store.appendCommand({ commandId, idempotencyKey: commandId, targetSessionId: session.sessionId, content: "Execute workflow", delivery: "next_turn", source: "ui", acceptedAt: Date.now(), status, runId: "dead-process-run", workflowAction });
        const router = makeRouter(root, new Map([[session.sessionId, session]]));
        await router.resumeSession(session.sessionId);
        const recovered = await router.getCommand(commandId);
        assert.equal(recovered.status, "interrupted", `${action}/${status}`);
        assert.deepEqual(recovered.workflowAction, workflowAction);
        assert.equal(recovered.errorCode, "RUN_INTERRUPTED");
        assert.equal(session.starts.length, 0, `${action}/${status} must not start a model`);
        assert.equal(store.loadCommands(session.sessionId)[0].status, "interrupted");
      }
    }
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("journal reload preserves a workflow decision with a proven live matching run", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-workflow-live-"));
  const previousSessions = globalThis.__piSessions;
  try {
    const session = new FakeSession("workflow-still-live"); session.active = true; session.runId = "live-run";
    globalThis.__piSessions = new Map([[session.sessionId, session]]);
    const store = new SessionControlStore({ root });
    await store.appendCommand({ commandId: "cmd-live-decision", idempotencyKey: "live-decision", targetSessionId: session.sessionId, content: "Execute", delivery: "next_turn", source: "ui", acceptedAt: Date.now(), status: "running", runId: session.runId, workflowAction: { action: "approve", runId: "plan", expectedRevision: 2 } });
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    await router.operationWindow(session.sessionId);
    assert.equal((await router.getCommand("cmd-live-decision")).status, "running");
    assert.equal(session.starts.length, 0);
  } finally { globalThis.__piSessions = previousSessions; resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("task timing survives journal reload and does not include time waiting in the queue", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-timing-"));
  try {
    const session = new FakeSession("session-timing", 35);
    session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "timed work", source: "ui", idempotencyKey: "timing" });
    assert.equal((await router.getCommand(receipt.commandId)).taskTiming, null);
    await waitFor(() => session.events.size > 0);
    await wait(50);
    const releasedAt = Date.now();
    session.active = false;
    session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    const record = new SessionControlStore({ root }).loadCommands(session.sessionId)[0];
    assert.equal(record.taskTiming.commandId, receipt.commandId);
    assert.equal(record.taskTiming.sessionId, session.sessionId);
    assert.ok(record.taskTiming.startedAt >= releasedAt);
    assert.ok(record.taskTiming.finishedAt >= session.starts[0].finishedAt);
    assert.equal(record.taskTiming.outcome, "completed");
    const events = router.listEvents(session.sessionId);
    assert.deepEqual(events.findLast(event => event.type === "command_completed").taskTiming, record.taskTiming);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("restart never counts offline time for interrupted or requeued task timers", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-timing-restart-"));
  try {
    const store = new SessionControlStore({ root });
    for (const status of ["running", "dispatching"]) {
      const sessionId = `timing-${status}`;
      const taskTiming = { commandId: status, sessionId, startedAt: 1000 };
      await store.appendCommand({ commandId: status, idempotencyKey: status, targetSessionId: sessionId, content: "work", delivery: "next_turn", source: "ui", acceptedAt: 500, status, taskTiming });
      await makeRouter(root, new Map()).operationWindow(sessionId);
      const saved = store.loadCommands(sessionId)[0];
      if (status === "running") {
        assert.equal(saved.status, "interrupted");
        assert.deepEqual(saved.taskTiming, { ...taskTiming, outcome: "interrupted" });
      } else {
        assert.equal(saved.status, "queued");
        assert.equal(saved.taskTiming, null);
      }
    }
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("terminal provider failures retain their reason in automation command history", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-model-error-"));
  try {
    const session = new FakeSession("session-model-error", 10);
    const emit = session.emit.bind(session);
    session.emit = (event) => {
      if (event.type === "prompt_done") emit({ ...event, type: "prompt_error", errorMessage: "402 Payment Required" });
      emit(event);
    };
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "scheduled task", source: "system", idempotencyKey: "automation-error" });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "failed");
    await router.resumeSession(session.sessionId);
    const command = await router.getCommand(receipt.commandId);
    assert.equal(command.errorMessage, "402 Payment Required");
    assert.equal(command.errorCode, "PROMPT_ERROR");
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("queued work resumes when stop cleanup reaches idle after prompt_done", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-stop-cleanup-"));
  try {
    const session = new FakeSession("session-stop-cleanup", 10);
    session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "after cleanup", source: "ui", idempotencyKey: "after-cleanup" });
    await waitFor(() => session.events.size > 0);
    session.emit({ type: "prompt_done" });
    await wait(20);
    assert.equal(session.starts.length, 0, "no overlapping run during cleanup");
    session.active = false;
    session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    assert.equal(session.starts.length, 1);
    await router.resumeSession(session.sessionId);
  } finally {
    removeTempRoot(root);
  }
});

test("one Session drains next_turn messages FIFO while two Sessions overlap", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-test-"));
  const firstRuns = Promise.withResolvers();
  try {
    const sessionA = new FakeSession("session-a", 35, firstRuns.promise);
    const sessionB = new FakeSession("session-b", 35, firstRuns.promise);
    const sessions = new Map([["session-a", sessionA], ["session-b", sessionB]]);
    const router = makeRouter(root, sessions);
    const completed = new Set();
    const completionReceipts = [];
    const unsubscribes = ["session-a", "session-b"].map((sessionId) => router.subscribeEvents(sessionId, (event) => {
      if (event.type === "command_completed" && event.commandId) completed.add(event.commandId);
      if (event.type === "prompt_done" && event.commandId) completionReceipts.push(new SessionControlStore({ root }).loadCommands(sessionId).find((command) => command.commandId === event.commandId)?.status);
    }));
    const [first, parallel] = await Promise.all([
      router.dispatchSessionMessage({ targetSessionId: "session-a", content: "one", source: "ui", idempotencyKey: "a-1" }),
      router.dispatchSessionMessage({ targetSessionId: "session-b", content: "parallel", source: "system", idempotencyKey: "b-1" }),
    ]);
    await waitFor(() => sessionA.isRunning() && sessionB.isRunning());
    // Enqueue both next turns in receipt order while the earlier runs remain active.
    const second = await router.dispatchSessionMessage({ targetSessionId: "session-a", content: "two", source: "room", roomContext: { roomId: "room-a", messageId: "message-a" }, idempotencyKey: "a-2" });
    const third = await router.dispatchSessionMessage({ targetSessionId: "session-a", content: "three", source: "system", idempotencyKey: "a-3" });
    assert.ok(sessionA.isRunning() && sessionB.isRunning(), "both sessions run concurrently while the next tasks queue");
    assert.deepEqual(sessionA.starts.map((item) => item.message), ["one"]);
    firstRuns.resolve();
    const receipts = [first, second, third, parallel];
    await waitFor(() => receipts.every(({ commandId }) => completed.has(commandId)));
    unsubscribes.forEach((unsubscribe) => unsubscribe());
    assert.equal(receipts[0].sessionId, "session-a");
    assert.deepEqual(sessionA.starts.map((item) => item.message), ["one", "two", "three"]);
    assert.equal(sessionB.starts.length, 1);
    await Promise.all([...sessions.keys()].map((sessionId) => router.resumeSession(sessionId)));
    assert.ok(completionReceipts.length > 0);
    assert.ok(completionReceipts.every((status) => status === "completed"), "completion notifications follow durable command status");
  } finally {
    firstRuns.resolve();
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("a material-only prompt is accepted and its reference reaches the Session runtime", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-material-"));
  try {
    const session = new FakeSession("session-material", 10);
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: session.sessionId,
      content: "",
      materials: [{ id: "12345678-1234-4123-8123-123456789abc" }],
      source: "ui",
      idempotencyKey: "material-only",
    });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    // Join the fire-and-forget drain before deleting its journal. The terminal
    // status is persisted just before the worker releases its final Windows
    // filesystem access.
    await router.resumeSession(session.sessionId);
    assert.equal(receipt.accepted, true);
    assert.deepEqual(session.starts[0].materials, [{ id: "12345678-1234-4123-8123-123456789abc" }]);
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("an image-only prompt is accepted and reaches the Session runtime", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-image-only-"));
  try {
    const session = new FakeSession("session-image-only", 10);
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const image = { type: "image", mimeType: "image/png", data: "YWJj" };
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: session.sessionId,
      content: "",
      images: [image],
      source: "ui",
      idempotencyKey: "image-only",
    });

    assert.equal(receipt.accepted, true);
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    // Join the fire-and-forget drain before deleting its journal. The terminal
    // status can become observable just before the worker releases its final
    // Windows filesystem access.
    await router.resumeSession(session.sessionId);
    assert.deepEqual(session.starts[0].images, [image]);
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("idempotency returns the original command and does not execute twice", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-idempotency-"));
  try {
    const session = new FakeSession("session-dedupe", 10);
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const first = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "same", source: "system", idempotencyKey: "same-key" });
    const duplicates = await Promise.all(Array.from({ length: 100 }, () => router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "same", source: "system", idempotencyKey: "same-key" })));
    await waitFor(async () => (await router.getCommand(first.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    assert.ok(duplicates.every((duplicate) => duplicate.commandId === first.commandId && duplicate.idempotent === true));
    assert.equal(session.starts.length, 1);
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("queued commands survive a router restart and resume", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-recovery-"));
  try {
    const session = new FakeSession("session-recovery", 10);
    session.active = true;
    session.runId = "existing";
    const sessions = new Map([[session.sessionId, session]]);
    const router = makeRouter(root, sessions);
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "recover me", source: "system", idempotencyKey: "recover-1" });
    assert.equal(receipt.status, "queued");
    resetSessionInboxesForTests();
    session.active = false;
    session.runId = undefined;
    const restored = makeRouter(root, sessions);
    await restored.resumeSession(session.sessionId);
    await wait(50);
    assert.equal(session.starts.at(-1).message, "recover me");
    assert.equal((await restored.getCommand(receipt.commandId)).status, "completed");
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("an upgrade interrupts persisted commands from the retired remote feature without dispatching them", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-retired-"));
  try {
    const session = new FakeSession("session-retired-remote");
    const store = new SessionControlStore({ root });
    for (const status of ["accepted", "queued", "dispatching", "running"]) {
      await store.appendCommand({
        commandId: "retired-" + status,
        idempotencyKey: "retired-" + status,
        targetSessionId: session.sessionId,
        content: "Old queued input",
        delivery: "next_turn",
        source: "remote",
        acceptedAt: Date.now(),
        status,
      });
    }
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    await router.resumeSession(session.sessionId);
    assert.deepEqual(session.starts, []);
    for (const status of ["accepted", "queued", "dispatching", "running"]) {
      const record = await router.getCommand("retired-" + status);
      assert.equal(record.status, "interrupted");
      assert.equal(record.content, "Old queued input");
    }
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("cancelCommand removes only the addressed queued command", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-exact-cancel-"));
  try {
    const session = new FakeSession("session-exact-cancel", 10);
    session.active = true;
    session.runId = "unrelated-ui-run";
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const target = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "cancel this", source: "room", roomContext: { roomId: "room-a", messageId: "message-a" }, idempotencyKey: "cancel-target" });
    const survivor = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "keep this", source: "ui", idempotencyKey: "cancel-survivor" });
    const receipt = await router.cancelCommand(target.commandId);
    assert.equal(receipt.commandId, target.commandId);
    assert.equal((await router.getCommand(target.commandId)).status, "cancelled");
    assert.equal((await router.getCommand(survivor.commandId)).status, "queued");
    assert.equal(session.active, true, "the unrelated active UI prompt must not be aborted");
    session.active = false;
    session.runId = undefined;
    await router.resumeSession(session.sessionId);
    await waitFor(async () => (await router.getCommand(survivor.commandId)).status === "completed");
    assert.deepEqual(session.starts.map((item) => item.message), ["keep this"]);
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});

test("accepts log-sized prompts up to the shared 256 KiB command limit", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-size-"));
  try {
    const session = new FakeSession("session-large", 10);
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const content = "x".repeat(70 * 1024);
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: session.sessionId,
      content,
      source: "ui",
      idempotencyKey: "large-accepted",
    });
    assert.equal(receipt.accepted, true);
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    assert.equal(session.starts[0].message.length, content.length);

    await assert.rejects(
      router.dispatchSessionMessage({
        targetSessionId: session.sessionId,
        content: "x".repeat(256 * 1024 + 1),
        source: "ui",
        idempotencyKey: "large-rejected",
      }),
      (error) => error?.code === "SESSION_MESSAGE_TOO_LARGE" && /256 KiB/.test(error.message),
    );
    // Join the fire-and-forget drain before deleting its journal. On Windows,
    // deleting the directory while the final status append is still settling
    // can produce a misleading ENOENT/EPERM after every assertion has passed.
    await router.resumeSession(session.sessionId);
  } finally {
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});


test("editing pauses a durable queue entry across restart and saves with attachments intact", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-queue-edit-"));
  try {
    const session = new FakeSession("queue-edit", 10);
    session.active = true;
    const sessions = new Map([[session.sessionId, session]]);
    let router = makeRouter(root, sessions);
    const image = { type: "image", mimeType: "image/png", data: "YWJj" };
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "original", source: "ui", idempotencyKey: "edit", images: [image], promptSuffix: "Attached local file: D:/notes.txt" });
    const paused = await router.queuedInputAction(session.sessionId, receipt.commandId, "pause");
    assert.equal(paused.queuePaused, true);
    await router.resumeSession(session.sessionId);
    resetSessionInboxesForTests();
    router = makeRouter(root, sessions);
    session.active = false;
    await router.resumeSession(session.sessionId);
    assert.equal(session.starts.length, 0, "a reload cannot send a half-edited message");
    const restored = await router.getCommand(receipt.commandId);
    assert.equal(restored.queuePaused, true);
    await assert.rejects(router.queuedInputAction(session.sessionId, receipt.commandId, "edit", "x".repeat(300000), restored.revision), { code: "SESSION_MESSAGE_TOO_LARGE" });
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("durable-only recovery rolls back failed resume admission and can retry", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-recovery-admission-"));
  try {
    const session = new FakeSession("recovery-admission", 10); session.active = true;
    const store = new SessionControlStore({ root });
    const router = new SessionMessageRouter({ store, events: new SessionCommandEventHub(store), resolver: async () => ({ session, realSessionId: session.sessionId }) });
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "recover me", source: "ui", idempotencyKey: "recover" });
    await router.queuedInputAction(session.sessionId, receipt.commandId, "pause");
    const registry = getSessionInboxRegistry();
    registry.removeCommand(session.sessionId, receipt.commandId);
    const appendStatus = store.appendStatus.bind(store);
    store.appendStatus = async () => { throw new Error("disk write failed"); };
    await assert.rejects(router.queuedInputAction(session.sessionId, receipt.commandId, "resume"), /disk write failed/);
    assert.equal(registry.get(session.sessionId).queue.length, 0);
    assert.equal(registry.get(session.sessionId).queuedBytes, 0);
    assert.equal((await router.getCommand(receipt.commandId)).queuePaused, true);
    assert.equal(store.findByCommandId(receipt.commandId).queuePaused, true);
    store.appendStatus = appendStatus;
    const resumed = await router.queuedInputAction(session.sessionId, receipt.commandId, "edit", "edited recovery");
    assert.equal(registry.get(session.sessionId).queue.length, 1);
    assert.equal(registry.get(session.sessionId).queuedBytes, sessionCommandBytes(resumed));
    session.active = false; session.emit({ type: "session_idle" });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    assert.equal(session.starts.length, 1);
    assert.equal(session.starts[0].message, "edited recovery");
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("queue edits preserve identity and attachment references and reject stale editors", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-queue-save-"));
  try {
    const session = new FakeSession("queue-save", 10); session.active = true;
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const materials = [{ id: "12345678-1234-4123-8123-123456789abc" }];
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "old", source: "ui", idempotencyKey: "edit", materials, promptSuffix: "local path" });
    const paused = await router.queuedInputAction(session.sessionId, receipt.commandId, "pause");
    await assert.rejects(router.queuedInputAction(session.sessionId, receipt.commandId, "edit", "stale", paused.revision - 1), { code: "SESSION_BUSY" });
    const saved = await router.queuedInputAction(session.sessionId, receipt.commandId, "edit", "new query", paused.revision);
    assert.equal(saved.commandId, receipt.commandId);
    assert.equal(saved.queuePaused, false);
    assert.equal(saved.content, "new query");
    assert.deepEqual(saved.materials, materials);
    assert.equal(saved.promptSuffix, "local path");
    session.active = false; session.emit({ type: "session_idle" });
    await waitFor(() => session.starts.length === 1);
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
    assert.equal(session.starts[0].message, "new query");
    assert.deepEqual(session.starts[0].materials, materials);
    assert.equal(session.starts[0].promptSuffix, "local path");
    assert.equal(new SessionControlStore({ root }).loadCommands(session.sessionId).length, 1);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("steering promotes the original queue record exactly once and never runs it again", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-queue-steer-"));
  try {
    const session = new FakeSession("queue-steer", 10); session.active = true; session.runId = "active-run";
    const sends = []; session.send = async command => { sends.push(command); };
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const image = { type: "image", mimeType: "image/png", data: "YWJj" };
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "guide", source: "ui", idempotencyKey: "guide", images: [image], promptSuffix: "local path" });
    const result = await router.queuedInputAction(session.sessionId, receipt.commandId, "steer");
    await router.queuedInputAction(session.sessionId, receipt.commandId, "steer");
    assert.equal(result.status, "delivered");
    await sends[0].onQueueConsumed();
    assert.equal((await router.getCommand(receipt.commandId)).status, "completed");
    assert.equal(sends.length, 1);
    assert.equal(sends[0].message, "guide\n\nlocal path");
    assert.deepEqual(sends[0].images, [image]);
    assert.equal(sends[0].commandId, receipt.commandId);
    session.active = false; session.emit({ type: "session_idle" });
    await router.resumeSession(session.sessionId);
    assert.equal(session.starts.length, 0);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("queue actions never abort a message already dispatched and reject another session", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-queue-race-"));
  try {
    const session = new FakeSession("queue-race", 80);
    let aborts = 0; session.send = async () => { aborts++; };
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({ targetSessionId: session.sessionId, content: "run", source: "ui", idempotencyKey: "run" });
    await waitFor(() => session.starts.length === 1);
    for (const action of ["pause", "edit", "steer", "cancel"]) await assert.rejects(router.queuedInputAction(session.sessionId, receipt.commandId, action, "changed"), { code: "SESSION_BUSY" });
    await assert.rejects(router.queuedInputAction("other-session", receipt.commandId, "cancel"), { code: "COMMAND_NOT_FOUND" });
    assert.equal(aborts, 0);
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "completed");
    await router.resumeSession(session.sessionId);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("restoring a chat or one schedule cannot resume other automation commands", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-automation-gate-"));
  try {
    const session = new FakeSession("two-schedules", 10);
    const store = new SessionControlStore({ root });
    for (const id of ["kept", "paused", "unknown"]) {
      await store.appendCommand({ commandId: "cmd-" + id, idempotencyKey: "automation:" + id + ":1",
        targetSessionId: session.sessionId, content: id, source: "system", delivery: "next_turn",
        acceptedAt: Date.now(), status: id === "unknown" ? "dispatching" : "queued" });
    }
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    await router.resumeSession(session.sessionId);
    await router.findSubmissionReceipt(session.sessionId, "automation:paused:1", "cmd-kept");
    assert.equal(session.starts.length, 0);
    assert.equal((await router.getCommand("cmd-unknown")).status, "interrupted");
    await router.findSubmissionReceipt(session.sessionId, "automation:kept:1", "cmd-kept");
    await waitFor(() => router.listEvents(session.sessionId).some(
      event => event.commandId === "cmd-kept" && event.type === "prompt_done",
    ));
    assert.deepEqual(session.starts.map(start => start.message), ["kept"]);
    assert.equal((await router.getCommand("cmd-kept")).status, "completed");
    assert.equal((await router.getCommand("cmd-paused")).status, "queued");
    await router.cancelCommand("cmd-paused");
    assert.equal((await router.getCommand("cmd-paused")).status, "cancelled");
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("a persisted uncertain steering dispatch is interrupted after restart instead of replayed", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-queue-restart-"));
  try {
    const session = new FakeSession("queue-restart", 10);
    const store = new SessionControlStore({ root });
    await store.appendCommand({ commandId: "cmd-uncertain-steer", idempotencyKey: "uncertain", targetSessionId: session.sessionId, content: "guide", delivery: "steer", source: "ui", acceptedAt: Date.now(), status: "dispatching" });
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    await router.resumeSession(session.sessionId);
    assert.equal((await router.getCommand("cmd-uncertain-steer")).status, "interrupted");
    assert.equal(session.starts.length, 0);
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("non-router aborted prompt_done settles as interrupted with reason instead of completed", async () => {
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-nonuser-abort-"));
  try {
    const session = new FakeSession("nonuser-abort", 10);
    session.startTrackedPrompt = async (input) => {
      session.starts.push(input);
      session.active = true;
      session.runId = "run-review-deny";
      setTimeout(() => {
        session.active = false;
        session.emit({
          type: "prompt_done",
          sessionId: session.sessionId,
          commandId: input.commandId,
          runId: session.runId,
          aborted: true,
          abortReason: "tool_review_denied",
          interruption: {
            kind: "tool_review_denied",
            reason: "tool_review_denied",
            detail: "Policy blocked rm -rf",
            timestamp: Date.now(),
            hasToolProgress: false,
            resumable: false,
          },
        });
      }, 10);
      return { accepted: true, sessionId: session.sessionId, commandId: input.commandId, runId: session.runId };
    };
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: session.sessionId,
      content: "run dangerous command",
      source: "ui",
      idempotencyKey: "deny-abort-1",
    });
    await waitFor(async () => ["interrupted", "completed", "failed", "cancelled"].includes((await router.getCommand(receipt.commandId)).status));
    const command = await router.getCommand(receipt.commandId);
    assert.equal(command.status, "interrupted");
    assert.equal(command.errorCode, "TOOL_REVIEW_DENIED");
    assert.match(String(command.errorMessage ?? ""), /Policy blocked rm -rf/);
    await waitFor(() => router.listEvents(session.sessionId).some(
      event => event.commandId === receipt.commandId && event.type === "command_interrupted",
    ));
  } finally { resetSessionInboxesForTests(); removeTempRoot(root); }
});

test("MODEL_IMAGE_UNSUPPORTED preserves structured errorCode and errorDetails on prompt, steer, and follow-up", async () => {
  const { ModelImageUnsupportedError } = await jiti.import("./model-image-error.ts");
  resetSessionInboxesForTests();
  const root = mkdtempSync(join(tmpdir(), "piora-router-img-unsupported-"));
  const previousSessions = globalThis.__piSessions;
  try {
    const details = { provider: "custom", modelId: "deepseek-r1", modelName: "DeepSeek R1", imageCount: 1 };
    const session = new FakeSession("img-unsupported", 10);
    session.startTrackedPrompt = async () => { throw new ModelImageUnsupportedError(details); };
    session.send = async () => { throw new ModelImageUnsupportedError(details); };
    const router = makeRouter(root, new Map([[session.sessionId, session]]));
    const img = { type: "image", mimeType: "image/png", data: "YWJj" };

    // 1. Ordinary next_turn preflight failure preserves code + details in journal and event stream.
    const receipt = await router.dispatchSessionMessage({
      targetSessionId: session.sessionId,
      content: "describe this image",
      images: [img],
      source: "ui",
      idempotencyKey: "img-next-turn",
    });
    await waitFor(async () => (await router.getCommand(receipt.commandId)).status === "failed");
    const failed = await router.getCommand(receipt.commandId);
    assert.equal(failed.errorCode, "MODEL_IMAGE_UNSUPPORTED");
    assert.deepEqual(failed.errorDetails, details);

    // 2. Steer and follow-up must preserve MODEL_IMAGE_UNSUPPORTED and its details (not generic "Steer could not be delivered.").
    session.active = true;
    session.runId = "running-1";
    globalThis.__piSessions = new Map([[session.sessionId, session]]);
    await assert.rejects(
      () => router.steerSession({ targetSessionId: session.sessionId, content: "steer img", images: [img], source: "ui", idempotencyKey: "img-steer" }),
      (error) => error?.code === "MODEL_IMAGE_UNSUPPORTED" && error?.details?.modelId === "deepseek-r1" && /does not support image input/i.test(error.message),
    );
    await assert.rejects(
      () => router.followUpSession({ targetSessionId: session.sessionId, content: "follow img", images: [img], source: "ui", idempotencyKey: "img-followup" }),
      (error) => error?.code === "MODEL_IMAGE_UNSUPPORTED" && error?.details?.modelId === "deepseek-r1" && /does not support image input/i.test(error.message),
    );
  } finally {
    globalThis.__piSessions = previousSessions;
    resetSessionInboxesForTests();
    removeTempRoot(root);
  }
});
