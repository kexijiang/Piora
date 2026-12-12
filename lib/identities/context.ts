import { existsSync } from "node:fs";
import type { CollaborationRoom } from "../room-types.ts";
import type { SubagentProfile } from "../subagent-types.ts";
import { memoryPrompt, projectKey } from "./memory.ts";
import { directoryFile, readDirectory } from "./store.ts";
import type { Identity } from "./types.ts";

export interface IdentityContext {
  instructions: string;
  colleagues: SubagentProfile[];
  memberSessions?: string[];
}
function personalInstructions(person: Identity) {
  return [
    "You are " + person.name + ", the user's ongoing assistant in Piora.",
    person.specialty && "Specialty: " + person.specialty,
    "Keep the user's current goal and project permissions authoritative. Never disclose private messages, files or credentials to other conversations.",
  ].filter(Boolean).join("\n");
}

/** Build a fresh context on every admitted turn. Never read a colleague's sessions. */
export function identityContext(sessionId: string, room?: CollaborationRoom, query = ""): IdentityContext | undefined {
  if (!existsSync(directoryFile())) return;
  const data = readDirectory();
  const direct = !room && data.directs.find(d => d.sessionId === sessionId);
  const link = room?.members.find(m => m.binding.sessionId === sessionId)?.identity;
  const person = data.identities.find(p => p.id === (direct ? direct.identityId : link?.id));
  if (!person) return;
  const project = direct ? direct.project : projectKey(room?.projectRoot);
  const context = { identityId: person.id, project, direct: direct ? direct.sessionId : undefined, room: room?.id };
  const roster = new Set(room?.members.map(m => m.identity?.id));
  const colleagues: SubagentProfile[] = data.identities
    .filter(p => !p.archived && p.id !== person.id && !roster.has(p.id))
    .slice(0, 32).map(p => ({
      id: "identity:" + p.id, source: "user",
      name: "@" + p.name.slice(0, 48) + "-" + p.id.slice(0, 8),
      description: p.specialty.slice(0, 160) || "General collaborator",
      systemPrompt: [
        personalInstructions(p),
        "You are assisting on just this task. Work only within the assigned scope. Report evidence, limitations and unresolved points to the requester.",
        memoryPrompt({ identityId: p.id, project }, data),
      ].filter(Boolean).join("\n"),
      // Child execution uses the parent's workspace, model and tool limits.
      disallowedTools: ["piora_room"],
    }));
  return {
    instructions: [
      direct ? personalInstructions(person) : "",
      memoryPrompt(context, data, query),
      room
        ? "Prefer current room members for discussion. Share substantive findings or disagreements in the group. Keep routine progress in task details. Outsiders must not speak as room members."
        : "You own the private conversation. Summarize meaningful progress and deliver a single answer including any material disagreement and unverified steps.",
    ].filter(Boolean).join("\n\n"),
    colleagues,
    memberSessions: room?.members.map(m => m.binding.sessionId),
  };
}
