import type { TeamAgentProfile } from "./team-types";

export async function configureTeamAgentTools(
  session: { inner: { getActiveToolNames(): string[] }; send(command: { type: string; toolNames: string[]; limitToProject: true }): Promise<unknown> },
  profile: TeamAgentProfile,
): Promise<void> {
  const toolNames = profile.toolPolicy.mode === "allowlist" ? profile.toolPolicy.toolNames
    : [...new Set([...session.inner.getActiveToolNames(), "piora_room"])];
  await session.send({ type: "set_team_tools", toolNames, limitToProject: true });
}
