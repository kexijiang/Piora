import type { TeamAgentProfile } from "./team-types";
import type { RpcSessionStartOptions } from "./rpc/types";
import { isSubagentTool } from "./subagent-types";

// Only trusted read tools and the room coordination protocol are available.
// An extension tool has no verified workspace effect just from its name.
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls", "piora_room"]);

export function isReadOnlyTeamTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name);
}

export function resolveTeamAgentToolNames(
  activeToolNames: readonly string[],
  profile: TeamAgentProfile,
): string[] {
  const selected = profile.toolPolicy.mode === "allowlist" ? profile.toolPolicy.toolNames : activeToolNames;
  const tools = [...new Set([...selected, "piora_room"])];
  if (profile.workspacePolicy.mode === "read_only") {
    return tools.filter(isReadOnlyTeamTool);
  }
  return tools;
}

export function managedTeamStartOptions(
  profile: TeamAgentProfile,
  base: Omit<RpcSessionStartOptions, "runtimeProfile"> = {},
): Omit<RpcSessionStartOptions, "runtimeProfile"> {
  const { allowedSkillNames: _callerSkills, ...options } = base;
  void _callerSkills;
  return {
    ...options,
    initializeEmptyManagedModel: true,
    readOnlyTeam: profile.workspacePolicy.mode === "read_only",
    ...(profile.toolPolicy.mode === "allowlist" ? { toolNames: resolveTeamAgentToolNames([], profile) } : {}),
    ...(profile.skillPolicy.mode === "allowlist" ? { allowedSkillNames: [...profile.skillPolicy.skillNames] } : {}),
    ...(profile.modelPolicy.mode === "pinned" ? {
      allowModelFallback: false,
      initialModel: { provider: profile.modelPolicy.provider, modelId: profile.modelPolicy.modelId },
      thinkingLevel: profile.modelPolicy.thinkingLevel,
    } : {}),
  };
}

export async function configureTeamAgentTools(
  session: { inner: { getActiveToolNames(): string[]; getAllTools?(): Array<{ name: string }> }; send(command: { type: string; toolNames: string[]; limitToProject: true }): Promise<unknown> },
  profile: TeamAgentProfile,
  identityMember = false,
): Promise<void> {
  // At provisioning time no room turn is active yet. Reserve space in an
  // inherited ceiling for the tools that can activate only during that turn.
  const tools = session.inner.getActiveToolNames();
  const available = identityMember && profile.toolPolicy.mode !== "allowlist"
    ? session.inner.getAllTools?.().map(t => t.name).filter(isSubagentTool) ?? [] : [];
  const toolNames = resolveTeamAgentToolNames([...tools, ...available], profile);
  await session.send({ type: "set_team_tools", toolNames, limitToProject: true });
}
