import type { CollaborationRoomV3, TeamArtifactReference, TeamRunState, TeamTask } from "../team-types";
import { truncateUtf8 } from "./utf8";

const TRUNCATION_NOTICE = "(truncated, use piora_room get_assignment for full data)";
const UPSTREAM_BYTES = 16 * 1024;
const DEPENDENCY_BYTES = 6 * 1024;
const HISTORY_BYTES = 6 * 1024;

function memberName(room: CollaborationRoomV3, memberId?: string): string {
  return room.members.find((member) => member.memberId === memberId)?.profile.name ?? memberId ?? "unassigned";
}

function artifactLine(artifact: TeamArtifactReference): string {
  const location = artifact.commit
    ? `${artifact.commit.hash} on branch ${artifact.commit.branch}`
    : `${artifact.name}${artifact.storedPath ? ` (stored: ${artifact.storedPath})` : ""}`;
  return `- [${artifact.kind}] ${location} — ${artifact.summary}`;
}

function dependencyText(room: CollaborationRoomV3, run: TeamRunState, task: TeamTask) {
  const { submission } = task;
  const handoff = submission?.handoff;
  const paths = handoff?.changedPaths ?? [];
  let notes = handoff?.notesForDownstream ?? "";
  let pathCount = Math.min(paths.length, 12);
  const lines = [
    `## ${task.title} (by ${memberName(room, task.assignedMemberId)}, task ${task.id})`,
    `Summary: ${submission?.summary ?? task.status}`,
  ];
  if (handoff) lines.push(
    "Deliverables:", ...handoff.deliverables.map((item) => `- ${item}`),
    "Decisions:", ...handoff.decisions.map((item) => `- ${item}`),
    "Open issues:", ...handoff.openIssues.map((item) => `- ${item}`),
  );
  const artifacts = (submission?.artifactIds ?? []).flatMap((id) => run.artifacts[id] ? [artifactLine(run.artifacts[id])] : []);
  const render = () => [
    ...lines,
    ...(notes ? [`Notes for you: ${notes}`] : []),
    ...(artifacts.length ? ["Artifacts:", ...artifacts] : []),
    ...(paths.length ? [`Changed paths: ${paths.slice(0, pathCount).join(", ")}${pathCount < paths.length ? ` (+${paths.length - pathCount} more)` : ""}`] : []),
  ].join("\n");

  let text = render();
  const excess = Buffer.byteLength(text) - DEPENDENCY_BYTES;
  if (excess > 0 && notes) {
    notes = truncateUtf8(notes, Math.max(0, Buffer.byteLength(notes) - excess), "");
    text = render();
  }
  while (Buffer.byteLength(text) > DEPENDENCY_BYTES && pathCount > 0) {
    pathCount -= 1;
    text = render();
  }
  return {
    text: truncateUtf8(text, DEPENDENCY_BYTES, ""),
    truncated: excess > 0 || pathCount < paths.length,
  };
}

export function buildHandoffLines(room: CollaborationRoomV3, run: TeamRunState, dependencies: readonly TeamTask[]): string[] {
  const entries = dependencies.map((task) => dependencyText(room, run, task));
  const text = ["Upstream handoffs:", ...entries.map((entry) => entry.text)].join("\n");
  const tail = "\n" + TRUNCATION_NOTICE;
  if (Buffer.byteLength(text) > UPSTREAM_BYTES) return [truncateUtf8(text, UPSTREAM_BYTES, tail)];
  if (entries.some((entry) => entry.truncated)) return [truncateUtf8(text, UPSTREAM_BYTES - Buffer.byteLength(tail), "") + tail];
  return [text];
}

export function buildPreviousAttemptLines(room: CollaborationRoomV3, task: TeamTask): string[] {
  const attempts = (task.history ?? []).slice().reverse().map((record) => ({
    section: "Previous attempts of this task:",
    at: record.at,
    text: `- #${record.attempt} by ${memberName(room, record.memberId)}: ${record.outcome} — ${record.reason}${record.lastProgress ? `. Last progress: ${record.lastProgress}` : ""}`,
  }));
  const notes = (task.coordinatorNotes ?? []).slice().reverse().map(({ planRevision, note, at }) => ({
    section: "Coordinator notes:", at, text: `- (plan r${planRevision}) ${note}`,
  }));
  const newestFirst = [...attempts, ...notes].sort((left, right) => right.at - left.at);
  const retained = new Set<typeof newestFirst[number]>();
  const sections = new Set<string>();
  let remaining = HISTORY_BYTES - Buffer.byteLength(TRUNCATION_NOTICE) - 1;
  for (const entry of newestFirst) {
    const size = Buffer.byteLength(entry.text) + 1 + (sections.has(entry.section) ? 0 : Buffer.byteLength(entry.section) + 1);
    if (size > remaining) break;
    remaining -= size;
    retained.add(entry);
    sections.add(entry.section);
  }
  const output: string[] = [];
  for (const group of [attempts, notes]) {
    const entries = group.filter((entry) => retained.has(entry)).reverse();
    if (entries.length) output.push(entries[0]!.section, ...entries.map((entry) => entry.text));
  }
  if (retained.size !== newestFirst.length) output.push(TRUNCATION_NOTICE);
  return output;
}
