import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createTeamTestRoom, FakeRouter, startTeamTestRun, testUuid, waitFor, withTeamTestPrompt } from "./team-test-helpers.mjs";

const root = mkdtempSync(join(tmpdir(), "piora-team-coordinator-"));
process.env.PIORA_ROOMS_ROOT = root;
const jiti = createJiti(import.meta.url);
const rooms = await jiti.import("./room-store.ts");
const stores = await jiti.import("./team-run-store.ts");
const coordinatorModule = await jiti.import("./team-coordinator-service.ts");
const promptRuns = await jiti.import("./prompt-run-registry.ts");
const promptContexts = await jiti.import("./team-prompt-context.ts");
const tools = await jiti.import("./team-tool-service.ts");

test.after(() => {
  coordinatorModule.resetTeamCoordinatorForTests();
  stores.resetTeamRunStoreForTests();
  promptContexts.resetTeamPromptContextsForTests();
  promptRuns.resetPromptRunRegistryForTests();
  delete process.env.PIORA_ROOMS_ROOT;
  rmSync(root, { recursive: true, force: true });
});

test("Fake Agents automatically progress planning, task execution, and synthesis to completed", async () => {
  const room = createTeamTestRoom(rooms, {
    name: "Autonomous team", creator: { sessionId: "coordinator-session", name: "Coordinator", role: "coordinator" },
    members: [{ sessionId: "worker-session", name: "Worker", role: "worker" }], coordination: { maxConcurrency: 2 },
  });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;

  let state = await service.createRun({ roomId: room.id, objective: "Produce a verified report", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  assert.equal(state.phase, "planning");
  assert.equal(router.commands.length, 1);

  const planningCommand = router.commands[0];
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "coordinator-session", commandId: planningCommand.commandId, runId: testUuid(), timestamp: Date.now() });
  const planningPrompt = promptRuns.beginPromptRun("coordinator-session");
  promptContexts.bindTeamPromptContext(planningPrompt, planningCommand.input.teamExecution);
  state = await tools.submitTeamPlan("coordinator-session", "plan-tool", {
    objective: "Produce a verified report",
    assumptions: [],
    successCriteria: [{ id: "delivered", description: "Report is delivered", required: true }],
    tasks: [{
      id: "report", title: "Create report", description: "Create and verify the report", acceptanceCriteria: ["Report content is complete"],
      requiredCapabilities: ["implementation"], dependsOn: [], reviewRequired: false,
    }],
  });
  await promptRuns.finishPromptRun(planningPrompt, "idle");
  await waitFor(() => router.commands.length >= 2);

  state = store.getTeamRun(room.id, state.id);
  const task = Object.values(state.tasks)[0];
  assert.ok(task);
  assert.ok(["dispatching", "queued"].includes(task.status));
  assert.equal(router.commands.length, 2);

  const workerCommand = router.commands[1];
  const workerRunId = testUuid();
  await service.onSessionCommandEvent({ cursor: 2, type: "prompt_started", sessionId: "worker-session", commandId: workerCommand.commandId, runId: workerRunId, timestamp: Date.now() });
  const workerPrompt = promptRuns.beginPromptRun("worker-session");
  promptContexts.bindTeamPromptContext(workerPrompt, workerCommand.input.teamExecution);
  const evidenceResult = await tools.addTeamEvidence("worker-session", "evidence-tool", { kind: "observation", summary: "Report content inspected" });
  const artifactResult = await tools.publishTeamArtifact("worker-session", "artifact-tool", { kind: "report", name: "report.md", summary: "Completed report" });
  state = await tools.submitTeamTask("worker-session", "submit-tool", {
    summary: "Report completed", evidenceIds: [evidenceResult.evidence.id], artifactIds: [artifactResult.artifact.id],
  });
  await promptRuns.finishPromptRun(workerPrompt, "idle");
  await waitFor(() => store.getTeamRun(room.id, state.id).phase === "synthesizing" && router.commands.length >= 3);

  state = store.getTeamRun(room.id, state.id);
  assert.equal(state.tasks[task.id].status, "completed");
  assert.equal(state.phase, "synthesizing");
  assert.equal(router.commands.length, 3);

  const firstSynthesisCommand = router.commands[2];
  await service.onSessionCommandEvent({ cursor: 3, type: "command_completed", sessionId: "coordinator-session", commandId: firstSynthesisCommand.commandId, timestamp: Date.now() });
  const synthesisCommand = router.commands.at(-1);
  assert.notEqual(synthesisCommand.commandId, firstSynthesisCommand.commandId);
  await service.onSessionCommandEvent({ cursor: 3, type: "prompt_started", sessionId: "coordinator-session", commandId: synthesisCommand.commandId, runId: testUuid(), timestamp: Date.now() });
  const synthesisPrompt = promptRuns.beginPromptRun("coordinator-session");
  promptContexts.bindTeamPromptContext(synthesisPrompt, synthesisCommand.input.teamExecution);
  await assert.rejects(tools.completeTeamRun("coordinator-session", "invalid-complete-tool", {
    summary: "Unverified stale summary", finalArtifactIds: [artifactResult.artifact.id], successCriteriaEvidence: { delivered: ["unknown-evidence"] },
  }));
  assert.equal(rooms.listRoomMessages(room.id).filter((message) => message.kind === "delivery").length, 0);
  state = await tools.completeTeamRun("coordinator-session", "complete-tool", {
    summary: "Verified report delivered", finalArtifactIds: [artifactResult.artifact.id], successCriteriaEvidence: { delivered: [evidenceResult.evidence.id] },
  });
  await promptRuns.finishPromptRun(synthesisPrompt, "idle");
  assert.equal(state.phase, "completed");
  assert.equal(state.finalSummary, "Verified report delivered");
  assert.equal(rooms.listRoomMessages(room.id).find((message) => message.kind === "delivery").content, state.finalSummary);
  const visibleMessages = rooms.listRoomMessages(room.id);
  assert.ok(visibleMessages.some((message) => message.content.includes("团队计划已开始")));
  assert.ok(visibleMessages.some((message) => message.content.includes("开始执行：**Create report**")));
  assert.ok(visibleMessages.some((message) => message.content.includes("@Worker 请开始执行：**Create report**")));
  assert.ok(visibleMessages.some((message) => message.content.includes("@Coordinator 我已完成并提交：**Create report**")));
  assert.ok(visibleMessages.some((message) => message.content.includes("已确认完成：**Create report**")));
  assert.equal(rooms.listRoomMessages(room.id).filter((message) => message.correlationId === `team:${room.id}:${state.id}:final`).length, 1);
  await service.deliverPendingOutbox(room.id, state.id);
  assert.equal(rooms.listRoomMessages(room.id).filter((message) => message.correlationId === `team:${room.id}:${state.id}:final`).length, 1);
});

test("concurrent create requests with one idempotency key produce one TeamRun and one planning dispatch", async () => {
  let room = rooms.createRoom({ name: "Idempotent create", creator: { sessionId: "idem-lead", role: "coordinator" } });
  room = rooms.addRoomMember(room.id, { sessionId: "idem-worker", role: "worker" });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "idem-lead" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  const input = { roomId: room.id, objective: "Exactly once", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" }, correlationId: "same-create-key" };
  const results = await Promise.all(Array.from({ length: 20 }, () => service.createRun(input)));
  assert.equal(new Set(results.map((state) => state.id)).size, 1);
  assert.equal(store.listTeamRuns(room.id).length, 1);
  assert.equal(router.commands.length, 1);
});

test("planning retries structured-submission omissions up to a bounded recoverable interruption", async () => {
  let room = rooms.createRoom({ name: "Planning retry", creator: { sessionId: "retry-lead", role: "coordinator" } });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "retry-lead" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  let state = await service.createRun({ roomId: room.id, objective: "Retry planning", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const command = router.commands.at(-1);
    await service.onSessionCommandEvent({ cursor: attempt + 1, type: "command_completed", sessionId: "retry-lead", commandId: command.commandId, timestamp: Date.now() });
  }
  state = store.getTeamRun(room.id, state.id);
  assert.equal(router.commands.length, 3);
  assert.equal(state.phase, "interrupted");
  assert.match(state.waitingReason, /不是你缺少信息/);
  state = await service.resumeRun(room.id, state.id, "Use a smaller plan");
  assert.equal(state.phase, "planning");
  assert.equal(router.commands.length, 4);
  assert.equal(router.commands.at(-1).input.teamExecution.attempt, 1);
});

test("an unavailable planner stops before dispatch and can retry after its binding is repaired", async () => {
  const room = createTeamTestRoom(rooms, {
    name: "Planner binding", creator: { sessionId: "binding-lead", name: "Planner", role: "coordinator" },
  });
  const planner = room.coordination.coordinatorMemberId;
  rooms.updateRoomAgentBinding(room.id, "binding-lead", planner, { managedByPiora: true, status: "needs_restart" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  try {
    let state = await service.createRun({ roomId: room.id, objective: "Check the planner", coordinatorMemberId: planner, createdBy: { kind: "user", id: "user" } });
    assert.equal(state.phase, "interrupted");
    assert.match(state.waitingReason, /Planner.*需要重启.*应用配置/);
    assert.equal(router.commands.length, 0);
    await assert.rejects(service.resumeRun(room.id, state.id), /需要重启/);
    assert.equal(store.getTeamRun(room.id, state.id).revision, state.revision);

    rooms.updateRoomAgentBinding(room.id, "binding-lead", planner, { status: "ready" });
    state = await service.resumeRun(room.id, state.id);
    assert.equal(state.phase, "planning");
    assert.equal(router.commands.length, 1);
    rooms.updateRoomAgentBinding(room.id, "binding-lead", planner, { status: "needs_restart" });
    await service.onSessionCommandEvent({
      cursor: 1, type: "command_failed", sessionId: "binding-lead", commandId: router.commands[0].commandId,
      errorCode: "TEAM_INVALID_CONTEXT", errorMessage: "Team Agent binding no longer matches this dispatch.", timestamp: Date.now(),
    });
    assert.equal(store.getTeamRun(room.id, state.id).phase, "interrupted");
    assert.match(store.getTeamRun(room.id, state.id).waitingReason, /需要重启/);
    assert.equal(router.commands.length, 1, "a failed binding does not consume more planning attempts");
  } finally {
    service.destroy();
  }
});

test("late events and tool calls from a superseded command cannot consume the retry lease", async () => {
  const runtime = { rooms, root, stores, coordinator: coordinatorModule, prompts: promptRuns, contexts: promptContexts };
  const { room, store, service, run, router, latest } = await startTeamTestRun(runtime, {
    name: "Retry lease", creator: { sessionId: "retry-lead", role: "coordinator" },
    members: [{ sessionId: "retry-worker", role: "worker" }], coordination: { maxConcurrency: 1 },
  });
  try {
    await withTeamTestPrompt(runtime, service, router.commands[0], sessionId => tools.submitTeamPlan(sessionId, "retry-plan", {
      objective: run.objective, assumptions: [],
      successCriteria: [{ id: "report", description: "Report is ready", required: true }],
      tasks: [{ id: "report", title: "Report", description: "Prepare report", acceptanceCriteria: ["Report ready"],
        requiredCapabilities: ["implementation"], dependsOn: [], reviewRequired: false }],
    }));
    await waitFor(() => router.commands.length === 2);
    const first = router.commands[1];
    const oldContext = first.input.teamExecution;
    const { taskId } = oldContext;
    const sessionId = first.input.targetSessionId;
    promptContexts.validateTeamExecutionContext(oldContext, sessionId);
    // Older journals recorded task interruption before settling the command.
    await store.appendTeamRunEvents(room.id, run.id, latest().revision, [
      { type: "task.interrupted", taskId, reason: "Legacy interruption" },
      { type: "task.requeued", taskId, reason: "Retry" },
    ]);
    await service.reconcile(room.id, run.id, "manual");
    await waitFor(() => router.commands.length === 3);
    assert.throws(() => promptContexts.validateTeamExecutionContext(oldContext, sessionId), { code: "TEAM_INVALID_CONTEXT" });
    await withTeamTestPrompt(runtime, service, router.commands[2], async (_sessionId, context) => {
      const before = latest();
      for (const type of ["prompt_started", "command_completed", "command_failed"]) {
        await service.onSessionCommandEvent({ cursor: 2, type, sessionId, commandId: first.commandId, runId: testUuid(), timestamp: Date.now() });
      }
      const current = latest();
      assert.equal(current.revision, before.revision);
      assert.equal(current.tasks[taskId].status, "running");
      assert.equal(current.tasks[taskId].lease.dispatchId, context.dispatchId);
      assert.equal(router.commands.length, 3);
    });
  } finally {
    service.destroy();
  }
});

test("a live long task retains its lease and the next shared-workspace task is dispatched once", async () => {
  let time = Date.now();
  const now = () => time;
  const runtime = { rooms, root, stores, coordinator: coordinatorModule, prompts: promptRuns, contexts: promptContexts };
  const workspace = join(root, "shared-lease-fixture");
  const { room, store, service, run, router, latest } = await startTeamTestRun(runtime, {
    name: "Shared lease", creator: { sessionId: "lease-lead", cwd: workspace, role: "coordinator" },
    members: [
      { sessionId: "lease-worker", name: "Lease worker", cwd: workspace, role: "worker" },
      { sessionId: "lease-next", name: "Next worker", cwd: workspace, role: "worker" },
    ],
    coordination: { maxConcurrency: 3, leaseDurationMs: 300_000 },
  }, { now });
  try {
    await withTeamTestPrompt(runtime, service, router.commands[0], sessionId => tools.submitTeamPlan(sessionId, "lease-plan", {
      objective: run.objective,
      assumptions: [],
      successCriteria: [{ id: "verified", description: "The independent reviews are complete", required: true }],
      tasks: ["first", "next"].map((id, index) => ({
        id, title: "Review " + id, description: "Review the shared working copy", acceptanceCriteria: ["Findings are recorded"],
        requiredCapabilities: ["implementation"], dependsOn: [], reviewRequired: false, priority: 10 - index,
      })),
    }), now);
    await waitFor(() => router.commands.length === 2);
    await withTeamTestPrompt(runtime, service, router.commands[1], async (sessionId, context) => {
      const taskId = context.taskId;
      assert.equal(latest().tasks[taskId].lease.expiresAt, time + 300_000);
      time += 51 * 60_000;
      const resumed = await service.reconcile(room.id, run.id, "lease_timeout");
      assert.equal(resumed.tasks[taskId].status, "running");
      assert.equal(resumed.tasks[taskId].attempt, 1);
      assert.equal(resumed.tasks[taskId].lease.expiresAt, time + 300_000);
      assert.equal(router.commands.length, 2, "the shared workspace stays reserved for the active task");
      const evidence = await tools.addTeamEvidence(sessionId, "lease-evidence", { kind: "observation", summary: "Work successfully completed" });
      await tools.submitTeamTask(sessionId, "lease-submit", { summary: "Review completed", evidenceIds: [evidence.evidence.id], artifactIds: [] });
      assert.equal(latest().activeDispatches[context.dispatchId].status, "completed");
    }, now);
    await waitFor(() => router.commands.length === 3);
    await Promise.all(Array.from({ length: 4 }, () => service.reconcile(room.id, run.id, "manual")));
    assert.equal(router.commands.length, 3);
    assert.equal(store.listTeamRunEvents(room.id, run.id).filter(({ event }) => event.type === "task.heartbeat").length, 1);
    assert.equal(rooms.listRoomMessages(room.id).filter(message => /请开始执行/.test(message.content)).length, 2);
    assert.ok(rooms.listRoomMessages(room.id).some(message => /我已完成并提交/.test(message.content)));
  } finally {
    service.destroy();
  }
});

test("capability routing falls back to a ready generalist when no exact specialist exists", async () => {
  let room = rooms.createRoom({ name: "Capability gate", creator: { sessionId: "cap-lead", role: "coordinator" } });
  room = rooms.addRoomMember(room.id, { sessionId: "cap-worker", role: "worker" });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "cap-lead" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  let state = await service.createRun({ roomId: room.id, objective: "Needs unavailable capability", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  const planning = router.commands.at(-1);
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "cap-lead", commandId: planning.commandId, runId: testUuid(), timestamp: Date.now() });
  const prompt = promptRuns.beginPromptRun("cap-lead");
  promptContexts.bindTeamPromptContext(prompt, planning.input.teamExecution);
  state = await tools.submitTeamPlan("cap-lead", "plan", { objective: state.objective, assumptions: [], successCriteria: [{ id: "done", description: "Done" }], tasks: [{ id: "special", title: "Specialized work", description: "Needs a specialist", acceptanceCriteria: ["Done"], requiredCapabilities: ["quantum-compiler"], dependsOn: [], reviewRequired: false }] });
  await promptRuns.finishPromptRun(prompt, "idle");
  await waitFor(() => router.commands.length >= 2);
  state = store.getTeamRun(room.id, state.id);
  assert.equal(state.phase, "running");
  assert.ok(["dispatching", "queued"].includes(state.tasks[`${state.id}:special`].status));
  assert.equal(router.commands[1].input.targetSessionId, "cap-worker");
});

test("the only preferred reviewer submits work and cannot review their own submission", async () => {
  const member = id => ({ memberId: id, binding: { sessionId: id, status: "ready" }, profile: { revision: 1 } });
  const room = { members: [member("author"), member("lead")], coordination: { defaultReviewerMemberIds: ["author"] } };
  const task = { id: "review", title: "Review", assignedMemberId: "author", reviewPolicy: { required: true, minimumApprovals: 1, reviewerMemberIds: [] } };
  const state = { roomId: "room", id: "run", revision: 1, reviewDecisions: {}, activeDispatches: {} };
  const events = [], queued = [];
  const service = new coordinatorModule.TeamCoordinatorService({ uuid: testUuid, router: new FakeRouter(), store: {
    appendTeamRunEvents: async (_room, _run, _rev, batch) => { events.push(...batch); return state; },
    getTeamRun: () => state,
  } });
  service.queueDispatch = async (_state, context) => { queued.push(context.memberId); };
  await service.requestReview(state, room, task);
  assert.deepEqual(queued, ["lead"]);
  assert.equal(events[0].dispatches[0].memberId, "lead");
  await service.requestReview(state, { ...room, members: [member("author")] }, task);
  assert.equal(events[1].type, "run.interrupted");
  assert.deepEqual(queued, ["lead"], "no self-approval when there is no eligible alternative");
});

test("a reviewer can own an independent task when that task does not require another review", async () => {
  let room = rooms.createRoom({ name: "Reviewer task", creator: { sessionId: "review-task-lead", role: "coordinator" } });
  room = rooms.addRoomMember(room.id, { sessionId: "review-task-agent", role: "reviewer" });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "review-task-lead" });
  const reviewer = room.members.find((member) => member.binding.sessionId === "review-task-agent");
  assert.ok(reviewer);
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  const state = await service.createRun({ roomId: room.id, objective: "Independent review", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  const planning = router.commands.at(-1);
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "review-task-lead", commandId: planning.commandId, runId: testUuid(), timestamp: Date.now() });
  const prompt = promptRuns.beginPromptRun("review-task-lead");
  promptContexts.bindTeamPromptContext(prompt, planning.input.teamExecution);
  const planned = await tools.submitTeamPlan("review-task-lead", "plan", {
    objective: state.objective,
    assumptions: [],
    successCriteria: [{ id: "reviewed", description: "Review completed" }],
    tasks: [{
      id: "independent-review",
      title: "Independent review",
      description: "Inspect the delivery independently",
      acceptanceCriteria: ["Review is recorded"],
      requiredCapabilities: ["verification"],
      dependsOn: [],
      preferredMemberId: reviewer.memberId,
      reviewRequired: false,
    }],
  });
  await promptRuns.finishPromptRun(prompt, "idle");
  const task = Object.values(planned.tasks)[0];
  assert.equal(task.preferredMemberId, reviewer.memberId);
  assert.equal(task.reviewPolicy.required, false);
  assert.deepEqual(task.reviewPolicy.reviewerMemberIds, []);
});

test("review changes_requested requeues only the reviewed task and increments attempt and round", async () => {
  let room = rooms.createRoom({ name: "Review gate", creator: { sessionId: "review-lead", role: "coordinator" } });
  room = rooms.addRoomMember(room.id, { sessionId: "review-worker", role: "worker" });
  room = rooms.addRoomMember(room.id, { sessionId: "review-reviewer", role: "reviewer" });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "review-lead" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  let state = await service.createRun({ roomId: room.id, objective: "Reviewed delivery", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  const planning = router.commands.at(-1);
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "review-lead", commandId: planning.commandId, runId: testUuid(), timestamp: Date.now() });
  let prompt = promptRuns.beginPromptRun("review-lead");
  promptContexts.bindTeamPromptContext(prompt, planning.input.teamExecution);
  await tools.submitTeamPlan("review-lead", "plan", { objective: state.objective, assumptions: [], successCriteria: [{ id: "done", description: "Done" }], tasks: [{ id: "work", title: "Reviewed work", description: "Produce report", acceptanceCriteria: ["Correct"], requiredCapabilities: ["implementation"], dependsOn: [], reviewRequired: true }] });
  await promptRuns.finishPromptRun(prompt, "idle");
  await waitFor(() => router.commands.some((command) => command.input.targetSessionId === "review-worker"));
  const workerCommand = router.commands.find((command) => command.input.targetSessionId === "review-worker");
  assert.equal(router.commands.some((command) => command.input.targetSessionId === "review-reviewer"), false);
  await service.onSessionCommandEvent({ cursor: 2, type: "prompt_started", sessionId: "review-worker", commandId: workerCommand.commandId, runId: testUuid(), timestamp: Date.now() });
  prompt = promptRuns.beginPromptRun("review-worker");
  promptContexts.bindTeamPromptContext(prompt, workerCommand.input.teamExecution);
  const evidence = await tools.addTeamEvidence("review-worker", "evidence", { summary: "Inspected output" });
  const artifact = await tools.publishTeamArtifact("review-worker", "artifact", { kind: "report", name: "review.txt", summary: "Candidate" });
  await tools.submitTeamTask("review-worker", "submit", { summary: "Candidate", evidenceIds: [evidence.evidence.id], artifactIds: [artifact.artifact.id] });
  await promptRuns.finishPromptRun(prompt, "idle");
  await waitFor(() => router.commands.some((command) => command.input.targetSessionId === "review-reviewer"));
  const firstReviewerCommand = router.commands.find((command) => command.input.targetSessionId === "review-reviewer");
  assert.ok(firstReviewerCommand);
  let visibleMessages = rooms.listRoomMessages(room.id);
  assert.ok(visibleMessages.some((message) => message.author.id === "review-lead" && /^@.+ 请开始执行/u.test(message.content)));
  assert.ok(visibleMessages.some((message) => message.author.id === "review-worker" && /^@.+ 我已完成并提交/u.test(message.content)));
  assert.ok(visibleMessages.some((message) => message.author.id === "review-lead" && /^@.+ 请现在审查 [^@]+ 已提交的/u.test(message.content)));
  await service.onSessionCommandEvent({ cursor: 3, type: "command_completed", sessionId: "review-reviewer", commandId: firstReviewerCommand.commandId, timestamp: Date.now() });
  const reviewerCommand = router.commands.filter((command) => command.input.targetSessionId === "review-reviewer").at(-1);
  assert.notEqual(reviewerCommand.commandId, firstReviewerCommand.commandId);
  await service.onSessionCommandEvent({ cursor: 3, type: "prompt_started", sessionId: "review-reviewer", commandId: reviewerCommand.commandId, runId: testUuid(), timestamp: Date.now() });
  prompt = promptRuns.beginPromptRun("review-reviewer");
  promptContexts.bindTeamPromptContext(prompt, reviewerCommand.input.teamExecution);
  await tools.submitTeamReview("review-reviewer", "review", { verdict: "changes_requested", summary: "Fix the edge case", findings: [{ severity: "high", title: "Edge case", detail: "Missing boundary handling" }], evidenceIds: [] });
  await promptRuns.finishPromptRun(prompt, "idle");
  await waitFor(() => {
    const latest = store.getTeamRun(room.id, state.id);
    const task = Object.values(latest.tasks)[0];
    return task?.reviewRound === 1 && task.attempt === 2
      && router.commands.filter((command) => command.input.targetSessionId === "review-worker").length === 2;
  });
  state = store.getTeamRun(room.id, state.id);
  const task = Object.values(state.tasks)[0];
  visibleMessages = rooms.listRoomMessages(room.id);
  assert.ok(visibleMessages.some((message) => message.author.id === "review-reviewer" && /^@.+ 审查已完成/u.test(message.content)));
  assert.equal(task.reviewRound, 1);
  assert.equal(task.attempt, 2);
  assert.ok(["dispatching", "queued"].includes(task.status));
  assert.equal(router.commands.filter((command) => command.input.targetSessionId === "review-worker").length, 2);
});

test("a completed command without structured task submission interrupts and requeues only that task", async () => {
  let room = rooms.createRoom({ name: "Missing submit", creator: { sessionId: "lead-session", name: "Lead", role: "coordinator" } });
  room = rooms.addRoomMember(room.id, { sessionId: "builder-session", name: "Builder", role: "worker" });
  room = rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: "lead-session" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  let state = await service.createRun({ roomId: room.id, objective: "Do work", coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  const planning = router.commands.at(-1);
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "lead-session", commandId: planning.commandId, runId: testUuid(), timestamp: Date.now() });
  const prompt = promptRuns.beginPromptRun("lead-session");
  promptContexts.bindTeamPromptContext(prompt, planning.input.teamExecution);
  await tools.submitTeamPlan("lead-session", "plan", { objective: "Do work", assumptions: [], successCriteria: [{ id: "done", description: "Done" }], tasks: [{ id: "work", title: "Work", description: "Do it", acceptanceCriteria: ["Done"], requiredCapabilities: ["implementation"], dependsOn: [], reviewRequired: false }] });
  await promptRuns.finishPromptRun(prompt, "idle");
  await waitFor(() => router.commands.some((command) => command.input.targetSessionId === "builder-session"));
  const workCommand = router.commands.at(-1);
  await service.onSessionCommandEvent({ cursor: 2, type: "prompt_started", sessionId: "builder-session", commandId: workCommand.commandId, runId: testUuid(), timestamp: Date.now() });
  await service.onSessionCommandEvent({ cursor: 3, type: "command_completed", sessionId: "builder-session", commandId: workCommand.commandId, timestamp: Date.now() });
  state = store.getTeamRun(room.id, state.id);
  assert.ok(["ready", "dispatching", "queued"].includes(Object.values(state.tasks)[0].status));
  assert.equal(Object.values(state.tasks)[0].attempt, 2);
});

test("hot reload refreshes coordinator methods without dropping the live service instance", () => {
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const service = new coordinatorModule.TeamCoordinatorService({ store, router: new FakeRouter(), uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  Object.setPrototypeOf(service, { stale: true });
  const refreshed = coordinatorModule.getTeamCoordinatorService();
  assert.equal(refreshed, service);
  assert.ok(refreshed instanceof coordinatorModule.TeamCoordinatorService);
  assert.equal(typeof refreshed.reconcile, "function");
});

test("A-1/A-2: the coordinator acknowledges the source message before planning and exactly once", async () => {
  const room = createTeamTestRoom(rooms, { name: "Acknowledgment", creator: { sessionId: "ack-lead", name: "Lead" } });
  const message = rooms.appendRoomMessage(room.id, { authorKind: "user", authorId: "user", content: "Write a report" });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  const state = await service.createRun({ roomId: room.id, objective: message.content,
    coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" }, sourceMessageId: message.id });
  const acknowledgments = () => rooms.listRoomMessages(room.id).filter((entry) => entry.correlationId === `team:${state.id}:accepted`);
  assert.equal(state.phase, "planning");
  assert.equal(router.commands.length, 1);
  assert.equal(router.commands[0].input.teamExecution.purpose, "planning");
  assert.equal(store.listTeamRunEvents(room.id, state.id)[0].event.sourceMessageId, message.id);
  assert.equal(state.sourceMessageId, message.id);
  assert.equal(acknowledgments().length, 1);
  assert.equal(acknowledgments()[0].replyTo, message.id);
  assert.equal(acknowledgments()[0].author.memberId, room.coordination.coordinatorMemberId);
  assert.equal(acknowledgments()[0].content, "收到，由我来负责。我先拆解任务，马上同步计划。");
  await Promise.all([service.reconcile(room.id, state.id, "manual"), service.reconcile(room.id, state.id, "manual")]);
  assert.equal(acknowledgments().length, 1);
  service.destroy();
});

test("I-8/B1 legacy fallback: a cancelled task prevents synthesis and leaves completed work intact", async () => {
  const room = createTeamTestRoom(rooms, { name: "Cancelled task", creator: { sessionId: "cancelled-lead", role: "coordinator" },
    members: [{ sessionId: "cancelled-worker", role: "worker" }], coordination: { adaptiveReplan: false } });
  const store = new stores.TeamRunStore({ roomsRoot: root });
  const router = new FakeRouter();
  const service = new coordinatorModule.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = service;
  globalThis.__pioraTeamRunStore = store;
  const state = await service.createRun({ roomId: room.id, objective: "Read two reports",
    coordinatorMemberId: room.coordination.coordinatorMemberId, createdBy: { kind: "user", id: "user" } });
  const planning = router.commands[0];
  await service.onSessionCommandEvent({ cursor: 1, type: "prompt_started", sessionId: "cancelled-lead", commandId: planning.commandId, runId: testUuid(), timestamp: Date.now() });
  const planner = promptRuns.beginPromptRun("cancelled-lead");
  promptContexts.bindTeamPromptContext(planner, planning.input.teamExecution);
  const draft = { description: "Read a report", acceptanceCriteria: ["Report inspected"], requiredCapabilities: [], reviewRequired: false };
  try {
    await tools.submitTeamPlan("cancelled-lead", "plan", {
      objective: state.objective, assumptions: [], successCriteria: [{ id: "done", description: "Reports read" }], tasks: [
        { ...draft, id: "keep", title: "Read first report", dependsOn: [] },
        { ...draft, id: "cancel", title: "Read second report", dependsOn: ["keep"] },
      ],
    });
  } finally {
    await promptRuns.finishPromptRun(planner, "idle");
  }
  await service.reconcile(room.id, state.id, "manual");
  let latest = store.getTeamRun(room.id, state.id);
  const cancelledId = `${state.id}:cancel`;
  await store.appendTeamRunEvents(room.id, state.id, latest.revision, [{ type: "task.cancelled", taskId: cancelledId, reason: "No longer executing this step" }]);
  const work = router.commands[1];
  await service.onSessionCommandEvent({ cursor: 2, type: "prompt_started", sessionId: "cancelled-worker", commandId: work.commandId, runId: testUuid(), timestamp: Date.now() });
  const worker = promptRuns.beginPromptRun("cancelled-worker");
  promptContexts.bindTeamPromptContext(worker, work.input.teamExecution);
  try {
    const result = await tools.addTeamEvidence("cancelled-worker", "evidence", { summary: "Report inspected" });
    await tools.submitTeamTask("cancelled-worker", "submit", {
      summary: "Read first report", evidenceIds: [result.evidence.id], artifactIds: [],
      handoff: { deliverables: ["First report findings"], decisions: [], openIssues: [], notesForDownstream: "Review the findings before the second report.", changedPaths: [] },
    });
  } finally {
    await promptRuns.finishPromptRun(worker, "idle");
  }
  latest = await service.reconcile(room.id, state.id, "manual");
  assert.equal(latest.phase, "interrupted");
  assert.equal(latest.tasks[`${state.id}:keep`].status, "completed");
  assert.equal(latest.tasks[cancelledId].status, "cancelled");
  assert.match(latest.waitingReason, /Read second report/);
  assert.equal(router.commands.some(({ input }) => input.teamExecution.purpose === "synthesis"), false);
  assert.equal(store.listTeamRunEvents(room.id, state.id).some(({ event }) => event.type === "run.synthesis_requested"), false);
});

test("F3-4: the real tool path transfers work after two failed attempts, counting each one once", async () => {
  const runtime = { rooms, stores, coordinator: coordinatorModule, prompts: promptRuns, contexts: promptContexts, tools, root };
  const { room, router, service, run, latest } = await startTeamTestRun(runtime, {
    name: "Failover", creator: { sessionId: "failover-lead", role: "coordinator" },
    members: [{ sessionId: "failover-first", role: "worker" }, { sessionId: "failover-second", role: "worker" }],
    coordination: { maxConcurrency: 1 },
  });
  const firstMember = room.members.find((member) => member.binding.sessionId === "failover-first");
  await withTeamTestPrompt(runtime, service, router.commands[0], (sessionId) => tools.submitTeamPlan(sessionId, "plan", {
    objective: run.objective, assumptions: [], successCriteria: [{ id: "done", description: "Delivered" }],
    tasks: [{
      id: "work", title: "Work", description: "Implement the report generator", acceptanceCriteria: ["Verified"],
      requiredCapabilities: ["implementation"], dependsOn: [], preferredMemberId: firstMember.memberId, reviewRequired: false,
    }],
  }));
  for (const attempt of [1, 2]) {
    const command = router.commands.at(-1);
    assert.equal(command.input.teamExecution.attempt, attempt);
    assert.equal(command.input.targetSessionId, "failover-first");
    await withTeamTestPrompt(runtime, service, command, (sessionId) => tools.settleTeamTask(sessionId, `fail-${attempt}`, {
      status: "failed", reason: `Failure ${attempt}`, retryable: true,
    }));
    await service.onSessionCommandEvent({
      cursor: attempt + 2, type: "command_completed", sessionId: command.input.targetSessionId, commandId: command.commandId, timestamp: Date.now(),
    });
    assert.deepEqual(latest().tasks[`${run.id}:work`].history.map(({ outcome }) => outcome), Array(attempt).fill("failed"));
  }
  assert.equal(router.commands.at(-1).input.targetSessionId, "failover-second");
  assert.equal(router.commands.at(-1).input.teamExecution.attempt, 3);
});
