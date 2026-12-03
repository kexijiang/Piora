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
  const busyLead = { activeDispatches: { work: { memberId: lead.memberId, purpose: "task", status: "running" } } };
  assert.equal(chooseTaskMember(room, busyLead, task), laterSpecialist);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, requiredCapabilities: ["unavailable"] }), generalist);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, assignmentMode: "fixed", preferredMemberId: specialist.memberId }), undefined);
  assert.equal(chooseTaskMember(room, busyLead, { ...task, assignmentMode: "fixed", preferredMemberId: generalist.memberId }), generalist);
});
