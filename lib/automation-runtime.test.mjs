import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { AutomationStore } = await jiti.import("./automation-store.ts");
const { AutomationRuntime } = await jiti.import("./automation-runtime.ts");

async function waitFor(predicate, timeout = 3_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for automation runtime state");
}

test("manual project runs persist a terminal failure instead of disappearing", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-automation-runtime-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new AutomationStore(root);
  const missingCwd = path.join(root, "missing-project");
  const automation = await store.create({
    kind: "cron", name: "Missing project", prompt: "Inspect it.",
    rrule: "RRULE:FREQ=HOURLY;INTERVAL=1", timezone: "UTC",
    target: { type: "project", cwd: missingCwd }, notificationPolicy: "failed_runs_only",
  });
  const runtime = new AutomationRuntime({ store, disableTimer: true });
  const accepted = await runtime.runNow(automation.id);
  assert.equal(accepted.status, "queued");
  const failed = await waitFor(() => store.listRuns(automation.id).find((run) => run.id === accepted.id && run.status === "failed"));
  assert.match(failed.error, /does not exist|ENOENT/);
  assert.equal(store.pendingNotifications()[0].status, "failed");
});

test("a missing chat pauses after three attempts across restarts with a single rebind alert", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-missing-chat-"));
  const previous = globalThis.__pioraSessionMessageRouter;
  t.after(() => {
    globalThis.__pioraSessionMessageRouter = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const store = new AutomationStore(root);
  const job = await store.create({ kind: "heartbeat", name: "Monitor", prompt: "Check the PR. Pause once merged.",
    target: { type: "session", sessionId: "deleted" }, rrule: "FREQ=MINUTELY;INTERVAL=5", timezone: "UTC" });
  const attempts = [];
  globalThis.__pioraSessionMessageRouter = {
    async dispatchSessionMessage(input) { attempts.push(input); throw new Error("Session not found."); },
  };
  for (let i = 1; i <= 3; i++) {
    const now = store.get(job.id).nextRunAt;
    assert.ok(now);
    const runtime = new AutomationRuntime({ store: new AutomationStore(root), now: () => now, disableTimer: true });
    await runtime.tick();
    await waitFor(() => store.listRuns(job.id).filter(run => run.status === "failed").length === i);
    assert.equal(store.pendingNotifications().length, i < 3 ? 0 : 1);
  }
  const paused = store.get(job.id);
  assert.equal(paused.status, "PAUSED");
  assert.equal(paused.pauseReason, "missing-session");
  assert.equal(paused.nextRunAt, null);
  const notice = store.pendingNotifications()[0];
  assert.equal(notice.failureCount, 3);
  assert.equal(notice.pauseReason, "missing-session");
  await new AutomationRuntime({ store, now: () => paused.updatedAt + 86_400_000, disableTimer: true }).tick();
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].content, job.prompt);
  assert.ok(attempts[0].promptSuffix.includes("action=pause and id=" + job.id));
  const rebound = await store.update(job.id, { status: "ACTIVE", target: { type: "session", sessionId: "live" } }, paused.updatedAt + 100);
  assert.equal(rebound.pauseReason, undefined);
  assert.ok(rebound.nextRunAt > rebound.updatedAt);
  assert.equal(store.pendingNotifications().length, 0);
});

test("a monitor can pause precisely its own schedule on confirmed closure through the registered tool", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-monitor-stop-"));
  const previousStore = globalThis.__pioraAutomationStore;
  const previousRouter = globalThis.__pioraSessionMessageRouter;
  t.after(() => {
    globalThis.__pioraAutomationStore = previousStore;
    globalThis.__pioraSessionMessageRouter = previousRouter;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { default: registerAutomations } = await jiti.import("../extensions/piora-automations.ts");
  const tools = [];
  registerAutomations({ registerTool: tool => tools.push(tool) });
  const tool = tools.find(item => item.name === "piora_automation");
  const store = new AutomationStore(root);
  globalThis.__pioraAutomationStore = store;
  const job = await store.create({ kind: "heartbeat", name: "Check build", prompt: "Monitor the PR. Stop once merged.",
    target: { type: "session", sessionId: "monitor" }, rrule: "FREQ=MINUTELY;INTERVAL=5", timezone: "UTC" });
  const context = { sessionManager: { getSessionId: () => "monitor", getCwd: () => process.cwd() } };
  let now = job.nextRunAt, dispatched = 0;
  globalThis.__pioraSessionMessageRouter = {
    async dispatchSessionMessage(input) {
      dispatched++;
      const id = /action=pause and id=([a-z0-9-]+)/.exec(input.promptSuffix)?.[1];
      assert.equal(id, job.id);
      // Simulate the model verifying a merged PR, then use the actual extension tool.
      await tool.execute("stop-monitor", { action: "pause", id }, undefined, undefined, context);
      return { commandId: "accepted" };
    },
    async getCommand() { return { status: "completed" }; },
  };
  const runtime = new AutomationRuntime({ store, now: () => now, disableTimer: true });
  await runtime.tick();
  await waitFor(() => !store.unfinishedRuns().length);
  assert.equal(store.get(job.id).latestRun.status, "succeeded");
  assert.equal(store.get(job.id).status, "PAUSED");
  assert.equal(store.get(job.id).nextRunAt, null);
  now += 86_400_000;
  await runtime.tick();
  assert.equal(dispatched, 1);
});

test("a delayed scheduler catches up once, advances past now, and does not burst", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-automation-catchup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new AutomationStore(root);
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  let now = base;
  const automation = await store.create({
    kind: "cron", name: "Catch up", prompt: "Inspect it.",
    rrule: "RRULE:FREQ=MINUTELY;INTERVAL=5", timezone: "UTC",
    target: { type: "project", cwd: path.join(root, "missing-project") }, notificationPolicy: "never",
  }, base);
  assert.equal(automation.nextRunAt, base + 5 * 60_000);

  now = base + 32 * 60_000;
  const runtime = new AutomationRuntime({ store, now: () => now, disableTimer: true });
  await runtime.tick();
  await waitFor(() => store.listRuns(automation.id)[0]?.status === "failed");
  assert.equal(store.listRuns(automation.id).length, 1);
  assert.equal(store.listRuns(automation.id)[0].caughtUpThrough, now);
  assert.equal(store.pendingNotifications().length, 0);
  const advanced = store.get(automation.id);
  assert.ok(advanced.nextRunAt > now);
  assert.ok(advanced.nextRunAt <= now + 5 * 60_000);

  await runtime.tick();
  assert.equal(store.listRuns(automation.id).length, 1);
});

test("restart reconciles receipts, resumes only unstarted work, and never duplicates an effect or notification", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-reconcile-"));
  const store = new AutomationStore(root);
  const previous = globalThis.__pioraSessionMessageRouter;
  t.after(() => {
    globalThis.__pioraSessionMessageRouter = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const now = 1_800_000_000_000;
  const jobs = new Map(), journal = new Map(), dispatched = [], resumed = [], cancelled = [];
  for (const name of ["new", "stale", "queued", "paused", "completed", "cancelled", "dispatching", "running", "lost", "modified", "wrong-target"]) {
    const job = await store.create({
      kind: "heartbeat", name, prompt: "Check progress.", target: { type: "session", sessionId: name },
      rrule: "RRULE:FREQ=HOURLY;INTERVAL=1", timezone: "UTC", notificationPolicy: "always",
    }, now);
    jobs.set(name, job);
    const run = await store.startRun(job.id, now, name === "stale" ? now - 90_000_000 : now);
    if (["new", "stale"].includes(name)) continue;
    // A process can stop after the journal commits and before the scheduler sees the command ID.
    await store.updateRun(run.id, { status: "running", sessionId: name, startedAt: now, ...(name === "completed" ? {} : { commandId: "id-" + name }) });
    if (name === "lost") continue;
    if (name === "modified") await store.update(job.id, { prompt: "Replace prompt." }, now + 1);
    const key = `automation:${job.id}:${run.id}`;
    journal.set(key, { commandId: "id-" + name, targetSessionId: name === "wrong-target" ? "another" : name,
      idempotencyKey: key, source: "system", delivery: "next_turn", content: job.prompt,
      queuePaused: name === "paused", status: ["modified", "paused"].includes(name) ? "queued" : name === "wrong-target" ? "completed" : name });
  }
  globalThis.__pioraSessionMessageRouter = {
    async readSubmission(_session, key) { return journal.get(key); },
    async findSubmissionReceipt(session, key, confirmed) {
      assert.equal(confirmed, journal.get(key).commandId);
      resumed.push(session); return journal.get(key);
    },
    async getCommand() { return { status: "completed" }; },
    async dispatchSessionMessage(input) { dispatched.push(input.targetSessionId); return { commandId: "created" }; },
    async cancelCommand(id) { cancelled.push(id); },
  };
  const instance = new AutomationRuntime({ store, now: () => now + 100, disableTimer: true });
  await instance.recover();
  await waitFor(() => !store.unfinishedRuns().length);
  const outcomes = Object.fromEntries([...jobs].map(([name, job]) => [name, store.listRuns(job.id)[0].status]));
  assert.deepEqual(outcomes, { new: "succeeded", stale: "interrupted", queued: "succeeded", paused: "cancelled",
    completed: "succeeded", cancelled: "cancelled", dispatching: "interrupted", running: "interrupted",
    lost: "interrupted", modified: "cancelled", "wrong-target": "interrupted" });
  assert.equal(store.listRuns("completed")[0].commandId, "id-completed");
  const notices = store.pendingNotifications();
  assert.equal(notices.length, 8);
  assert.equal(new Set(notices.map(n => n.runId)).size, 8);
  await instance.recover();
  assert.deepEqual(dispatched, ["new"]);
  assert.deepEqual(resumed, ["queued"]);
  assert.deepEqual(cancelled, ["id-paused", "id-modified"]);
  assert.deepEqual(store.pendingNotifications(), notices);
});

test("editing or removing a queued job during recovery does not leave it stuck or transfer history to a namesake", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piora-claim-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new AutomationStore(root), now = Date.now();
  const def = { kind: "heartbeat", name: "test", prompt: "Check progress.", target: { type: "session", sessionId: "kept" },
    rrule: "RRULE:FREQ=HOURLY;INTERVAL=1", timezone: "UTC", notificationPolicy: "always" };
  const job = await store.create(def, now);
  const pending = await store.startRun(job.id, now, now);
  await store.update(job.id, { prompt: "Changed" }, now);
  assert.equal(await store.claimQueuedRun(pending.id, now + 10, true), false);
  assert.equal(store.get(job.id).running, false);
  assert.equal(store.listRuns(job.id)[0].status, "cancelled");
  const other = await store.startRun(job.id, now + 11, now + 11);
  await store.remove(job.id);
  const replacement = await store.create(def, now + 12);
  assert.notEqual(replacement.id, job.id);
  assert.equal(await store.claimQueuedRun(other.id, now + 13, true), false);
  assert.equal(store.listRuns(replacement.id).length, 0);
});
