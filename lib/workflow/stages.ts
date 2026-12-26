import type { WorkflowTodoStep, WorkflowTodoStepStatus } from "../workflow-types";

interface Stage {
  name?: string;
  hint?: string;
  steps: WorkflowTodoStep[];
  status: WorkflowTodoStepStatus;
}

// Group adjacent steps only. Repeated stages after a review must not reorder the plan.
export function workflowStages(steps: readonly WorkflowTodoStep[]): Stage[] {
  const stages: Stage[] = [];
  for (const step of steps) {
    let current = stages.at(-1);
    if (!current || current.name !== step.stage) {
      current = { name: step.stage, steps: [], status: "completed" };
      stages.push(current);
    }
    current.steps.push(step);
    current.hint ??= step.stageHint;
    if (step.status === "in_progress") current.status = "in_progress";
    else if (current.status === "completed" && step.status === "pending") current.status = "pending";
  }
  return stages;
}
