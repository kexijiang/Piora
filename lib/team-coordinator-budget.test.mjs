import assert from "node:assert/strict";
import test from "node:test";
import { createTeamTestRoom, FakeRouter, loadTeamTestRuntime, startTeamTestRun, testUuid, withTeamTestPrompt } from "./team-test-helpers.mjs";

const draft = (id, dependsOn = [], reviewRequired = false) => ({
  id, title: id, description: `Verify ${id}`, acceptanceCriteria: ["Verified"], requiredCapabilities: [], dependsOn, reviewRequired,
});
const defaults = { maxWallClockMs: 0, maxDispatches: 0 };

async function fixture(t, label, { budget, tasks = [draft("first"), draft("second", ["first"])], legacy, router } = {}) {
  const runtime = await loadTeamTestRuntime(t, label);
  const lead = `${label}-lead`;
  let clock = Date.now();
  const now = () => clock;
  const roomOptions = {
    name: label, creator: { sessionId: lead, role: "coordinator" },
    members: [
      { sessionId: `${label}-first`, role: "worker" }, { sessionId: `${label}-second`, role: "worker" },
      { sessionId: `${label}-reviewer`, role: "reviewer" },
    ],
    coordination: { budget: { ...defaults, ...budget }, maxConcurrency: 3 },
  };
  let f;
  if (legacy) {
    const room = createTeamTestRoom(runtime.rooms, roomOptions);
    const store = new runtime.stores.TeamRunStore({ roomsRoot: runtime.root, now, uuid: testUuid });
    const legacyRouter = new FakeRouter();
    const service = new runtime.coordinator.TeamCoordinatorService({ store, router: legacyRouter, now, uuid: testUuid });
    globalThis.__pioraTeamRunStore = store;
    globalThis.__pioraTeamCoordinator = service;
    const run = await store.createTeamRun({
      roomId: room.id, coordinatorMemberId: room.coordination.coordinatorMemberId, objective: "Imported plan",
      createdBy: { kind: "user", id: "test-user" },
    });
    await service.reconcile(room.id, run.id, "startup");
    f = { room, store, service, run, router: legacyRouter, latest: () => store.getTeamRun(room.id, run.id) };
  } else f = await startTeamTestRun(runtime, roomOptions, { now, router });
  const { isBudgetExceeded } = await runtime.jiti.import("./team/budget.ts");
  const { replayTeamRunEvents } = await runtime.jiti.import("./team-run-reducer.ts");
  const { isCurrentRoomQuestion } = await runtime.jiti.import("./room-question.ts");
  const decisionRoute = await runtime.jiti.import("../app/api/rooms/[id]/runs/[runId]/decision/route.ts");
  const resumeRoute = await runtime.jiti.import("../app/api/rooms/[id]/runs/[runId]/resume/route.ts");
  const roomRoute = await runtime.jiti.import("../app/api/rooms/[id]/route.ts");
  const taskId = (slug) => `${f.run.id}:${slug}`;
  const command = (purpose, slug) => f.router.commands.findLast(({ input }) => input.teamExecution?.purpose === purpose && (!slug || input.teamExecution.taskId === taskId(slug)));
  const prompt = (item, perform) => withTeamTestPrompt(runtime, f.service, item, perform, now);
  const call = (route, input) => route.POST(new Request("http://local/decision", { method: "POST", body: JSON.stringify({ sessionId: lead, ...input }) }), {
    params: Promise.resolve({ id: f.room.id, runId: f.run.id }),
  });
  if (command("planning")) {
    await prompt(command("planning"), (sessionId) => runtime.tools.submitTeamPlan(sessionId, "plan", {
      objective: f.run.objective, assumptions: [], successCriteria: [], tasks,
    }));
  }
  return {
    ...f, runtime, now, taskId, command, prompt, isCurrentRoomQuestion, replayTeamRunEvents,
    advance: (ms) => { clock += ms; },
    exceeded: () => isBudgetExceeded(f.latest(), now()),
    reconcile: () => f.service.reconcile(f.room.id, f.run.id, "manual"),
    events: () => f.store.listTeamRunEvents(f.room.id, f.run.id),
    message: (extension = 0) => runtime.rooms.findRoomMessageByCorrelationId(f.room.id, `team:${f.run.id}:budget:${extension}`),
    decide: (decision) => call(decisionRoute, { kind: "budget", decision }),
    resume: () => call(resumeRoute, {}),
    configure: (limits) => call(roomRoute, { action: "configure", mode: "team", budget: limits }),
    finish: (slug) => prompt(command("task", slug), async (sessionId) => {
      const { evidence } = await runtime.tools.addTeamEvidence(sessionId, "evidence", { summary: "Checked the result" });
      return runtime.tools.submitTeamTask(sessionId, "submit", {
        summary: `Finished ${slug}`, evidenceIds: [evidence.id], artifactIds: [],
        handoff: { deliverables: ["Verified result"], decisions: [], openIssues: [], notesForDownstream: "Use the verified result.", changedPaths: [] },
      });
    }),
    approve: (slug) => prompt(command("review", slug), (sessionId) => runtime.tools.submitTeamReview(sessionId, "review", {
      verdict: "approved", summary: "All acceptance criteria verified", findings: [], evidenceIds: [],
    })),
  };
}

test("BG-1: the full dispatch limit stops new work and opens one budget decision after active work settles", async (t) => {
  const f = await fixture(t, "budget-count", {
    budget: { maxDispatches: 3 }, tasks: [draft("first"), draft("second"), draft("third"), draft("last", ["first", "second"])],
  });
  const starting = f.latest();
  assert.equal(starting.budget.dispatchCount, 3);
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "task").length, 2);
  assert.ok(f.command("task", "first"));
  assert.ok(f.command("task", "second"));
  assert.equal(f.command("task", "third"), undefined);
  assert.equal(f.message(), undefined);
  await f.finish("first");
  assert.equal(f.latest().phase, "running");
  assert.equal(f.command("task", "third"), undefined);
  assert.equal(f.message(), undefined);
  const waiting = await f.finish("second");
  assert.equal(waiting.phase, "waiting_user");
  assert.equal(waiting.waitingKind, "budget");
  assert.equal(waiting.budget.dispatchCount, 3);
  assert.equal(f.message().kind, "budget_limit");
  assert.match(f.message().content, /已执行 3 步/);
  assert.equal(f.isCurrentRoomQuestion(f.message(), waiting), false);
  await f.reconcile();
  const messages = f.runtime.rooms.listRoomMessages(f.room.id, { limit: 100 });
  assert.equal(messages.filter((message) => message.kind === "budget_limit").length, 1);
  assert.equal(f.command("synthesis"), undefined);
});

test("BG-2: wall-clock exhaustion keeps active review and evidence settlement enabled", async (t) => {
  const f = await fixture(t, "budget-clock", {
    budget: { maxWallClockMs: 1_000 }, tasks: [draft("first", [], true), draft("second", ["first"])],
  });
  await f.finish("first");
  assert.equal(f.latest().phase, "reviewing");
  assert.equal(f.latest().budget.dispatchCount, 3);
  f.advance(1000);
  assert.equal(f.exceeded(), false);
  f.advance(1);
  assert.equal(f.exceeded(), true);
  const draining = await f.reconcile();
  assert.equal(draining.phase, "reviewing");
  assert.equal(f.message(), undefined);
  assert.equal(f.command("task", "second"), undefined);
  await f.approve("first");
  const waiting = f.latest();
  assert.equal(waiting.tasks[f.taskId("first")].status, "completed");
  assert.equal(waiting.phase, "waiting_user");
  assert.equal(waiting.waitingKind, "budget");
  assert.equal(f.message().kind, "budget_limit");
  assert.equal(f.command("task", "second"), undefined);
});

test("BG-3: the decision route extends both limits and resumes while generic resume stays rejected", async (t) => {
  const f = await fixture(t, "budget-extend", { budget: { maxDispatches: 2, maxWallClockMs: 101 } });
  await f.finish("first");
  const waiting = f.latest();
  const rejected = await f.resume();
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error.code, "TEAM_INVALID_TRANSITION");
  const response = await f.decide("extend");
  assert.equal(response.status, 200);
  const { run } = await response.json();
  assert.equal(run.phase, "running");
  assert.equal(run.waitingKind, undefined);
  assert.deepEqual(run.budget.limits, { maxDispatches: 3, maxWallClockMs: 152 });
  assert.equal(run.budget.extensions, 1);
  assert.equal(run.retryGeneration, waiting.retryGeneration + 1);
  assert.equal(run.budget.dispatchCount, 3);
  assert.ok(f.command("task", "second"));
  const events = f.events();
  const extension = events.findIndex(({ event }) => event.type === "run.budget_extended");
  const afterExtension = f.replayTeamRunEvents(events.slice(0, extension + 1));
  assert.equal(afterExtension.schedulingSteps, waiting.schedulingSteps);
  assert.equal(afterExtension.budget.dispatchCount, waiting.budget.dispatchCount);
  await f.finish("second");
  assert.equal(f.latest().waitingKind, "budget");
  assert.equal(f.message(1).kind, "budget_limit");
  assert.notEqual(f.message(1).id, f.message().id);
});

test("BG-4: stopping from the budget decision uses durable cancellation and preserves completed work", async (t) => {
  const f = await fixture(t, "budget-stop", { budget: { maxDispatches: 2 } });
  await f.finish("first");
  const result = await f.decide("stop");
  assert.equal(result.status, 200);
  const { run } = await result.json();
  assert.equal(run.phase, "cancelled");
  assert.equal(run.tasks[f.taskId("first")].status, "completed");
  assert.equal(run.tasks[f.taskId("second")].status, "cancelled");
  assert.equal(f.command("task", "second"), undefined);
  assert.deepEqual(f.events().slice(-2).map(({ event }) => event.type), ["run.stop_requested", "run.cancelled"]);
  const repeated = await f.decide("stop");
  assert.equal(repeated.status, 409);
});

test("BG-5: zero limits do not pause a run and dispatch accounting still includes reviews and synthesis", async (t) => {
  const f = await fixture(t, "budget-unlimited", { tasks: [draft("first", [], true)] });
  f.advance(8 * 60 * 60_000);
  await f.finish("first");
  await f.approve("first");
  assert.equal(f.exceeded(), false);
  assert.equal(f.latest().phase, "synthesizing");
  assert.equal(f.latest().budget.dispatchCount, 4);
  assert.equal(f.message(), undefined);
});

test("BG-5: old event journals without limits stay unlimited even if the current room is limited", async (t) => {
  const f = await fixture(t, "budget-legacy", { legacy: true, budget: { maxDispatches: 1, maxWallClockMs: 1 } });
  assert.equal(f.latest().budget, undefined);
  assert.equal(Object.hasOwn(f.events()[0].event, "budgetLimits"), false);
  f.advance(100_000);
  await f.finish("first");
  await f.finish("second");
  assert.equal(f.replayTeamRunEvents(f.events()).budget, undefined);
  assert.equal(f.exceeded(), false);
  assert.equal(f.latest().phase, "synthesizing");
});

test("BG-6: editing room settings persists the new budget without changing an existing run", async (t) => {
  const f = await fixture(t, "budget-snapshot", { budget: { maxDispatches: 20, maxWallClockMs: 5_000 } });
  const invalid = await f.configure({ maxDispatches: -1, maxWallClockMs: 1 });
  assert.equal(invalid.status, 400);
  const updated = await f.configure({ maxDispatches: 1, maxWallClockMs: 1 });
  assert.equal(updated.status, 200);
  assert.deepEqual(f.runtime.rooms.getRoom(f.room.id).coordination.budget, { maxDispatches: 1, maxWallClockMs: 1 });
  assert.deepEqual(f.latest().budget.limits, { maxDispatches: 20, maxWallClockMs: 5_000 });
  assert.deepEqual(f.events()[0].event.budgetLimits, f.latest().budget.limits);
  f.advance(2);
  await f.finish("first");
  assert.ok(f.command("task", "second"));
  assert.equal(f.latest().phase, "running");
});

test("an expired task lease is released during budget drain and never starts a replacement dispatch", async (t) => {
  const f = await fixture(t, "budget-lease", { budget: { maxWallClockMs: 1000 } });
  const current = f.command("task", "first");
  await f.prompt(current, () => {});
  const task = f.latest().tasks[f.taskId("first")];
  f.advance(task.lease.expiresAt - f.now() + 1);
  const waiting = await f.reconcile();
  assert.equal(waiting.waitingKind, "budget");
  assert.equal(waiting.tasks[task.id].lease, undefined);
  assert.equal(waiting.activeDispatches[current.input.teamExecution.dispatchId].status, "interrupted");
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "task").length, 1);
});

test("planning transport retries consume the cap before any further planning call", async (t) => {
  let attempts = 0;
  class RejectPlanning extends FakeRouter {
    async dispatchSessionMessage() {
      attempts += 1;
      throw new Error("Transport unavailable");
    }
  }
  const f = await fixture(t, "budget-planning", { budget: { maxDispatches: 1 }, router: new RejectPlanning() });
  assert.equal(attempts, 1);
  assert.equal(f.latest().waitingKind, "budget");
  assert.equal(f.latest().plan, undefined);
  assert.equal(f.latest().budget.dispatchCount, 1);
});

test("replan dispatches count toward the budget and extension resumes the same cycle and attempt sequence", async (t) => {
  const f = await fixture(t, "budget-replan", { budget: { maxDispatches: 3 } });
  await f.prompt(f.command("task", "first"), (sessionId) => f.runtime.tools.settleTeamTask(sessionId, "block", {
    status: "blocked", reason: "Need another fixture",
  }));
  const first = f.command("replan");
  assert.equal(f.latest().budget.dispatchCount, 3);
  assert.equal(first.input.teamExecution.taskId, "__replan__:1");
  assert.equal(first.input.teamExecution.attempt, 1);
  await f.service.onSessionCommandEvent({
    cursor: 1, type: "command_completed", commandId: first.commandId, sessionId: first.input.targetSessionId, timestamp: f.now(),
  });
  assert.equal(f.latest().waitingKind, "budget");
  assert.equal(f.command("replan").commandId, first.commandId);
  const response = await f.decide("extend");
  assert.equal(response.status, 200);
  assert.equal(f.latest().replan.count, 1);
  assert.equal(f.latest().budget.dispatchCount, 4);
  const resumed = f.command("replan");
  assert.equal(resumed.input.teamExecution.taskId, "__replan__:1");
  assert.equal(resumed.input.teamExecution.attempt, 2);
});
