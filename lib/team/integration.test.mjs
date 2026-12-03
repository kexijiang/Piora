import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { buildIntegrationContextLines, planIntegration } = await jiti.import("./integration.ts");
const { chooseTaskMember } = await jiti.import("./assignment.ts");

const member = (memberId, role = "worker", mode = "dedicated_worktree", integration = "coordinator_integrates", capabilities = []) => ({
  memberId, profile: { name: memberId, role, workspacePolicy: { mode, integration }, capabilities },
  binding: { status: "ready", cwd: `/workspace/${memberId}`, sessionId: `session-${memberId}`, worktreeBranch: `branch-${memberId}` },
});

function finishedWork() {
  const a = {
    id: "run:a", title: "First change", dependsOn: [], status: "completed", requiredCapabilities: [],
    submission: {
      artifactIds: ["first"], handoff: { changedPaths: ["api.ts"] },
    },
  };
  const b = {
    id: "run:b", title: "Second change", dependsOn: [a.id], status: "completed", requiredCapabilities: [],
    submission: {
      artifactIds: ["second"], handoff: { changedPaths: ["view.ts"] },
    },
  };
  return {
    state: {
      id: "run", coordinatorMemberId: "lead", plan: { revision: 1, taskIds: [b.id, a.id] },
      activeDispatches: {}, tasks: { [b.id]: b, [a.id]: a }, updatedAt: 1000,
      artifacts: {
        first: { id: "first", memberId: "a", kind: "commit", summary: "Add endpoint", commit: { hash: "0123456", branch: "api" } },
        second: { id: "second", memberId: "b", kind: "patch", summary: "Add view", storedPath: "/room/artifacts/view.patch" },
      },
    },
    room: {
      workspace: { path: "/workspace/room" },
      members: [member("lead", "coordinator", "shared"), member("a"), member("b"), member("review", "reviewer", "read_only")],
      coordination: { defaultReviewerMemberIds: ["lead", "review"], requireReviewForCodeChanges: true, maxTaskAttempts: 3 },
    },
  };
}

test("I-1/I-7: pure integration planning orders source commits and patches and filters the preferred assignee from reviewers", () => {
  const { state, room } = finishedWork();
  const snapshot = structuredClone(state);
  const plan = planIntegration(state, room);
  const task = plan.addedTasks[0];
  assert.equal(plan.revision, 2);
  assert.equal(task.id, "run:__integration");
  assert.equal(task.kind, "integration");
  assert.equal(task.preferredMemberId, "lead");
  assert.deepEqual(task.dependsOn, ["run:a", "run:b"]);
  assert.deepEqual(task.reviewPolicy, { required: true, reviewerMemberIds: ["review"], minimumApprovals: 1 });
  assert.deepEqual(state, snapshot);
  assert.match(task.description, /0123456[\s\S]*branch-b/);
  const context = buildIntegrationContextLines(state, room, task, room.members[0]).join("\n");
  assert.match(context, /"branch":"api","hash":"0123456"/);
  assert.match(context, /"storedPath":"\/room\/artifacts\/view.patch"/);
  assert.match(context, /"changedPaths":\["api\.ts"\]/);
  assert.match(context, /"changedPaths":\["view\.ts"\]/);
  assert.match(context, /Integration target workspace: \/workspace\/lead/);
});

test("I-2/I-3/I-4: no automatic integration for reports, an existing integration, unfinished work or artifact-only producers", () => {
  const { state, room } = finishedWork();
  const reportOnly = structuredClone(state);
  reportOnly.artifacts.first.kind = "report";
  reportOnly.artifacts.second.kind = "report";
  assert.equal(planIntegration(reportOnly, room), undefined);
  const explicit = structuredClone(state);
  explicit.tasks["run:b"].requiredCapabilities = ["integration"];
  assert.equal(planIntegration(explicit, room), undefined);
  const incomplete = structuredClone(state);
  incomplete.tasks["run:b"].status = "running";
  assert.equal(planIntegration(incomplete, room), undefined);
  const artifactOnlyRoom = structuredClone(room);
  for (const contributor of artifactOnlyRoom.members) contributor.profile.workspacePolicy.integration = "artifact_only";
  assert.equal(planIntegration(state, artifactOnlyRoom), undefined);
});

test("integration prefers the first ready writable specialist and falls back to writable members when the coordinator is read-only", () => {
  const { state, room } = finishedWork();
  const missing = member("missing", "worker", "shared", "coordinator_integrates", ["integration"]);
  missing.binding.status = "missing";
  const readOnly = member("readonly", "reviewer", "read_only", "artifact_only", ["integration"]);
  const specialist = member("specialist", "worker", "shared", "coordinator_integrates", ["integration"]);
  room.members.push(missing, readOnly, specialist);
  assert.equal(planIntegration(state, room).addedTasks[0].preferredMemberId, "specialist");
  room.members.pop();
  room.members[0].profile.workspacePolicy.mode = "read_only";
  const task = planIntegration(state, room).addedTasks[0];
  assert.equal(task.preferredMemberId, undefined);
  assert.ok(["a", "b"].includes(chooseTaskMember(room, state, task).memberId));
});
