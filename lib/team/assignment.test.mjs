import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { chooseTaskMember } = await createJiti(import.meta.url).import("./assignment.ts");

function member(memberId, { role = "worker", capabilities = [], cwd = `/workspace/${memberId}`, joinedAt = 1 } = {}) {
  return {
    memberId, joinedAt, binding: { cwd, status: "ready" },
    profile: { role, capabilities, workspacePolicy: { mode: "shared" } },
  };
}

test("F3-1: extracted v1 assignment preserves capability, workload and workspace ordering", () => {
  const lead = member("lead", { role: "coordinator", cwd: "/workspace/shared" });
  const generalist = member("generalist");
  const specialist = member("specialist", { capabilities: ["docs"], cwd: "/workspace/shared" });
  const laterSpecialist = member("later-specialist", { capabilities: ["docs"], joinedAt: 2 });
  const room = { members: [lead, generalist, laterSpecialist, specialist] };
  const task = { requiredCapabilities: ["docs"], assignmentMode: "auto" };

  assert.equal(chooseTaskMember(room, { activeDispatches: {} }, task), specialist);
  const busyLead = {
    tasks: { review: { status: "running", lease: { dispatchId: "work" } } },
    activeDispatches: { work: { dispatchId: "work", taskId: "review", memberId: lead.memberId, purpose: "task", status: "running" } },
  };
  assert.equal(chooseTaskMember(room, busyLead, task), laterSpecialist);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, requiredCapabilities: ["unavailable"] }), generalist);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, assignmentMode: "fixed", preferredMemberId: specialist.memberId }), undefined);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, assignmentMode: "fixed", preferredMemberId: generalist.memberId }), generalist);
  const settled = { ...busyLead, tasks: { review: { status: "completed" } } };
  assert.equal(chooseTaskMember(room, settled, task), specialist, "a legacy dispatch without its lease cannot reserve the workspace");
});

const original = member("original", { capabilities: ["docs"], joinedAt: 2 });
const alternative = member("alternative", { capabilities: ["docs"] });
const otherSpecialty = member("other", { capabilities: ["testing"] });
const available = { activeDispatches: {} };
const draft = { requiredCapabilities: ["docs"], assignmentMode: "auto" };
const attempt = (number, outcome) => ({ attempt: number, memberId: original.memberId, outcome, reason: outcome, at: number });
const rework = { ...draft, history: [attempt(1, "submitted"), attempt(1, "changes_requested")] };
const repeatedFailure = { ...draft, history: [attempt(1, "dispatch_failed"), attempt(2, "interrupted")] };

test("F3-2: review changes send a task back to its original available member", () => {
  const room = { members: [original, alternative] };
  assert.equal(chooseTaskMember(room, available, draft), alternative);
  assert.equal(chooseTaskMember(room, available, rework), original);
});

test("F3-3: an original member busy with another dispatch does not delay rework", () => {
  const busy = {
    tasks: { other: { status: "reviewing" } },
    activeDispatches: { review: { dispatchId: "review", taskId: "other", memberId: original.memberId, purpose: "review", status: "running" } },
  };
  assert.equal(chooseTaskMember({ members: [original, alternative] }, busy, rework), alternative);
  const superseded = { ...busy, tasks: { other: { status: "changes_requested" } } };
  assert.equal(chooseTaskMember({ members: [original, alternative] }, superseded, rework), original,
    "an obsolete review cannot reserve the worker once the task moves to rework");
});

test("F3-4: two execution failures fail over to an available member before capability ranking", () => {
  const room = { members: [original, otherSpecialty] };
  assert.equal(chooseTaskMember(room, available, { ...draft, history: [attempt(1, "failed"), attempt(2, "blocked")] }), original);
  assert.equal(chooseTaskMember(room, available, { ...draft, history: [attempt(1, "failed"), attempt(2, "failed")] }), otherSpecialty);
  assert.equal(chooseTaskMember(room, available, repeatedFailure), otherSpecialty);
});

test("F3-5: the only available candidate may retry despite repeated failure", () => {
  assert.equal(chooseTaskMember({ members: [original] }, available, repeatedFailure), original);
});

test("F3-6: a fixed assignment never transfers to another member", () => {
  assert.equal(chooseTaskMember({ members: [original, alternative] }, available, {
    ...repeatedFailure, assignmentMode: "fixed", preferredMemberId: original.memberId,
  }), original);
});
