import type { BackgroundTaskStatus } from "./types";

export const BACKGROUND_COMPLETION_TYPE = "piora-background-completion";

export interface CompletionSummary {
  status: Exclude<BackgroundTaskStatus, "running">;
  title?: string;
  exitCode?: number;
}

function terminal(value: unknown): value is CompletionSummary["status"] {
  return value === "completed" || value === "failed" || value === "stopped" || value === "exited" || value === "interrupted";
}

export function completionSummaries(details: unknown, content: string): CompletionSummary[] {
  const tasks = (details as { tasks?: unknown })?.tasks;
  if (Array.isArray(tasks)) {
    const summaries = tasks.flatMap(task => terminal(task?.status) ? [{
      title: typeof task.title === "string" ? task.title.slice(0, 120) : undefined,
      status: task.status,
      exitCode: Number.isInteger(task.exitCode) ? task.exitCode : undefined,
    }] : []);
    if (summaries.length) return summaries;
  }
  // Older entries only have a header. Never interpret command output as another task.
  const match = /^Background task [\w-]+: (\w+), exit code (-?\d+|unknown)(?:, signal [\w-]+)?\.(?:\r?\n|$)/.exec(content);
  return match && terminal(match[1]) ? [{ status: match[1], exitCode: match[2] === "unknown" ? undefined : Number(match[2]) }] : [];
}
