import { TeamError } from "../team-errors";
import { getTeamRunStore } from "../team-run-store";
import type { AppendTeamEventInput, TeamRunState } from "../team-types";

export async function appendLatestTeamEvents(
  roomId: string,
  teamRunId: string,
  createEvents: (state: TeamRunState) => readonly AppendTeamEventInput[],
): Promise<TeamRunState> {
  let conflict: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const state = getTeamRunStore().getTeamRun(roomId, teamRunId);
    try {
      return await getTeamRunStore().appendTeamRunEvents(roomId, teamRunId, state.revision, createEvents(state));
    } catch (error) {
      if (!(error instanceof TeamError) || error.code !== "TEAM_REVISION_CONFLICT") throw error;
      conflict = error;
    }
  }
  throw conflict;
}
