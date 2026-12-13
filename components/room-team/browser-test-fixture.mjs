import { createBrowserFixture } from "../../scripts/fixtures/react-page.mjs";

export const roomTeamFixtureUrl = "https://room-team.test/";

export function createRoomTeamBrowserFixture(t, source, cssFiles = []) {
  return createBrowserFixture(t, source, ["components/room-team/room-team.module.css", ...cssFiles], roomTeamFixtureUrl);
}
