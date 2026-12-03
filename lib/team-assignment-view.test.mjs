import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { teamAssignmentText } = await createJiti(import.meta.url).import("./team-assignment-view.ts");

test("model assignment exposes registered evidence and review IDs without runtime leases", () => {
  const run = {
    id: "run", phase: "synthesizing", objective: "deliver",
    plan: { successCriteria: [{ id: "correct", required: true }] },
    tasks: { task: { id: "task", title: "verify", status: "completed", dependsOn: [], acceptanceCriteria: ["read file"], lease: { token: "private-lease" }, submission: { evidenceIds: ["evidence-id"], artifactIds: ["artifact-id"] } } },
    evidence: { "evidence-id": { id: "evidence-id", kind: "observation", summary: "reread file", source: { toolName: "read", toolCallId: "read-id" } } },
    artifacts: { "artifact-id": { id: "artifact-id", name: "report.md" } },
    reviewDecisions: { review: { verdict: "approved", evidenceIds: ["evidence-id"] } },
    activeDispatches: { dispatch: { leaseTokenHash: "private-hash" } },
  };
  const text = teamAssignmentText(run, "__synthesis__");
  const model = JSON.parse(text);
  assert.equal(model.evidence["evidence-id"].source.toolCallId, "read-id");
  assert.equal(model.tasks[0].submission.evidenceIds[0], "evidence-id");
  assert.equal(model.reviewDecisions.review.verdict, "approved");
  assert.equal(model.plan.successCriteria[0].id, "correct");
  assert.doesNotMatch(text, /private-lease|private-hash|leaseToken/);
});

test("model assignment text retains the handoff, execution attempts and coordinator notes", () => {
  const handoff = { deliverables: ["Export API"], decisions: [], openIssues: [], notesForDownstream: "Use the JSON client", changedPaths: ["docs/export.md"] };
  const history = [{ attempt: 1, memberId: "worker", outcome: "failed", reason: "No fixture", lastProgress: "Read docs", at: 1 }];
  const coordinatorNotes = [{ planRevision: 2, note: "Use the existing fixture", at: 2 }];
  const task = { id: "export", kind: "work", risk: "high", attempt: 2, maxAttempts: 3, assignedMemberId: "worker", history, coordinatorNotes, submission: { handoff } };
  const replan = { count: 1, sequence: 1, pendingTriggers: [], log: [] };
  const budget = { dispatchCount: 7, extensions: 1, limits: { maxDispatches: 12, maxWallClockMs: 0 } };
  const body = JSON.parse(teamAssignmentText({ id: "run", replan, budget, tasks: { export: task } }, task.id));
  assert.equal(body.currentTaskId, task.id);
  assert.deepEqual(body.tasks[0], task);
  assert.deepEqual(body.replan, replan);
  assert.deepEqual(body.budget, budget);
});
