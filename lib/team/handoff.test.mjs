import assert from "node:assert/strict";
import test from "node:test";
import { loadTeamTestRuntime, startTeamTestRun, withTeamTestPrompt } from "../team-test-helpers.mjs";

const runtime = await loadTeamTestRuntime(test, "handoff");
const { validateHandoff } = await runtime.jiti.import("./team/handoff.ts");
const { buildDynamicTeamContext } = await runtime.jiti.import("./team/context-builder.ts");
const { tools, rooms } = runtime;

const handoff = {
  deliverables: ["Interface contract"],
  decisions: ["Use the stable field names"],
  openIssues: [],
  notesForDownstream: "Use the endpoint contract to write the importer.",
  changedPaths: ["docs/api.md"],
};

const draft = (id, dependsOn = []) => ({
  id, title: id, description: `Produce ${id}`, dependsOn, acceptanceCriteria: ["Verified"], requiredCapabilities: [], reviewRequired: false,
});

async function plannedScenario(tasks) {
  const scenario = await startTeamTestRun(runtime, {
    name: "Handoff team", creator: { sessionId: "handoff-lead", name: "Lead" },
    members: [{ sessionId: "handoff-worker", name: "Worker", role: "worker" }],
  });
  await withTeamTestPrompt(runtime, scenario.service, scenario.router.commands[0], (sessionId) => tools.submitTeamPlan(sessionId, "plan", {
    objective: scenario.run.objective, assumptions: [], successCriteria: [{ id: "done", description: "Result delivered" }], tasks,
  }));
  return scenario;
}

test("F2-1/F2-2: submit_task requires a handoff only for tasks that have dependents", async () => {
  const { run, room, router, service, latest } = await plannedScenario([draft("upstream"), draft("leaf", ["upstream"])]);
  const limitedHandoff = {
    ...handoff, deliverables: Array.from({ length: 7 }, (_, index) => `deliverable ${index + 1}`),
    openIssues: Array.from({ length: 5 }, (_, index) => `open issue ${index + 1}`),
  };
  const firstCommand = router.commands.at(-1);
  assert.equal(firstCommand.input.teamExecution.taskId, `${run.id}:upstream`);
  await withTeamTestPrompt(runtime, service, firstCommand, async (sessionId) => {
    const before = latest();
    const input = { summary: "Upstream ready", evidenceIds: [], artifactIds: [] };
    await assert.rejects(tools.submitTeamTask(sessionId, "missing", input), {
      code: "TEAM_HANDOFF_REQUIRED", status: 409, message: /deliverables.*notesForDownstream.*submit_task/,
    });
    assert.deepEqual(latest(), before);
    await tools.submitTeamTask(sessionId, "valid", { ...input, handoff: limitedHandoff });
  });
  assert.deepEqual(latest().tasks[`${run.id}:upstream`].submission.handoff, limitedHandoff);
  const milestone = rooms.listRoomMessages(room.id).find((message) => message.content.includes("我已完成并提交"));
  assert.ok(milestone);
  assert.match(milestone.content, /Upstream ready\n\n- deliverable 1/);
  assert.equal(milestone.content.match(/^- deliverable /gm).length, 5);
  assert.equal(milestone.content.match(/^⚠ open issue /gm).length, 3);

  const leafCommand = router.commands.at(-1);
  assert.equal(leafCommand.input.teamExecution.taskId, `${run.id}:leaf`);
  await withTeamTestPrompt(runtime, service, leafCommand, async (sessionId) => {
    assert.match(buildDynamicTeamContext(sessionId).message.content, /Upstream handoffs:[\s\S]*deliverable 1[\s\S]*Use the endpoint contract/);
    await tools.submitTeamTask(sessionId, "leaf", { summary: "Leaf ready", evidenceIds: [], artifactIds: [] });
  });
  assert.equal(latest().tasks[`${run.id}:leaf`].status, "completed");
  assert.equal(latest().tasks[`${run.id}:leaf`].submission.handoff, undefined);
});

test("F2-3: changedPaths stays repository-relative on Windows and POSIX", () => {
  const state = { tasks: { leaf: { dependsOn: [] } } };
  for (const path of ["../x", "dir/../x", "dir\\..\\x", "C:\\x", "C:x", "/etc/file", "\\\\server\\share\\x"]) {
    assert.throws(() => validateHandoff(state, "leaf", { ...handoff, changedPaths: [path] }), { code: "TEAM_INVALID_INPUT" });
  }
  assert.deepEqual(validateHandoff(state, "leaf", handoff), handoff);
  assert.throws(() => validateHandoff(state, "leaf", { ...handoff, notesForDownstream: "波".repeat(2731) }), { code: "TEAM_INVALID_INPUT" });
  const upperBound = { ...handoff, notesForDownstream: "波".repeat(2730) + "ab" };
  assert.deepEqual(validateHandoff(state, "leaf", upperBound), upperBound);
});

test("F2-9: the retry prompt receives the previous failure and last reported progress", async () => {
  const { router, service, latest } = await plannedScenario([draft("leaf")]);
  const first = router.commands.at(-1);
  await withTeamTestPrompt(runtime, service, first, (sessionId) => tools.reportTeamProgress(sessionId, "progress", "Read half of the report"));
  await service.onSessionCommandEvent({
    cursor: 2, type: "command_completed", sessionId: first.input.targetSessionId, commandId: first.commandId, timestamp: Date.now(),
  });
  const retry = router.commands.at(-1);
  assert.notEqual(retry.commandId, first.commandId);
  assert.equal(retry.input.teamExecution.attempt, 2);
  const task = latest().tasks[retry.input.teamExecution.taskId];
  assert.equal(task.history[0].outcome, "interrupted");
  await withTeamTestPrompt(runtime, service, retry, (sessionId) => {
    const { message } = buildDynamicTeamContext(sessionId);
    assert.match(message.content, /Previous attempts of this task:/);
    assert.ok(message.content.includes(task.history[0].reason));
    assert.match(message.content, /Last progress: Read half of the report/);
  });
});

test("task.submitted accepts exactly 256 KiB serialized and rejects the next byte without writing", async () => {
  const { run, room, store, router, service, latest } = await plannedScenario([draft("leaf")]);
  await withTeamTestPrompt(runtime, service, router.commands.at(-1), async (_sessionId, context) => {
    const before = latest();
    const id = "submission-size";
    const at = 20_000;
    const actor = { kind: "system", id: "piora" };
    const blank = {
      type: "task.submitted", taskId: context.taskId,
      submission: { summary: "", evidenceIds: [], artifactIds: [], submittedAt: at, handoff },
    };
    const base = { schemaVersion: 1, id, cursor: before.revision + 1, roomId: room.id, teamRunId: run.id, at, actor,
      captureTaskHistory: true, event: blank };
    const remaining = 256 * 1024 - Buffer.byteLength(JSON.stringify(base));
    const summary = "\u0001".repeat(Math.floor(remaining / 6)) + "x".repeat(remaining % 6);
    const input = (payload) => ({ id, at, actor, event: { ...blank, submission: { ...blank.submission, summary: payload } } });
    await assert.rejects(store.appendTeamRunEvents(room.id, run.id, before.revision, [input(summary + "x")]), {
      code: "TEAM_INPUT_TOO_LARGE", status: 413,
    });
    assert.deepEqual(latest(), before);
    const saved = await store.appendTeamRunEvents(room.id, run.id, before.revision, [input(summary)]);
    assert.equal(saved.tasks[context.taskId].submission.summary, summary);
    assert.equal(Buffer.byteLength(JSON.stringify(store.listTeamRunEvents(room.id, run.id).at(-1))), 256 * 1024);
  });
});
