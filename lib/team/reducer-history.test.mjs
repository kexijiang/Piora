import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { replayTeamRunEvents, reduceTeamRunEvent } = await createJiti(import.meta.url).import("../team-run-reducer.ts");
const roomId = "history-room";
const runId = "history-run";
const taskId = `${runId}:task`;

function journal({ attempts = 2, history = true, progress = "写到一半", reason } = {}) {
  const events = [];
  const append = (event, record = false) => events.push({
    schemaVersion: 1, id: `event-${events.length + 1}`, cursor: events.length + 1, at: 1000 + events.length,
    roomId, teamRunId: runId, actor: { kind: "system", id: "piora" },
    ...(history && record ? { captureTaskHistory: true } : {}), event,
  });
  const dispatch = (purpose, taskId, attempt, memberId) => ({
    dispatchId: `${purpose}-${attempt}`, purpose, taskId, attempt, memberId, sessionId: `session-${memberId}`,
    leaseTokenHash: "test-hash", status: "requested", requestedAt: 1000, updatedAt: 1000,
  });
  append({ type: "run.created", objective: "Track failed attempts", coordinatorMemberId: "lead" });
  append({ type: "planning.requested", dispatch: dispatch("planning", "__planning__", 1, "lead") });
  append({
    type: "plan.submitted",
    plan: { schemaVersion: 1, revision: 1, objective: "History", assumptions: [], successCriteria: [], taskIds: [taskId],
      submittedByMemberId: "lead", createdAt: 1000, updatedAt: 1000 },
    tasks: [{
      schemaVersion: 1, teamRunId: runId, id: taskId, title: "Attempt tests", description: "Test attempts", acceptanceCriteria: ["Verified"],
      requiredCapabilities: [], dependsOn: [], priority: 0, status: "pending", assignmentMode: "auto", attempt: 0, maxAttempts: attempts,
      reviewPolicy: { required: false, reviewerMemberIds: [], minimumApprovals: 0 }, reviewRound: 0, createdAt: 1000, updatedAt: 1000,
    }],
  });
  append({ type: "run.started" });
  append({ type: "task.ready", taskId });
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const memberId = attempt === 1 ? "original" : "alternate";
    const active = dispatch("task", taskId, attempt, memberId);
    append({ type: "task.dispatch_requested", taskId, dispatch: active, leaseTokenHash: active.leaseTokenHash });
    append({ type: "task.prompt_started", taskId, dispatchId: active.dispatchId, promptRunId: `prompt-${attempt}` });
    if (attempt === 1 || (progress && progress !== "写到一半")) {
      append({ type: "task.heartbeat", taskId, dispatchId: active.dispatchId, expiresAt: 1_000_000, progress }, true);
    }
    append({ type: "task.failed", taskId, reason: reason ?? `Failure ${attempt}`, retryable: attempt < attempts }, true);
    if (attempt < attempts) append({ type: "task.requeued", taskId, reason: "Retry work" });
  }
  return events;
}

test("F2-4/F2-5: requeue preserves attempts and failure captures and clears the current progress", () => {
  const events = journal();
  const heartbeat = events.findIndex(({ event }) => event.type === "task.heartbeat");
  const inProgress = replayTeamRunEvents(events.slice(0, heartbeat + 1));
  assert.equal(inProgress.tasks[taskId].lastProgress, "写到一半");
  assert.equal(inProgress.tasks[taskId].history, undefined);
  const state = replayTeamRunEvents(events);
  assert.deepEqual(state, events.reduce((current, event) => reduceTeamRunEvent(current, event), undefined));
  const task = state.tasks[taskId];
  assert.equal(task.submission, undefined);
  assert.equal(task.lastProgress, undefined);
  assert.deepEqual(task.history.map(({ at, ...attempt }) => { assert.ok(at >= 1000); return attempt; }), [
    { attempt: 1, memberId: "original", outcome: "failed", reason: "Failure 1", lastProgress: "写到一半" },
    { attempt: 2, memberId: "alternate", outcome: "failed", reason: "Failure 2" },
  ]);
});

test("F2-6: only the latest 20 task attempts survive with UTF-8-safe reasons and progress", () => {
  const task = replayTeamRunEvents(journal({ attempts: 24, reason: "界".repeat(900), progress: "🧪".repeat(300) })).tasks[taskId];
  assert.deepEqual(task.history.map((attempt) => attempt.attempt), Array.from({ length: 20 }, (_, index) => index + 5));
  const latest = task.history.at(-1);
  assert.match(latest.reason, /…$/);
  assert.match(latest.lastProgress, /…$/);
  assert.ok(Buffer.byteLength(latest.reason) <= 2 * 1024);
  assert.ok(Buffer.byteLength(latest.lastProgress) <= 1024);
  assert.doesNotMatch(latest.reason + latest.lastProgress, /�/);
});

test("F2-10: completed replay of a v1 journal does not synthesize history for pre-upgrade attempts", () => {
  const events = journal({ history: false });
  assert.equal(events.some((entry) => "captureTaskHistory" in entry), false);
  const state = replayTeamRunEvents(events);
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.tasks[taskId].status, "failed");
  assert.equal(state.tasks[taskId].attempt, 2);
  assert.equal(state.tasks[taskId].history, undefined);
  assert.equal(state.tasks[taskId].lastProgress, undefined);
});

test("a delayed command failure from a legacy journal cannot interrupt the next attempt or duplicate its history", () => {
  const events = journal({ progress: "active work" }).slice(0, -1);
  const previous = events.at(-1);
  const before = replayTeamRunEvents(events);
  const state = replayTeamRunEvents([...events, {
    ...previous, cursor: previous.cursor + 1, at: previous.at + 1, id: "late-failure",
    event: { type: "dispatch.failed", taskId, dispatchId: "task-1", reason: "Delayed failure" },
  }]);
  assert.equal(state.activeDispatches["task-1"].status, "failed");
  assert.equal(state.activeDispatches["task-2"].status, "running");
  assert.equal(state.tasks[taskId].lease?.dispatchId, "task-2");
  assert.deepEqual(state.tasks[taskId], before.tasks[taskId]);
});

test("legacy failure events can still settle through the subsequent dispatch failure event", () => {
  const events = journal({ history: false, attempts: 1 });
  const previous = events.at(-1);
  const state = replayTeamRunEvents([...events, {
    ...previous, cursor: previous.cursor + 1, at: previous.at + 1, id: "old-dispatch-terminal",
    event: { type: "dispatch.failed", taskId, dispatchId: "task-1", reason: "Old command ended" },
  }]);
  assert.equal(state.tasks[taskId].status, "failed");
  assert.equal(state.activeDispatches["task-1"].status, "failed");
  assert.equal(state.tasks[taskId].history, undefined);
});
