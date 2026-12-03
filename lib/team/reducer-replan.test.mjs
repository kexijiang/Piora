import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { deriveReadyTaskIds, reduceTeamRunEvent, replayTeamRunEvents } = await jiti.import("../team-run-reducer.ts");
const { TEAM_DEFAULTS } = await jiti.import("../team-types.ts");
const taskId = "run:work";
const downstreamId = "run:next";
const failedTrigger = { kind: "task_failed", taskId };
const invalidPlan = { code: "TEAM_INVALID_PLAN" };
const invalidTransition = { code: "TEAM_INVALID_TRANSITION" };

function task(id, dependsOn = []) {
  return {
    schemaVersion: 1, id, teamRunId: "run", title: id, description: "Make a change",
    acceptanceCriteria: ["Verified"], requiredCapabilities: [], dependsOn, priority: 0,
    status: "pending", assignmentMode: "auto", attempt: 0, maxAttempts: 3,
    reviewPolicy: { required: false, reviewerMemberIds: [], minimumApprovals: 0 },
    reviewRound: 0, createdAt: 1000, updatedAt: 1000,
  };
}

function dispatch(purpose, taskId, attempt = 1) {
  return {
    dispatchId: `${taskId}-${attempt}`, purpose, taskId, attempt, memberId: "lead", sessionId: "session-lead",
    leaseTokenHash: "fixture", status: "requested", requestedAt: 1000, updatedAt: 1000,
  };
}

function envelope(cursor, event, actor = { kind: "system", id: "piora" }) {
  return { schemaVersion: 1, id: `event-${cursor}`, roomId: "room", teamRunId: "run", cursor, at: 1000 + cursor, actor, event };
}

function runningJournal() {
  return [
    { type: "run.created", coordinatorMemberId: "lead", objective: "Deliver verified work" },
    { type: "planning.requested", dispatch: dispatch("planning", "__planning__") },
    { type: "plan.submitted",
      plan: { schemaVersion: 1, revision: 1, objective: "Deliver verified work", assumptions: [], taskIds: [taskId, downstreamId],
        successCriteria: [{ id: "done", description: "Verified delivery", required: true, status: "pending", evidenceIds: [] }],
        submittedByMemberId: "lead", createdAt: 1000, updatedAt: 1000 },
      tasks: [task(taskId), task(downstreamId, [taskId])] },
    { type: "run.started" },
  ].map((event, index) => envelope(index + 1, event));
}

function running() {
  return replayTeamRunEvents(runningJournal());
}

function apply(state, event, actor) {
  return reduceTeamRunEvent(state, envelope(state.revision + 1, event, actor));
}

function request(state, sequence = 1, trigger = failedTrigger, attempt = 1) {
  return apply(state, { type: "replan.requested", sequence, trigger, dispatch: dispatch("replan", `__replan__:${sequence}`, attempt) });
}

function revise(state, ops, addedTasks = [], revision = 2) {
  return apply(state, { type: "plan.revised", revision, reason: "Repair plan", ops, addedTasks }, { kind: "member", memberId: "lead" });
}

function resolve(state, decision = "revise") {
  return apply(state, { type: "replan.resolved", dispatchId: state.replan.active.dispatchId, decision, reason: "A decision with evidence" });
}

test("R-1: request records an active replan, serial number, dispatch and scheduling step", () => {
  const state = running();
  const next = request(state);
  assert.deepEqual(next.replan.active, { dispatchId: "__replan__:1-1", sequence: 1, trigger: failedTrigger, requestedAt: next.updatedAt });
  assert.equal(next.replan.count, 1);
  assert.equal(next.replan.sequence, 1);
  assert.equal(next.phase, "running");
  assert.equal(next.activeDispatches["__replan__:1-1"].taskId, "__replan__:1");
  assert.equal(next.schedulingSteps, state.schedulingSteps + 1);
});

test("R-2/R-3: only one replan may run and no new task is ready to dispatch", () => {
  const initial = running();
  assert.deepEqual(deriveReadyTaskIds(initial), [taskId]);
  const state = request(initial);
  assert.throws(() => request(state, 2), invalidTransition);
  assert.deepEqual(deriveReadyTaskIds(state), []);
});

test("R-4: new tasks can depend on finished work or a new slug in the same revision", () => {
  const initial = running();
  initial.tasks[taskId].status = "completed";
  const evidence = { id: "finished-evidence", source: "runtime", taskId };
  initial.evidence[evidence.id] = evidence;
  const a = { id: "verify", title: "Verify", description: "Inspect the change", acceptanceCriteria: ["Checked"], requiredCapabilities: [], dependsOn: [taskId] };
  const b = { ...a, id: "report", title: "Report", dependsOn: ["verify"] };
  const state = revise(request(initial), [{ op: "add_task", task: b }, { op: "add_task", task: a }], [
    { ...task("run:report"), ...b, id: "run:report", dependsOn: ["run:verify"] },
    { ...task("run:verify"), ...a, id: "run:verify" },
  ]);
  assert.equal(state.tasks["run:verify"].status, "pending");
  assert.deepEqual(state.plan.taskIds.slice(-2), ["run:report", "run:verify"]);
  const resolved = resolve(state);
  assert.ok(deriveReadyTaskIds(resolved).includes("run:verify"));
  assert.ok(!deriveReadyTaskIds(resolved).includes("run:report"));
  assert.deepEqual(resolved.evidence[evidence.id], evidence);
  assert.equal(resolved.tasks[taskId].status, "completed");
});

test("R-5: a cycle rejects every operation and leaves the prior projection intact", () => {
  const state = request(running());
  const before = structuredClone(state);
  assert.throws(() => revise(state, [
    { op: "update_task", taskId: downstreamId, patch: { title: "Part of the invalid batch" } },
    { op: "update_task", taskId, patch: { dependsOn: [downstreamId] } },
  ]), invalidPlan);
  assert.deepEqual(state, before);
});

test("R-6/R-7: skipping a task requires removal of its outgoing edges in the same batch", () => {
  const state = request(running());
  const skip = { op: "skip_task", taskId, reason: "Removed optional work" };
  assert.throws(() => revise(state, [skip]), invalidPlan);
  const next = revise(state, [skip, { op: "update_task", taskId: downstreamId, patch: { dependsOn: [] } }]);
  assert.equal(next.tasks[taskId].status, "skipped");
  assert.deepEqual(next.tasks[downstreamId].dependsOn, []);
  assert.equal(next.plan.revision, 2);
});

test("R-8: revisions cannot edit or skip work with a running lease", () => {
  const initial = running();
  initial.tasks[taskId].status = "running";
  const state = request(initial);
  assert.throws(() => revise(state, [{ op: "update_task", taskId, patch: { title: "Changed" } }]), invalidPlan);
  assert.throws(() => revise(state, [{ op: "skip_task", taskId, reason: "Would disrupt live work" }]), invalidPlan);
});

function retryableTask(fields) {
  const state = running();
  Object.assign(state.tasks[taskId], { status: "changes_requested", ...fields });
  return request(state, 1, { kind: "review_limit", taskId });
}

const retry = { op: "retry_task", taskId, note: "Run with the deterministic clock" };
test("R-9/R-10: either exhausted limit requires explicit extraAttempt and neither can exceed its hard cap", () => {
  const hardCap = TEAM_DEFAULTS.maxTaskAttemptsHardCap;
  assert.throws(() => revise(retryableTask({ attempt: 3 }), [retry]), invalidPlan);
  assert.throws(() => revise(retryableTask({ reviewRound: 3 }), [retry]), invalidPlan);
  assert.throws(() => revise(retryableTask({ reviewRound: 3 }), [{ op: "update_task", taskId, patch: { title: "Still exhausted" } }]), invalidPlan);
  assert.throws(() => revise(retryableTask({ attempt: hardCap, maxAttempts: hardCap }), [{ ...retry, extraAttempt: true }]), invalidPlan);
  assert.throws(() => revise(retryableTask({ reviewRound: hardCap, maxReviewRounds: hardCap }), [{ ...retry, extraAttempt: true }]), invalidPlan);
});

test("R-11: revision retains attempt history and dependencies while adding a note and unlocking limits", () => {
  const history = [{ attempt: 3, memberId: "old", outcome: "changes_requested", reason: "Fix clock", at: 900 }];
  const state = retryableTask({ history, attempt: 3, reviewRound: 3, assignedMemberId: "old", assignedSessionId: "old", submission: { summary: "old" }, lease: { tokenHash: "old" } });
  const next = revise(state, [
    { op: "update_task", taskId, patch: { description: "Use a deterministic clock" } },
    { ...retry, extraAttempt: true, preferredMemberId: "lead" },
  ]);
  const updated = next.tasks[taskId];
  assert.equal(updated.status, "ready");
  assert.equal(updated.attempt, 3);
  assert.equal(updated.maxAttempts, 4);
  assert.equal(updated.maxReviewRounds, 4);
  assert.equal(updated.preferredMemberId, "lead");
  assert.deepEqual(updated.history, history);
  assert.deepEqual(updated.coordinatorNotes, [{ planRevision: 2, note: retry.note, at: next.updatedAt }]);
  assert.equal(updated.assignedMemberId, undefined);
  assert.equal(updated.submission, undefined);
  assert.equal(updated.lease, undefined);
});

test("R-12: plan revision numbers cannot skip a version", () => {
  assert.throws(() => revise(request(running()), [retry], [], 3), invalidPlan);
});

test("R-13: user guidance advances the replan sequence without consuming the counted limit", () => {
  const initial = resolve(request(running()));
  const state = request(initial, 2, { kind: "user_guidance", messageId: "next-guidance" });
  assert.equal(state.replan.count, 1);
  assert.equal(state.replan.sequence, 2);
  const deferred = { type: "replan.trigger_deferred", trigger: { kind: "user_guidance", messageId: "another" } };
  assert.equal(apply(apply(state, deferred), deferred).replan.pendingTriggers.length, 1);
  const many = Array.from({ length: 15 }, (_, n) => n).reduce((current, n) => apply(current, {
    type: "replan.trigger_deferred", trigger: { kind: "user_guidance", messageId: `message-${n}` },
  }), state);
  assert.equal(many.replan.pendingTriggers.length, 10);
  assert.equal(many.replan.pendingTriggers.at(-1).messageId, "message-14");
});

test("R-14: ordinary resume clears pending triggers; a replan answer is durable and retains blocked work", () => {
  const initial = running();
  initial.tasks[taskId].status = "blocked";
  const active = request(initial);
  const deferred = apply(active, { type: "replan.trigger_deferred", trigger: { kind: "user_guidance", messageId: "old" } });
  const waiting = apply(resolve(deferred, "ask_user"), { type: "run.waiting_user", reason: "Which source?", waitingKind: "question" });
  const resumed = apply(waiting, { type: "run.resumed", guidance: "Use A", answerMessageId: "answer" });
  assert.deepEqual(resumed.replan.pendingTriggers, [{ kind: "user_guidance", guidance: "Use A", messageId: "answer" }]);
  assert.equal(resumed.replan.count, 1);
  assert.equal(resumed.replan.resumeWithReplan, undefined);
  assert.equal(resumed.waitingKind, undefined);
  assert.equal(resumed.tasks[taskId].status, "blocked");
  const legacy = apply(deferred, { type: "run.waiting_user", reason: "Which source?", waitingKind: "question" });
  assert.deepEqual(apply(legacy, { type: "run.resumed" }).replan.pendingTriggers, []);
  for (const waitingKind of ["plan_approval", "budget"]) {
    const confirmation = apply(initial, { type: "run.waiting_user", reason: "Confirm", waitingKind });
    assert.throws(() => apply(confirmation, { type: "run.resumed" }), invalidTransition);
  }
});

test("R-15: an unmodified v1 Room journal replays without new replan state", () => {
  const state = replayTeamRunEvents(JSON.parse(JSON.stringify(runningJournal())));
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.replan, undefined);
  assert.equal(state.waitingKind, undefined);
  assert.equal(state.plan.revision, 1);
  assert.deepEqual(deriveReadyTaskIds(state), [taskId]);
});

test("R-16: failing a replan dispatch preserves every task and retries only that cycle", () => {
  const state = request(running());
  const { dispatchId } = state.replan.active;
  const failed = apply(state, { type: "dispatch.failed", taskId: "__replan__:1", dispatchId, reason: "Transport closed" });
  assert.deepEqual(failed.tasks, state.tasks);
  assert.equal(failed.replan.active, undefined);
  assert.equal(failed.activeDispatches[dispatchId].status, "failed");
  assert.throws(() => request(failed, 1, failedTrigger, 1), { code: "TEAM_INVALID_CONTEXT" });
  const retry = request(failed, 1, failedTrigger, 2);
  assert.equal(retry.replan.count, 1);
  assert.equal(retry.replan.sequence, 1);
  assert.equal(retry.activeDispatches[retry.replan.active.dispatchId].attempt, 2);
});

test("plan revisions keep successful criteria intact and require added-task identity and definitions to match", () => {
  const original = running();
  original.successCriteria[0].status = "satisfied";
  const state = request(original);
  assert.throws(() => revise(state, [{ op: "drop_success_criterion", criterionId: "done", reason: "Already satisfied" }]), invalidPlan);
  const draft = { id: "extra", title: "Extra", description: "Do extra work", acceptanceCriteria: ["Done"], requiredCapabilities: [], dependsOn: [] };
  assert.throws(() => revise(state, [{ op: "add_task", task: draft }], [task("run:extra")]), invalidPlan);
  const revised = revise(state, [{ op: "add_success_criterion", criterion: { id: "report", description: "Send report", required: false } }]);
  assert.equal(revised.successCriteria[1].status, "pending");
  assert.deepEqual(revised.plan.successCriteria[1], revised.successCriteria[1]);
  assert.equal(revised.successCriteria[0].status, "satisfied");
  assert.throws(() => revise(state, [{ op: "add_success_criterion", criterion: { id: "done", description: "Duplicate" } }]), invalidPlan);
});
