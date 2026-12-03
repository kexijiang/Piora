import type { TeamTask, TeamTaskStatus } from "@/lib/team-types";

export const TASK_GROUPS = ["pending", "active", "review", "done", "attention"] as const;
type TaskGroup = (typeof TASK_GROUPS)[number];
const TASK_GROUP_BY_STATUS: Record<TeamTaskStatus, TaskGroup> = {
  pending: "pending", ready: "pending",
  dispatching: "active", queued: "active", running: "active",
  submitted: "review", reviewing: "review", changes_requested: "review",
  completed: "done", skipped: "done",
  blocked: "attention", failed: "attention", interrupted: "attention", cancelled: "attention",
};

export function groupTeamTasks(tasks: readonly TeamTask[]): Record<TaskGroup, TeamTask[]> {
  const groups: Record<TaskGroup, TeamTask[]> = { pending: [], active: [], review: [], done: [], attention: [] };
  for (const task of tasks) groups[TASK_GROUP_BY_STATUS[task.status]].push(task);
  return groups;
}
