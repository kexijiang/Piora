import { TeamError } from "../team-errors";
import type { TeamRunState, TeamTaskHandoff } from "../team-types";

export const TEAM_HANDOFF_LIMITS = {
  items: 20,
  itemCharacters: 500,
  notesBytes: 8 * 1024,
  paths: 200,
} as const;

function textArray(value: unknown, label: string, maxItems: number, minItems = 0, maxCharacters?: number): string[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    throw new TeamError("TEAM_INVALID_INPUT", label + " must contain " + minItems + "–" + maxItems + " entries.");
  }
  return Array.from(value, (entry: unknown) => {
    if (typeof entry !== "string" || !entry.trim() || (maxCharacters !== undefined && Array.from(entry).length > maxCharacters)) {
      throw new TeamError("TEAM_INVALID_INPUT", label + " contains an empty or oversized entry.");
    }
    return entry;
  });
}

export function validateHandoff(state: TeamRunState, taskId: string, value: unknown): TeamTaskHandoff | undefined {
  const required = Object.values(state.tasks).some((task) => task.dependsOn.includes(taskId));
  if (value === undefined && !required) return undefined;
  const handoff = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  if (required && (handoff?.deliverables === undefined || (Array.isArray(handoff.deliverables) && handoff.deliverables.length === 0)
    || handoff.notesForDownstream === undefined || (typeof handoff.notesForDownstream === "string" && !handoff.notesForDownstream.trim()))) {
    throw new TeamError("TEAM_HANDOFF_REQUIRED", "This task has downstream work. Add handoff.deliverables and non-empty handoff.notesForDownstream, then call submit_task again.");
  }
  if (!handoff || typeof handoff !== "object" || typeof handoff.notesForDownstream !== "string"
    || Buffer.byteLength(handoff.notesForDownstream, "utf8") > TEAM_HANDOFF_LIMITS.notesBytes) {
    throw new TeamError("TEAM_INVALID_INPUT", "handoff.notesForDownstream must be text of at most 8 KiB.");
  }
  const { items, itemCharacters, paths } = TEAM_HANDOFF_LIMITS;
  const changedPaths = textArray(handoff.changedPaths, "handoff.changedPaths", paths);
  for (const path of changedPaths) {
    if (/^(?:[\\/]|[a-z]:)/iu.test(path) || path.includes("\0") || path.split(/[\\/]/).includes("..")) {
      throw new TeamError("TEAM_INVALID_INPUT", "handoff.changedPaths must contain repository-relative paths without '..' segments.");
    }
  }
  return {
    deliverables: textArray(handoff.deliverables, "handoff.deliverables", items, 1, itemCharacters),
    decisions: textArray(handoff.decisions, "handoff.decisions", items, 0, itemCharacters),
    openIssues: textArray(handoff.openIssues, "handoff.openIssues", items, 0, itemCharacters),
    notesForDownstream: handoff.notesForDownstream,
    changedPaths,
  };
}
