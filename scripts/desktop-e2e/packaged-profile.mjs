import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Older installers enable the 03:00 update by default, even in a test profile.
// Seed it before the first launch only. Never replace an existing desktop state.
export async function preparePackagedTestProfile(directory, serverPort) {
  await mkdir(directory, { recursive: true });
  const state = { serverPort, updateSchedule: { enabled: false, time: "03:00" } };
  await writeFile(join(directory, "desktop-state.json"), JSON.stringify(state), { flag: "wx" });
}
