import assert from "node:assert/strict";
import test from "node:test";
import { loadTeamTestRuntime, startTeamTestRun, withTeamTestPrompt } from "./team-test-helpers.mjs";

async function fixture(t, label, planApproval) {
  const runtime = await loadTeamTestRuntime(t, label);
  const lead = `${label}-lead`;
  const f = await startTeamTestRun(runtime, {
    name: label, creator: { sessionId: lead, name: "Lead", role: "coordinator" },
    members: [{ sessionId: `${label}-worker`, name: "Worker", role: "worker" }],
    coordination: planApproval ? { planApproval } : {},
  });
  const decisions = await runtime.jiti.import("../app/api/rooms/[id]/runs/[runId]/decision/route.ts");
  const resume = await runtime.jiti.import("../app/api/rooms/[id]/runs/[runId]/resume/route.ts");
  const { buildDynamicTeamContext } = await runtime.jiti.import("./team/context-builder.ts");
  const command = (purpose) => f.router.commands.findLast(({ input }) => input.teamExecution.purpose === purpose);
  const work = (count, risk) => Array.from({ length: count }, (_, index) => ({
    id: `task-${index + 1}`, title: `Step ${index + 1}`, description: "Choose a verified implementation",
    acceptanceCriteria: ["Verified"], requiredCapabilities: [], dependsOn: index ? ["task-1"] : [],
    preferredMemberId: f.room.members[1].memberId, reviewRequired: false, ...(index === 0 && risk ? { risk } : {}),
  }));
  const call = (route, body) => route.POST(new Request("http://local/decision", { method: "POST", body: JSON.stringify({ sessionId: lead, ...body }) }), {
    params: Promise.resolve({ id: f.room.id, runId: f.run.id }),
  });
  const events = () => f.store.listTeamRunEvents(f.room.id, f.run.id);
  const message = (suffix) => runtime.rooms.findRoomMessageByCorrelationId(f.room.id, `team:${f.run.id}:${suffix}`);
  const prompt = (perform) => withTeamTestPrompt(runtime, f.service, command("planning"), perform);
  const submit = (sessionId, { tasks = work(7), requestApproval } = {}) => runtime.tools.submitTeamPlan(sessionId, "plan", {
    objective: f.run.objective, assumptions: [], successCriteria: [], tasks, requestApproval,
  });
  return {
    ...f, runtime, command, submit, work, events, message, prompt,
    context: (sessionId) => buildDynamicTeamContext(sessionId)?.message.content,
    decide: (input) => call(decisions, { kind: "plan_approval", ...input }),
    resume: () => call(resume, {}),
  };
}

test("P-2/P-3: auto plan confirmation gates all work until the validated revision is approved", async (t) => {
  const f = await fixture(t, "auto-approval", "auto");
  let waiting;
  await f.prompt(async (sessionId) => {
    assert.match(f.context(sessionId), /计划可能需要用户确认/);
    assert.match(f.context(sessionId), /data deletion[\s\S]*risk: high/);
    waiting = await f.submit(sessionId);
  });
  assert.equal(waiting.phase, "waiting_user");
  assert.equal(waiting.waitingKind, "plan_approval");
  assert.equal(waiting.plan.revision, 1);
  assert.equal(f.command("task"), undefined);
  assert.ok(Object.values(waiting.tasks).every((task) => task.status === "pending"));
  assert.equal(f.message("plan:1"), undefined);
  const card = f.message("plan-approval:1");
  assert.equal(card.kind, "plan_approval");
  assert.match(card.content, /7\. \*\*Step 7/);
  assert.match(card.content, /依赖 #1/);
  assert.match(card.content, /建议负责人 Worker/);

  const responses = await Promise.all([
    f.decide({ revision: 1, decision: "approve" }),
    f.decide({ revision: 1, decision: "approve" }),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const run = (await responses.find(({ ok }) => ok).json()).run;
  assert.equal(run.phase, "running");
  assert.equal(run.waitingKind, undefined);
  assert.equal(run.approvedPlanRevision, 1);
  assert.ok(f.command("task"));
  assert.match(f.message("plan:1").content, /团队计划已开始/);
  assert.equal(f.events().filter(({ event }) => event.type === "plan.approved").length, 1);
  assert.equal(f.events().some(({ event }) => event.type === "run.started"), false);
});

test("P-4/P-5: feedback replaces only the unstarted draft and stale approvals or generic resume fail closed", async (t) => {
  const f = await fixture(t, "revise-approval", "auto");
  await f.prompt((sessionId) => f.submit(sessionId, { tasks: f.work(7, "high") }));
  const originalCard = f.message("plan-approval:1");
  assert.match(originalCard.content, /⚠.*Step 1/);
  const feedback = "先实现数据导出，再验证权限边界。";
  const revised = await f.decide({ revision: 1, decision: "revise", feedback });
  assert.equal(revised.status, 200);
  const { run } = await revised.json();
  assert.equal(run.phase, "planning");
  assert.equal(run.plan, undefined);
  assert.deepEqual(run.tasks, {});
  assert.equal(run.previousPlan.revision, 1);
  assert.equal(run.previousPlan.tasks[0].risk, "high");
  const message = f.runtime.rooms.findRoomMessage(f.room.id, run.guidance.at(-1).messageId);
  assert.equal(message.replyTo, originalCard.id);
  assert.equal(message.author.kind, "user");
  assert.equal(message.content, feedback);
  assert.equal(f.command("planning").input.teamExecution.attempt, 1);
  assert.equal(f.router.commands.filter(({ input }) => input.teamExecution.purpose === "planning").length, 2);

  await f.prompt(async (sessionId) => {
    const context = f.context(sessionId);
    assert.match(context, /Previous plan \(revision 1\)[\s\S]*Step 7/);
    assert.match(context, /先实现数据导出，再验证权限边界/);
    await f.submit(sessionId);
  });
  const revisionTwo = f.latest();
  assert.equal(revisionTwo.plan.revision, 2);
  assert.equal(revisionTwo.waitingKind, "plan_approval");
  assert.equal(f.message("plan-approval:2").kind, "plan_approval");
  assert.equal(f.message("plan:2"), undefined);
  assert.equal(f.command("task"), undefined);
  const stale = await f.decide({ revision: 1, decision: "approve" });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, "TEAM_REVISION_CONFLICT");
  const skipped = await f.resume();
  assert.equal(skipped.status, 409);
  assert.equal((await skipped.json()).error.code, "TEAM_INVALID_TRANSITION");
  assert.deepEqual(f.latest(), revisionTwo);
  const approval = await f.decide({ revision: 2, decision: "approve" });
  assert.equal(approval.status, 200);
  assert.equal(f.latest().previousPlan, undefined);
  assert.equal(f.latest().approvedPlanRevision, 2);
  assert.match(f.message("plan:2").content, /团队计划已开始/);
});

test("P-6: an ordinary room defaults to never and preserves immediate v1 start", async (t) => {
  const f = await fixture(t, "v1-plan");
  assert.equal(f.room.coordination.planApproval, "never");
  await f.prompt(async (sessionId) => {
    assert.match(f.context(sessionId), /计划提交后由系统自动开始执行，不存在用户审批步骤/);
    await f.submit(sessionId, { tasks: f.work(7, "high"), requestApproval: true });
  });
  assert.equal(f.latest().phase, "running");
  assert.equal(f.latest().waitingKind, undefined);
  assert.equal(f.message("plan-approval:1"), undefined);
  assert.ok(f.message("plan:1"));
  assert.ok(f.command("task"));
  assert.equal(f.events().filter(({ event }) => event.type === "run.started").length, 1);
  assert.equal(f.events().some(({ event }) => event.type === "plan.approval_requested"), false);
});
