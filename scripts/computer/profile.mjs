import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";

// Match the installed desktop launcher. Resolve one profile before asking Pi
// for a credential so a failed request never retries against a different key.
export async function computerModelProfile(env = process.env, home = homedir()) {
  const override = env.PI_CODING_AGENT_DIR?.trim();
  let source = "env";
  let directory = override;
  if (!directory) {
    const jiti = createJiti(import.meta.url, { fsCache: false });
    const { readPiAgentDirectory } = await jiti.import("../../desktop/src/desktop-state.ts");
    const roaming = env.APPDATA || join(home, "AppData", "Roaming");
    const configured = readPiAgentDirectory(join(roaming, "Piora"), {
      warn() { throw new Error("Cannot read Piora desktop settings. Check PI_CODING_AGENT_DIR."); },
    });
    source = configured ? "desktop" : "default";
    directory = configured ?? join(home, ".pi", "agent");
  }
  const root = resolve(directory);
  if (source !== "default" && !existsSync(root)) throw new Error("Configured Pi data directory is unavailable.");
  return {
    source,
    options: { authPath: join(root, "auth.json"), modelsPath: join(root, "models.json"), refreshOnCreate: false },
  };
}
