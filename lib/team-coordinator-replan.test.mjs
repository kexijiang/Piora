import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import test from "node:test";
import { createTeamTestRoom, createTeamTestWorktrees, FakeRouter, loadTeamTestRuntime, startTeamTestRun, testUuid, waitFor, withTeamTestPrompt } from "./team-test-helpers.mjs";

const task = (id, fields = {}) => ({
  id, title: id, description: `Work on ${id}`, acceptanceCriteria: ["Verified result"], requiredCapabilities: [],
  dependsOn: [], reviewRequired: false, ...fields,
});

async function fixture(t, label, { tasks = [task("work")], members, coordination, router } = {}) {
  const runtime = await loadTeamTestRuntime(t, label);
  const leadSession = `${label}-lead`;
  const f = await startTeamTestRun(runtime, {
    name: label,
    creator: { sessionId: leadSession, name: "Lead", role: "coordinator" },
    members: members ?? [{ sessionId: `${label}-worker`, name: "Worker", role: "worker" }],
    coordination,
  }, { router });
  const { submitRoomMessage } = await runtime.jiti.import("./room-submissions.ts");
  const { buildDynamicTeamContext } = await runtime.jiti.import("./team/context-builder.ts");
  const prompt = (command, callback) => withTeamTestPrompt(runtime, f.service, command, callback);
  const command = (purpose, slug) => f.router.commands.findLast(({ input }) =>
    input.teamExecution?.purpose === purpose && (!slug || input.teamExecution.taskId === `${f.run.id}:${slug}`));
  const plan = { objective: f.run.objective, assumptions: [], successCriteria: [], tasks };
  await prompt(command("planning"), (sessionId) => runtime.tools.submitTeamPlan(sessionId, "plan", plan));
  return {
    ...f, runtime, leadSession, command, plan,
    events: () => f.store.listTeamRunEvents(f.room.id, f.run.id),
    messages: () => runtime.rooms.listRoomMessages(f.room.id, { limit: 500 }),
    message: (suffix) => runtime.rooms.findRoomMessageByCorrelationId(f.room.id, `team:${f.run.id}:${suffix}`),
    send: (content, extra = {}) => submitRoomMessage(f.room.id, { sessionId: leadSession, clientPromptId: testUuid(), content, ...extra }),
    prompt,
    context: (sessionId) => buildDynamicTeamContext(sessionId)?.message.content,
    replan: (input) => prompt(command("replan"), (sessionId) => runtime.tools.submitTeamReplan(sessionId, "replan", input)),
    settle: (slug, input) => prompt(command("task", slug), (sessionId) => runtime.tools.settleTeamTask(sessionId, "settle", input)),
    complete: (slug) => prompt(command("task", slug), async (sessionId) => {
      const { evidence } = await runtime.tools.addTeamEvidence(sessionId, "evidence", { summary: "Confirmed feature behavior" });
      return runtime.tools.submitTeamTask(sessionId, "submit", {
        summary: "Checked the result", evidenceIds: [evidence.id], artifactIds: [],
        handoff: { deliverables: ["Result"], decisions: [], openIssues: [], notesForDownstream: "Use the verified result.", changedPaths: [] },
      });
    }),
    review: (slug, verdict) => prompt(command("review", slug), (sessionId) => runtime.tools.submitTeamReview(sessionId, "review", {
      verdict, summary: verdict === "approved" ? "Independent check passed" : "Fix the polling interval",
      evidenceIds: [], findings: verdict === "approved" ? [] : [{ severity: "medium", title: "Interval", detail: "Use the injected clock" }],
    })),
  };
}

const block = { status: "blocked", reason: "Need a fixture" };
const failure = { status: "failed", reason: "Incompatible input" };

test("C-1/C-2: a blocked agent triggers coordinator triage and an atomic retry with actionable notes", async (t) => {
  const f = await fixture(t, "blocked-retry");
  const taskId = `${f.run.id}:work`;
  const state = await f.settle("work", block);
  assert.notEqual(state.phase, "waiting_user");
  assert.equal(state.tasks[taskId].status, "blocked");
  assert.equal(f.command("replan").input.targetSessionId, f.leadSession);
  assert.equal(state.replan.count, 1);
  const { dispatchId } = state.replan.active;
  assert.match(f.message(`replan:${dispatchId}:requested`).content, /协调者正在调整计划/);
  await f.prompt(f.command("replan"), async (sessionId) => {
    const context = f.context(sessionId);
    assert.match(context, /Team roster/);
    assert.match(context, /Current plan \(revision 1\)/);
    assert.match(context, /Replan trigger: task_blocked/);
    assert.match(context, /Need a fixture/);
    assert.match(context, /Remaining counted replans: 3/);
    assert.match(context, /Exact next required tool action: submit_replan/);
    await assert.rejects(f.runtime.tools.submitTeamPlan(sessionId, "wrong", f.plan), { code: "TEAM_INVALID_CONTEXT" });
    await f.runtime.tools.submitTeamReplan(sessionId, "retry", {
      decision: "revise", content: "The team already owns a local fixture",
      ops: [{ op: "retry_task", taskId, note: "Use the checked-in fixture" }],
    });
  });
  const revised = f.latest();
  assert.equal(revised.plan.revision, 2);
  assert.equal(revised.replan.active, undefined);
  assert.equal(f.command("task", "work").input.teamExecution.attempt, 2);
  assert.deepEqual(revised.tasks[taskId].history.map(({ outcome }) => outcome), ["blocked"]);
  assert.match(f.message("plan:2").content, /计划已调整（第 2 版）[\s\S]*~ 重试：work[\s\S]*Use the checked-in fixture/);
  await f.prompt(f.command("task", "work"), (sessionId) => {
    assert.match(f.context(sessionId), /Coordinator notes[\s\S]*Use the checked-in fixture/);
  });
  await f.service.reconcile(f.room.id, f.run.id, "manual");
  assert.equal(f.messages().filter(({ correlationId }) => correlationId === `team:${f.run.id}:plan:2`).length, 1);
});

test("C-3: a specific question and durable answer wake the coordinator before any exhausted task is retried", async (t) => {
  const f = await fixture(t, "ask-user");
  const taskId = `${f.run.id}:work`;
  for (let n = 0; n < 3; n += 1) await f.settle("work", { ...failure, retryable: true });
  assert.equal(f.latest().replan.active.trigger.kind, "task_failed");
  await f.replan({ decision: "ask_user", content: "The target identifier is absent from the room and fixture", question: "Which target should the export use?" });
  const question = f.message("question:0");
  assert.equal(f.latest().phase, "waiting_user");
  assert.equal(f.latest().waitingKind, "question");
  assert.equal(question.kind, "question");
  assert.match(question.content, /Which target should the export use\?/);
  const { message, submission } = await f.send("Use the staging export target named east.", { intent: "answer", replyTo: question.id });
  assert.equal(submission.status, "delivered");
  const resumed = f.latest();
  assert.equal(resumed.tasks[taskId].status, "failed");
  assert.equal(resumed.replan.count, 1);
  assert.equal(resumed.replan.sequence, 2);
  assert.equal(resumed.replan.active.trigger.messageId, message.id);
  assert.equal(resumed.guidance.at(-1).messageId, message.id);
  const resumeEvents = f.events().filter(({ event }) => event.type === "run.resumed" || event.type === "run.guidance_added");
  assert.deepEqual(resumeEvents.map(({ event }) => [event.type, event.messageId ?? event.answerMessageId]), [
    ["run.guidance_added", message.id], ["run.resumed", message.id],
  ]);
  await f.prompt(f.command("replan"), async (sessionId) => {
    assert.match(f.context(sessionId), /User guidance: Use the staging export target named east\./);
    await f.runtime.tools.submitTeamReplan(sessionId, "retry", {
      decision: "revise", content: "Use the supplied target",
      ops: [{ op: "retry_task", taskId, note: "Select the east staging export target", extraAttempt: true }],
    });
  });
  assert.equal(f.command("task", "work").input.teamExecution.attempt, 4);
  assert.equal(f.latest().tasks[taskId].maxAttempts, 4);
  assert.equal(f.latest().replan.count, 1);
});

test("C-4: a review limit leaves the task in changes_requested before coordinator triage", async (t) => {
  const label = "review-limit";
  const f = await fixture(t, label, {
    tasks: [task("work", { reviewRequired: true })],
    members: [{ sessionId: `${label}-worker`, role: "worker" }, { sessionId: `${label}-reviewer`, role: "reviewer" }],
  });
  const taskId = `${f.run.id}:work`;
  for (let n = 1; n <= 3; n += 1) {
    await f.complete("work");
    await f.review("work", "changes_requested");
    assert.equal(f.latest().tasks[taskId].reviewRound, n);
  }
  const state = f.latest();
  assert.deepEqual(state.replan.active.trigger, { kind: "review_limit", taskId });
  assert.equal(state.tasks[taskId].status, "changes_requested");
  assert.equal(f.events().filter(({ event }) => event.type === "task.requeued").length, 2);
  assert.equal(f.events().some(({ event }) => event.type === "run.failed"), false);
  await f.prompt(f.command("replan"), (sessionId) => {
    const context = f.context(sessionId);
    assert.match(context, /Fix the polling interval/);
    assert.match(context, /latestHandoff[\s\S]*Use the verified result/);
  });
});

test("C-5: four successful replan cycles each start at attempt one and the fifth failure falls back", async (t) => {
  const f = await fixture(t, "replan-limit");
  const taskId = `${f.run.id}:work`;
  const keys = new Set();
  for (let sequence = 1; sequence <= 4; sequence += 1) {
    await f.settle("work", failure);
    const { input } = f.command("replan");
    keys.add(input.idempotencyKey);
    assert.equal(input.teamExecution.taskId, `__replan__:${sequence}`);
    assert.equal(input.teamExecution.attempt, 1);
    await f.replan({ decision: "revise", content: `Alternative approach ${sequence}`, ops: [
      { op: "retry_task", taskId, note: `Try approach ${sequence}`, extraAttempt: sequence >= 3 },
    ] });
  }
  assert.equal(keys.size, 4);
  const final = await f.settle("work", failure);
  assert.equal(final.phase, "failed");
  assert.equal(final.replan.count, 4);
  assert.equal(final.replan.sequence, 4);
  assert.equal(final.replan.log.length, 4);
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "replan").length, 4);
});

test("C-6: disabling adaptive replan persists and keeps the legacy question path", async (t) => {
  const f = await fixture(t, "no-adaptive", { coordination: { adaptiveReplan: false } });
  assert.equal(f.runtime.rooms.getRoom(f.room.id).coordination.adaptiveReplan, false);
  await f.send("Use a different source if needed");
  assert.equal(f.latest().replan, undefined);
  const state = await f.settle("work", block);
  assert.equal(state.phase, "waiting_user");
  assert.equal(f.message("question:0").kind, "question");
  assert.equal(f.command("replan"), undefined);
});

test("C-7: an in-flight submission and its review proceed while replan gates newly unblocked work", async (t) => {
  const label = "review-during-replan";
  const f = await fixture(t, label, {
    tasks: [task("work", { reviewRequired: true }), task("followup", { dependsOn: ["work"] })],
    members: [{ sessionId: `${label}-worker`, role: "worker" }, { sessionId: `${label}-reviewer`, role: "reviewer" }],
  });
  await f.send("Remember the null case");
  const active = f.latest().replan.active.dispatchId;
  await f.complete("work");
  assert.equal(f.command("review", "work").input.targetSessionId, `${label}-reviewer`);
  await f.review("work", "approved");
  assert.equal(f.latest().tasks[`${f.run.id}:work`].status, "completed");
  assert.equal(f.latest().replan.active.dispatchId, active);
  assert.equal(f.latest().tasks[`${f.run.id}:followup`].status, "pending");
  assert.equal(f.command("task", "followup"), undefined);
  await f.replan({ decision: "continue", content: "The approved work covers the null case" });
  assert.ok(f.command("task", "followup"));
  assert.equal(f.events().some(({ event }) => event.type === "run.interrupted"), false);
});

test("C-7: a ready task with only a busy coordinator does not cause a stranded interruption", async (t) => {
  const f = await fixture(t, "ready-during-replan", {
    tasks: [task("work", { priority: 5 }), task("next")], members: [], coordination: { maxConcurrency: 1 },
  });
  assert.equal(f.latest().tasks[`${f.run.id}:next`].status, "ready");
  await f.send("Keep the plan while checking the fixture");
  await f.complete("work");
  assert.equal(f.latest().phase, "running");
  assert.equal(f.latest().tasks[`${f.run.id}:next`].status, "ready");
  assert.equal(f.command("task", "next"), undefined);
  await f.replan({ decision: "continue", content: "The existing plan covers the fixture" });
  assert.equal(f.command("task", "next").input.targetSessionId, f.leadSession);
});

test("C-8: two deferred guidance messages merge into one new cycle and waiting guidance stays inactive", async (t) => {
  const f = await fixture(t, "deferred-guidance");
  await f.send("Check for regressions");
  const first = f.latest().replan.active.dispatchId;
  const later = await f.send("Prefer the smallest fixtures");
  const last = await f.send("Actually, use the full regression fixture");
  assert.deepEqual(f.latest().replan.pendingTriggers.map(({ messageId }) => messageId), [later.message.id, last.message.id]);
  assert.equal(f.latest().replan.active.dispatchId, first);
  await f.replan({ decision: "continue", content: "Regression checks are already required" });
  const second = f.latest().replan;
  assert.equal(second.sequence, 2);
  assert.equal(second.count, 0);
  assert.equal(second.active.trigger.messageId, last.message.id);
  assert.deepEqual(second.pendingTriggers, []);
  await f.replan({ decision: "ask_user", content: "The regression fixture is unspecified", question: "Which full fixture?" });
  await f.send("Please keep progress visible");
  assert.equal(f.latest().phase, "waiting_user");
  assert.equal(f.latest().replan.active, undefined);
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "replan").length, 2);
  assert.equal(f.messages().some(({ correlationId }) => correlationId?.includes(":replan:")), false);
});

test("C-9: omitted structured decisions retry the same sentinel three times and fall back", async (t) => {
  const f = await fixture(t, "omitted-replan");
  await f.settle("work", block);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const command = f.command("replan");
    assert.equal(command.input.teamExecution.taskId, "__replan__:1");
    assert.equal(command.input.teamExecution.attempt, attempt);
    await f.service.onSessionCommandEvent({
      cursor: attempt, type: "command_completed", sessionId: f.leadSession, commandId: command.commandId, timestamp: Date.now(),
    });
  }
  const failures = f.events().filter(({ event }) => event.type === "dispatch.failed");
  assert.equal(failures.length, 3);
  assert.ok(failures.every(({ event }) => event.code === "TEAM_STRUCTURED_SUBMISSION_REQUIRED" && event.taskId === "__replan__:1"));
  assert.equal(f.latest().phase, "waiting_user");
  assert.equal(f.latest().replan.count, 1);
  assert.equal(f.latest().replan.active, undefined);
  assert.equal(new Set(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "replan").map(({ input }) => input.idempotencyKey)).size, 3);
});

test("C-9: transport rejection exhausts only the current dispatch cycle without leaking task mutations", async (t) => {
  const attempts = [];
  class RejectingRouter extends FakeRouter {
    async dispatchSessionMessage(input) {
      if (input.teamExecution?.purpose === "replan") {
        attempts.push(input.teamExecution);
        throw new Error("Replan session offline");
      }
      return super.dispatchSessionMessage(input);
    }
  }
  const f = await fixture(t, "offline-replan", { router: new RejectingRouter() });
  const state = await f.settle("work", block);
  assert.equal(state.phase, "waiting_user");
  assert.equal(state.replan.count, 1);
  assert.deepEqual(attempts.map(({ taskId, attempt }) => [taskId, attempt]), [["__replan__:1", 1], ["__replan__:1", 2], ["__replan__:1", 3]]);
  assert.deepEqual(state.tasks[`${f.run.id}:work`].history.map(({ outcome }) => outcome), ["blocked"]);
});

test("C-10: a failure cannot be ignored with continue, and invalid decisions leave the journal intact", async (t) => {
  const f = await fixture(t, "invalid-continue");
  await f.settle("work", failure);
  await f.prompt(f.command("replan"), async (sessionId) => {
    const previous = f.latest();
    const previousEvents = f.events();
    await assert.rejects(f.runtime.tools.submitTeamReplan(sessionId, "continue", {
      decision: "continue", content: "Ignore the failed task",
    }), { code: "TEAM_INVALID_INPUT" });
    await assert.rejects(f.runtime.tools.submitTeamReplan(sessionId, "size", {
      decision: "fail_run", content: "界".repeat(1_366),
    }), { code: "TEAM_INPUT_TOO_LARGE" });
    assert.deepEqual(f.latest(), previous);
    assert.deepEqual(f.events(), previousEvents);
  });
});

test("C-11: a fresh coordinator replays and subscribes to an in-flight replan, then accepts its decision", async (t) => {
  const f = await fixture(t, "recover-replan");
  await f.settle("work", block);
  const command = f.command("replan");
  const context = command.input.teamExecution;
  f.service.destroy();
  assert.equal(f.router.listeners.get(f.leadSession)?.size, 0);
  unlinkSync(f.store.paths(f.room.id, f.run.id).snapshot);
  const store = new f.runtime.stores.TeamRunStore({ roomsRoot: f.runtime.root, uuid: testUuid });
  const recovered = new f.runtime.coordinator.TeamCoordinatorService({ store, router: f.router, uuid: testUuid });
  globalThis.__pioraTeamCoordinator = recovered;
  globalThis.__pioraTeamRunStore = store;
  await recovered.recoverAll();
  assert.equal(f.router.listeners.get(f.leadSession)?.size, 1);
  assert.equal(f.latest().replan.active.dispatchId, context.dispatchId);
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "replan").length, 1);
  const prompt = f.runtime.prompts.beginPromptRun(f.leadSession);
  try {
    for (const listener of f.router.listeners.get(f.leadSession)) {
      listener({ type: "prompt_started", cursor: 1, sessionId: f.leadSession, commandId: command.commandId, runId: prompt.runId, timestamp: Date.now() });
    }
    await waitFor(() => f.latest().activeDispatches[context.dispatchId].status === "running");
    f.runtime.contexts.bindTeamPromptContext(prompt, context);
    await f.runtime.tools.submitTeamReplan(f.leadSession, "resume", { decision: "revise", content: "Resume with a fixture", ops: [
      { op: "retry_task", taskId: `${f.run.id}:work`, note: "Use the recovery fixture" },
    ] });
  } finally {
    await f.runtime.prompts.finishPromptRun(prompt, "idle");
  }
  assert.equal(f.latest().plan.revision, 2);
  assert.equal(f.command("task", "work").input.teamExecution.attempt, 2);
  assert.equal(f.messages().filter(({ correlationId }) => correlationId === `team:${f.run.id}:replan:${context.dispatchId}:requested`).length, 1);
});

test("golden path v2", { timeout: 120_000 }, async (t) => {
  const runtime = await loadTeamTestRuntime(t, "golden-v2");
  const project = createTeamTestWorktrees(runtime.root, ["frontend", "backend"]);
  const lead = "golden-lead", a = "golden-frontend", b = "golden-backend", reviewer = "golden-reviewer";
  let room = createTeamTestRoom(runtime.rooms, {
    name: "Export Team",
    creator: { sessionId: lead, name: "Lead", role: "coordinator", cwd: project.cwd, projectRoot: project.cwd },
    members: [
      { sessionId: a, name: "A", role: "worker", ...project.worktrees.frontend },
      { sessionId: b, name: "B", role: "worker", ...project.worktrees.backend },
      { sessionId: reviewer, name: "R", role: "reviewer", cwd: project.cwd },
    ],
    coordination: { planApproval: "auto" },
  });
  // The fake sessions stand in for already-provisioned room-owned Agent Sessions.
  for (const member of room.members) {
    const specialty = member.binding.sessionId === a ? "frontend" : member.binding.sessionId === b ? "backend" : undefined;
    if (specialty) {
      runtime.rooms.updateRoomAgentProfile(room.id, lead, member.memberId, member.profile.revision, {
        capabilities: [specialty], workspacePolicy: { mode: "dedicated_worktree", integration: "coordinator_integrates" },
      });
    }
    runtime.rooms.updateRoomAgentBinding(room.id, lead, member.memberId, { managedByPiora: true });
  }
  room = runtime.rooms.getRoom(room.id);
  const router = new FakeRouter();
  const store = new runtime.stores.TeamRunStore({ roomsRoot: runtime.root, uuid: testUuid });
  const service = new runtime.coordinator.TeamCoordinatorService({ store, router, uuid: testUuid });
  globalThis.__pioraTeamRunStore = store;
  globalThis.__pioraTeamCoordinator = service;
  const { submitRoomMessage } = await runtime.jiti.import("./room-submissions.ts");
  const { buildDynamicTeamContext } = await runtime.jiti.import("./team/context-builder.ts");
  const { captureTeamRuntimeToolResult } = await runtime.jiti.import("./team-runtime-evidence.ts");
  const decisionRoute = await runtime.jiti.import("../app/api/rooms/[id]/runs/[runId]/decision/route.ts");
  const objective = "给设置页加一个导出功能";
  const intake = await submitRoomMessage(room.id, { sessionId: lead, clientPromptId: testUuid(), intent: "new_task", content: objective });
  assert.equal(intake.submission.status, "delivered");
  const runId = intake.submission.teamRunId;
  const latest = () => store.getTeamRun(room.id, runId);
  const eventLog = () => store.listTeamRunEvents(room.id, runId);
  const taskId = (slug) => `${runId}:${slug}`;
  const roomMessage = (suffix) => runtime.rooms.findRoomMessageByCorrelationId(room.id, `team:${runId}:${suffix}`);
  const command = (purpose, slug) => router.commands.findLast(({ input }) =>
    input.teamExecution.purpose === purpose && (!slug || input.teamExecution.taskId === taskId(slug)));
  const prompt = (item, perform) => withTeamTestPrompt(runtime, service, item, perform);
  assert.equal(roomMessage("accepted").replyTo, intake.message.id);
  assert.equal(latest().phase, "planning");
  assert.equal(router.commands.length, 1);
  await prompt(command("planning"), (sessionId) => runtime.tools.submitTeamPlan(sessionId, "plan", {
    objective, assumptions: [], successCriteria: [{ id: "verified", description: "Settings export works and integration is verified" }],
    tasks: [
      task("api", { title: "添加导出 API", requiredCapabilities: ["backend"], reviewRequired: true }),
      task("ui", { title: "添加设置页入口", requiredCapabilities: ["frontend"], dependsOn: ["api"], reviewRequired: true }),
      task("design", { title: "可选的自定义设计稿", requiredCapabilities: ["frontend"], dependsOn: ["ui"] }),
      task("verification", { requiredCapabilities: ["backend"], dependsOn: ["design", "ui"] }),
      task("docs", { requiredCapabilities: ["frontend"], dependsOn: ["verification"] }),
      task("notes", { requiredCapabilities: ["backend"], dependsOn: ["docs"] }),
    ],
  }));
  const card = roomMessage("plan-approval:1");
  assert.equal(card.kind, "plan_approval");
  assert.equal(latest().waitingKind, "plan_approval");
  assert.equal(command("task"), undefined);
  const approval = await decisionRoute.POST(new Request("http://local/decision", { method: "POST", body: JSON.stringify({
    sessionId: lead, kind: "plan_approval", revision: 1, decision: "approve",
  }) }), { params: Promise.resolve({ id: room.id, runId }) });
  assert.equal(approval.status, 200);
  assert.equal(command("task", "api").input.targetSessionId, b);

  const submit = (slug, { kind = "report", path = `${slug}.txt`, deliverable = `Verified ${slug}`, before } = {}) =>
    prompt(command("task", slug), async (sessionId, execution) => {
      await before?.(sessionId, execution);
      const member = room.members.find((item) => item.binding.sessionId === sessionId);
      let evidenceId;
      let name = path;
      if (kind === "commit") {
        name = project.commit(member.binding.cwd, { [path]: `${deliverable}\n` });
        assert.equal(project.verify(member.binding.cwd), "");
        const callId = testUuid();
        await captureTeamRuntimeToolResult(runtime.prompts.getActivePromptRun(sessionId), callId, "bash", { command: "git diff --check" }, {
          structuredContent: { exit_code: 0 },
        }, false);
        evidenceId = Object.values(latest().evidence).find((item) => item.toolCallId === callId && item.source === "runtime").id;
      } else {
        evidenceId = (await runtime.tools.addTeamEvidence(sessionId, "inspection", { summary: deliverable })).evidence.id;
      }
      const { artifact } = await runtime.tools.publishTeamArtifact(sessionId, "artifact", { kind, name, summary: deliverable });
      const state = await runtime.tools.submitTeamTask(sessionId, "submit", {
        summary: deliverable, evidenceIds: [evidenceId], artifactIds: [artifact.id],
        handoff: { deliverables: [deliverable], decisions: [], openIssues: [], notesForDownstream: deliverable, changedPaths: [path] },
      });
      return { artifact, evidenceId, submittedAt: state.tasks[execution.taskId].submission.submittedAt };
    });
  const review = (slug, verdict) => prompt(command("review", slug), async (sessionId) => {
    assert.equal(sessionId, reviewer);
    return runtime.tools.submitTeamReview(sessionId, "review", {
      verdict, summary: verdict === "approved" ? "Verified against the specification" : "Use the CSV filename extension",
      findings: verdict === "approved" ? [] : [{ severity: "medium", title: "File extension", detail: "Use the CSV filename extension" }], evidenceIds: [],
    });
  });

  const api = await submit("api", { kind: "commit", path: "export-api.txt", deliverable: "Export endpoint returns the configured fields" });
  await review("api", "approved");
  const acceptedReviewId = Object.values(latest().reviewDecisions).find((item) => item.taskId === taskId("api")).id;
  await submit("ui", { before(sessionId) {
    assert.equal(sessionId, a);
    const context = buildDynamicTeamContext(sessionId).message.content;
    assert.match(context, /Export endpoint returns the configured fields/);
    assert.ok(context.includes(api.artifact.commit.hash));
    assert.ok(context.includes(api.artifact.commit.branch));
  } });
  await review("ui", "changes_requested");
  assert.equal(command("task", "ui").input.targetSessionId, a);
  assert.equal(command("task", "ui").input.teamExecution.attempt, 2);
  await submit("ui", { kind: "commit", path: "export-ui.txt", before(sessionId) {
    assert.match(buildDynamicTeamContext(sessionId).message.content, /Use the CSV filename extension/);
  } });
  await review("ui", "approved");

  await prompt(command("task", "design"), (sessionId) => {
    assert.equal(sessionId, a);
    return runtime.tools.settleTeamTask(sessionId, "block", { status: "blocked", reason: "缺少设计稿" });
  });
  assert.equal(latest().replan.active.trigger.kind, "task_blocked");
  assert.equal(command("replan").input.targetSessionId, lead);
  await prompt(command("replan"), (sessionId) => runtime.tools.submitTeamReplan(sessionId, "revise", {
    decision: "revise", content: "设置页可以沿用已有交互，定制设计不影响验收。",
    ops: [
      { op: "skip_task", taskId: taskId("design"), reason: "定制设计可选" },
      { op: "update_task", taskId: taskId("verification"), patch: { dependsOn: [taskId("ui")] } },
    ],
  }));
  assert.equal(latest().tasks[taskId("design")].status, "skipped");
  await submit("verification");
  await submit("docs");
  await submit("notes");
  assert.equal(latest().phase, "integrating");
  assert.equal(command("task", "__integration").input.targetSessionId, lead);
  const finalCommit = await submit("__integration", { kind: "commit", path: "settings-export.txt", deliverable: "Integrated and verified settings export" });
  await review("__integration", "approved");
  await prompt(command("synthesis"), (sessionId) => runtime.tools.completeTeamRun(sessionId, "delivery", {
    summary: "设置页导出已完成并通过审查。", finalArtifactIds: [finalCommit.artifact.id],
    successCriteriaEvidence: { verified: [finalCommit.evidenceId] },
  }));
  assert.equal(latest().phase, "completed");
  assert.equal(latest().replan.count, 1);
  assert.equal(eventLog().some(({ event }) => event.type === "run.failed"), false);
  const expected = [
    `team:${runId}:accepted`, `team:${runId}:plan-approval:1`,
    `team:${runId}:task:${taskId("api")}:attempt:1:started`, `team:${runId}:task:${taskId("api")}:submitted:${api.submittedAt}`,
    `team:${runId}:review:${acceptedReviewId}:submitted`, `team:${runId}:plan:2`, `team:${runId}:integration:planned`,
    `team:${room.id}:${runId}:final`,
  ];
  const messages = runtime.rooms.listRoomMessages(room.id, { limit: 500 });
  const ordered = new Set(expected);
  assert.deepEqual(messages.filter(({ correlationId }) => ordered.has(correlationId)).map(({ correlationId }) => correlationId), expected);
  const correlations = messages.filter(({ teamRunId, correlationId }) => teamRunId === runId && correlationId).map(({ correlationId }) => correlationId);
  assert.equal(correlations.length, new Set(correlations).size);
  assert.equal(messages.find(({ correlationId }) => correlationId === expected.at(-1)).kind, "delivery");
});
