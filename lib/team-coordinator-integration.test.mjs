import assert from "node:assert/strict";
import test from "node:test";
import { createTeamTestWorktrees, loadTeamTestRuntime, startTeamTestRun, testUuid, withTeamTestPrompt } from "./team-test-helpers.mjs";

const planned = (id, extra = {}) => ({
  id, title: id, description: `Implement ${id}`, acceptanceCriteria: ["Verified result"], dependsOn: [],
  requiredCapabilities: [], reviewRequired: false, ...extra,
});

async function fixture(t, label, { tasks, workers = ["api"], useWorktrees = true, artifactOnly = false, leadReviews = false } = {}) {
  const runtime = await loadTeamTestRuntime(t, label);
  const project = useWorktrees ? createTeamTestWorktrees(runtime.root, workers) : undefined;
  const lead = `${label}-lead`;
  const f = await startTeamTestRun(runtime, {
    name: label,
    creator: { sessionId: lead, name: "Lead", role: "coordinator", cwd: project?.cwd, projectRoot: project?.cwd },
    members: [
      ...workers.map((name) => ({ sessionId: `${label}-${name}`, name, role: "worker", ...project?.worktrees[name] })),
      { sessionId: `${label}-review`, name: "Review", role: "reviewer", cwd: project?.cwd },
    ],
  });
  for (const name of workers) {
    const worker = runtime.rooms.getRoom(f.room.id).members.find((member) => member.binding.sessionId === `${label}-${name}`);
    runtime.rooms.updateRoomAgentProfile(f.room.id, lead, worker.memberId, worker.profile.revision, {
      capabilities: [name],
      workspacePolicy: { mode: useWorktrees ? "dedicated_worktree" : "shared", integration: artifactOnly ? "artifact_only" : "coordinator_integrates" },
    });
  }
  if (leadReviews || artifactOnly) {
    const { writeRoom } = await runtime.jiti.import("./rooms/storage.ts");
    const room = runtime.rooms.getRoom(f.room.id);
    const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId);
    if (leadReviews) room.coordination.defaultReviewerMemberIds.unshift(coordinator.memberId);
    if (artifactOnly) coordinator.profile.workspacePolicy.integration = "artifact_only";
    writeRoom(room);
  }
  const command = (purpose, slug) => f.router.commands.findLast(({ input }) => (
    input.teamExecution.purpose === purpose && (!slug || input.teamExecution.taskId === `${f.run.id}:${slug}`)
  ));
  const prompt = (promptCommand, perform) => withTeamTestPrompt(runtime, f.service, promptCommand, perform);
  const { captureTeamRuntimeToolResult } = await runtime.jiti.import("./team-runtime-evidence.ts");
  const { buildDynamicTeamContext } = await runtime.jiti.import("./team/context-builder.ts");
  const activePlanTasks = tasks ?? workers.map((name) => planned(name, { requiredCapabilities: [name] }));
  await prompt(command("planning"), (sessionId) => runtime.tools.submitTeamPlan(sessionId, "plan", {
    objective: f.run.objective, assumptions: [], successCriteria: [], tasks: activePlanTasks,
  }));
  const evidence = async (sessionId, cwd) => {
    if (cwd) assert.equal(project.verify(cwd), "");
    const id = testUuid();
    await captureTeamRuntimeToolResult(runtime.prompts.getActivePromptRun(sessionId), id, "bash", { command: "git diff --check" }, {
      structuredContent: { exit_code: 0 },
    }, false);
    const record = Object.values(f.latest().evidence).find((item) => item.toolCallId === id);
    assert.equal(record?.source, "runtime");
    assert.equal(record?.exitCode, 0);
    return record.id;
  };
  const message = (suffix) => runtime.rooms.findRoomMessageByCorrelationId(f.room.id, `team:${f.run.id}:${suffix}`);
  return {
    ...f, runtime, lead, project, command, prompt, evidence, message,
    context: (sessionId) => buildDynamicTeamContext(sessionId)?.message.content,
    events: () => f.store.listTeamRunEvents(f.room.id, f.run.id),
    settle: (slug, input) => prompt(command("task", slug), (sessionId) => runtime.tools.settleTeamTask(sessionId, "settle", input)),
    replan: (input) => prompt(command("replan"), (sessionId) => runtime.tools.submitTeamReplan(sessionId, "replan", input)),
    finish: (slug, kind = "report") => prompt(command("task", slug), async (sessionId) => {
      const member = runtime.rooms.getRoom(f.room.id).members.find((candidate) => candidate.binding.sessionId === sessionId);
      const changed = `${slug}.txt`;
      const name = kind === "commit" ? project.commit(member.binding.cwd, { [changed]: `Result of ${slug}\n` }) : changed;
      const evidenceId = kind === "commit" ? await evidence(sessionId, member.binding.cwd)
        : (await runtime.tools.addTeamEvidence(sessionId, "evidence", { summary: "Reviewed report text" })).evidence.id;
      const { artifact } = await runtime.tools.publishTeamArtifact(sessionId, "artifact", { kind, name, summary: `Deliver ${slug}` });
      const state = await runtime.tools.submitTeamTask(sessionId, "submit", {
        summary: `Finished ${slug}`, evidenceIds: [evidenceId], artifactIds: [artifact.id],
        handoff: { deliverables: [`Result of ${slug}`], decisions: [], openIssues: [], notesForDownstream: `Use the result of ${slug}.`, changedPaths: [changed] },
      });
      return { state, artifact, evidenceId };
    }),
    approve: (slug) => prompt(command("review", slug), (sessionId) => runtime.tools.submitTeamReview(sessionId, "review", {
      verdict: "approved", summary: "The integration commit is verified", findings: [], evidenceIds: [],
    })),
  };
}

test("I-1: two real worktree commits produce one integration task for Lead with both input references", async (t) => {
  const f = await fixture(t, "two-commits", { workers: ["api", "view"] });
  const { artifact: api } = await f.finish("api", "commit");
  assert.equal(f.command("task", "__integration"), undefined);
  const { artifact: view, state } = await f.finish("view", "commit");
  assert.notEqual(api.commit.hash, view.commit.hash);
  assert.notEqual(api.commit.branch, view.commit.branch);
  assert.equal(state.phase, "integrating");
  assert.equal(state.plan.revision, 2);
  const integrationId = `${f.run.id}:__integration`;
  assert.deepEqual(state.tasks[integrationId].dependsOn, [`${f.run.id}:api`, `${f.run.id}:view`]);
  assert.equal(f.command("task", "__integration").input.targetSessionId, f.lead);
  assert.equal(f.command("synthesis"), undefined);
  assert.match(f.message("integration:planned").content, /集成任务/);
  await f.prompt(f.command("task", "__integration"), (sessionId) => {
    const context = f.context(sessionId);
    for (const change of [api, view]) {
      assert.ok(context.includes(change.commit.branch));
      assert.ok(context.includes(change.commit.hash));
    }
    assert.match(context, /"changedPaths":\["api\.txt"\]/);
    assert.match(context, /"changedPaths":\["view\.txt"\]/);
    assert.ok(context.includes(`Integration target workspace: ${f.project.cwd}`));
    assert.match(context, /publish_artifact\(kind="commit"\)/);
  });
  await f.service.reconcile(f.room.id, f.run.id, "manual");
  assert.equal(f.events().filter(({ event }) => event.type === "plan.revised").length, 1);
  assert.equal(f.runtime.rooms.listRoomMessages(f.room.id).filter(({ correlationId }) => correlationId?.endsWith(":integration:planned")).length, 1);
});

test("I-2: report artifacts go straight to synthesis", async (t) => {
  const f = await fixture(t, "report-only", { useWorktrees: false });
  const { state } = await f.finish("api");
  assert.equal(state.phase, "synthesizing");
  assert.equal(state.plan.revision, 1);
  assert.equal(f.command("task", "__integration"), undefined);
  assert.ok(f.command("synthesis"));
});

test("I-3: an integration capability in the original plan prevents a duplicate task", async (t) => {
  const f = await fixture(t, "explicit-integration", {
    tasks: [planned("api", { requiredCapabilities: ["api"] }), planned("manual", { requiredCapabilities: ["integration"], dependsOn: ["api"] })],
  });
  await f.finish("api", "commit");
  assert.ok(f.command("task", "manual"));
  const { state } = await f.finish("manual");
  assert.equal(state.phase, "synthesizing");
  assert.equal(state.plan.revision, 1);
  assert.equal(f.command("task", "__integration"), undefined);
});

test("I-4: a worktree commit from an artifact-only team is delivered without integration", async (t) => {
  const f = await fixture(t, "artifact-only", { artifactOnly: true });
  const { state, artifact } = await f.finish("api", "commit");
  assert.ok(artifact.commit.branch);
  assert.equal(state.phase, "synthesizing");
  assert.equal(state.plan.revision, 1);
  assert.equal(f.command("task", "__integration"), undefined);
});

test("I-5: integration can submit only with the current runtime check and a published commit", async (t) => {
  const f = await fixture(t, "integration-evidence");
  await f.finish("api", "commit");
  await f.prompt(f.command("task", "__integration"), async (sessionId, context) => {
    const hash = f.project.commit(f.project.cwd, { "api.txt": "Result of api\n" });
    const { artifact } = await f.runtime.tools.publishTeamArtifact(sessionId, "commit", { kind: "commit", name: hash, summary: "Integrated API" });
    const { evidence: model } = await f.runtime.tools.addTeamEvidence(sessionId, "note", { summary: "The model claims the checks passed" });
    await assert.rejects(f.runtime.tools.submitTeamTask(sessionId, "unverified", {
      summary: "Integration", evidenceIds: [model.id], artifactIds: [artifact.id],
    }), { code: "TEAM_EVIDENCE_REQUIRED" });
    assert.equal(f.latest().tasks[context.taskId].status, "running");
    const evidenceId = await f.evidence(sessionId, f.project.cwd);
    await assert.rejects(f.runtime.tools.submitTeamTask(sessionId, "missing-commit", {
      summary: "Integration", evidenceIds: [evidenceId], artifactIds: [],
    }), { code: "TEAM_EVIDENCE_REQUIRED" });
    await f.runtime.tools.submitTeamTask(sessionId, "verified", {
      summary: "Integration", evidenceIds: [evidenceId], artifactIds: [artifact.id],
    });
  });
  assert.equal(f.latest().tasks[`${f.run.id}:__integration`].status, "reviewing");
  await f.approve("__integration");
  assert.equal(f.latest().tasks[`${f.run.id}:__integration`].status, "completed");
  assert.equal(f.latest().phase, "synthesizing");
});

test("I-6: exhausting integration attempts asks the coordinator to replan with integration_failed", async (t) => {
  const f = await fixture(t, "integration-failure");
  await f.finish("api", "commit");
  const id = `${f.run.id}:__integration`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal(f.command("task", "__integration").input.teamExecution.attempt, attempt);
    await f.settle("__integration", { status: "failed", reason: "Conflict could not be resolved", retryable: true });
  }
  const state = f.latest();
  assert.notEqual(state.phase, "failed");
  assert.deepEqual(state.replan.active.trigger, { kind: "integration_failed", taskId: id });
  assert.equal(state.tasks[id].status, "failed");
  assert.equal(f.command("synthesis"), undefined);
});

test("I-7: system insertion leaves the replan count alone and never schedules the integrator to review their own commit", async (t) => {
  const f = await fixture(t, "integration-review", { leadReviews: true });
  const source = `${f.run.id}:api`;
  const interrupted = await f.settle("api", { status: "blocked", reason: "Fixture needs a new path" });
  assert.equal(interrupted.replan.count, 1);
  await f.replan({ decision: "revise", content: "Use the alternate fixture", ops: [
    { op: "retry_task", taskId: source, note: "Use the checked-in alternate path" },
  ] });
  const { state } = await f.finish("api", "commit");
  const task = state.tasks[`${f.run.id}:__integration`];
  assert.equal(state.replan.count, 1);
  assert.equal(state.replan.log.length, 1);
  assert.equal(state.plan.revision, 3);
  const reviewer = f.room.members.find((member) => member.profile.role === "reviewer");
  assert.deepEqual(task.reviewPolicy.reviewerMemberIds, [reviewer.memberId]);
  assert.equal(task.preferredMemberId, f.room.coordination.coordinatorMemberId);
  await f.finish("__integration", "commit");
  const review = f.command("review", "__integration");
  assert.equal(review.input.targetSessionId, reviewer.binding.sessionId);
  await f.approve("__integration");
  assert.equal(f.latest().phase, "synthesizing");
});

test("I-8/B1: a cancelled task forces triage without losing completed work or requesting synthesis", async (t) => {
  const f = await fixture(t, "cancelled-replan", { useWorktrees: false, tasks: [planned("keep"), planned("cancelled", { dependsOn: ["keep"] })] });
  const cancelledId = `${f.run.id}:cancelled`;
  await f.store.appendTeamRunEvents(f.room.id, f.run.id, f.latest().revision, [
    { type: "task.cancelled", taskId: cancelledId, reason: "This branch of the plan can no longer proceed" },
  ]);
  const { state } = await f.finish("keep");
  assert.equal(state.tasks[cancelledId].status, "cancelled");
  assert.deepEqual(state.replan.active.trigger, { kind: "task_failed", taskId: cancelledId });
  assert.ok(f.command("replan"));
  assert.equal(f.command("synthesis"), undefined);
  assert.equal(f.events().some(({ event }) => event.type === "run.synthesis_requested"), false);
  const revised = await f.replan({ decision: "revise", content: "The cancelled work is optional", ops: [
    { op: "skip_task", taskId: cancelledId, reason: "Kept work fully addresses the request" },
  ] });
  assert.equal(revised.tasks[cancelledId].status, "skipped");
  assert.deepEqual(revised.tasks[`${f.run.id}:keep`], state.tasks[`${f.run.id}:keep`]);
  assert.ok(f.command("synthesis"));
});
