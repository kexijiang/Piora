import { existsSync } from "node:fs";
import { getActivePromptRun } from "../prompt-run-registry.ts";
import { getRoom } from "../rooms/storage.ts";
import { readSubagentSettings, subagentSettingsPath } from "../subagent-settings.ts";
import { getActiveTeamPromptContext } from "../team-prompt-context.ts";
import { directoryFile, readDirectory } from "./store.ts";

export function assignmentScope(sessionId: string) {
  const prompt = getActivePromptRun(sessionId);
  if (!prompt) return;
  const team = getActiveTeamPromptContext(sessionId);
  if (team) return { key: "team:" + team.roomId + ":" + team.teamRunId, roomId: team.roomId };
  if (prompt.roomContext) {
    const { roomId, messageId } = prompt.roomContext;
    return { key: "room:" + roomId + ":" + messageId, roomId, messageId };
  }
  return { key: "direct:" + sessionId + ":" + prompt.runId };
}

export function activeRoom(sessionId: string) {
  const roomId = getActivePromptRun(sessionId)?.roomContext?.roomId ?? getActiveTeamPromptContext(sessionId)?.roomId;
  return roomId ? getRoom(roomId) : undefined;
}
export function delegationDisabled() {
  try { return existsSync(subagentSettingsPath()) && !readSubagentSettings().enabled; }
  catch { return true; }
}

/** Auto-teaming belongs to a named assistant, never to an unrelated conversation.
 * The user's explicit off switch and the project's ceiling take precedence. */
export function settingsForSession(sessionId: string) {
  const settings = readSubagentSettings();
  if (!sessionId || !existsSync(directoryFile()) || (!settings.enabled && existsSync(subagentSettingsPath()))) return settings;
  try {
    const data = readDirectory();
    const id = data.directs.find(d => d.sessionId === sessionId)?.identityId ??
      activeRoom(sessionId)?.members.find(m => m.binding.sessionId === sessionId)?.identity?.id;
    const person = id && data.identities.find(p => p.id === id);
    if (!person) return settings;
    return {
      ...settings, enabled: person.autonomous !== false && !person.archived,
      ...(!existsSync(subagentSettingsPath()) && { maxTokens: 300_000, timeoutSeconds: 1_200 }),
    };
  } catch {
    // Keep normal chats usable if a local directory must be repaired.
    return settings;
  }
}
