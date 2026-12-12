import { createHash } from "node:crypto";
import type { SubagentRecord, SubagentSettings, Assignment } from "../subagent-types.ts";

/** Count only work delegated for this request, even if two members independently
 * recruit help. The issuing member's saved limits may be stricter. */
export function measureAssignments(records: Iterable<SubagentRecord>, key: string) {
  let active = 0, attempts = 0, tokens = 0;
  for (const r of records) {
    if (r.assignment?.key !== key) continue;
    if (r.status === "running") active++;
    attempts += r.attempt ?? 1;
    tokens += Math.max(0, r.totalTokens);
  }
  return { active, attempts, tokens };
}
export function checkCapacity(records: Iterable<SubagentRecord>, key: string, settings: SubagentSettings) {
  const { active, attempts, tokens } = measureAssignments(records, key);
  if (active >= settings.maxConcurrency) throw new Error("Collaboration concurrency limit reached. Wait for a result.");
  if (attempts >= 12) throw new Error("Collaboration handoff limit reached. Summarize progress and ask the user before starting more work.");
  if (settings.maxTokens > 0 && tokens >= settings.maxTokens) throw new Error("Subagent token budget exhausted");
}
export function assignmentFor(scope: Omit<Assignment, "digest">, recipient: string, prompt: string): Assignment {
  const digest = createHash("sha256").update([scope.key, recipient, prompt.trim()].join("\0")).digest("hex");
  return { ...scope, digest };
}

export function recordAssignmentUsage(record: SubagentRecord, usage?: {
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number };
}) {
  if (!record.assignment) return;
  const total = record.assignmentUsage ??= {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0, costUsd: 0, unknownCost: false,
  };
  total.turns++;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
    const n = usage?.[key];
    if (typeof n === "number" && Number.isFinite(n) && n > 0) total[key] += n;
  }
  const price = usage?.cost?.total;
  if (typeof price === "number" && Number.isFinite(price) && price > 0) total.costUsd += price;
  else total.unknownCost = true;
}
