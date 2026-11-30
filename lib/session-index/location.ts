import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join, resolve } from "node:path";

export function sessionIndexLocation() {
  const agentDir = getAgentDir();
  return {
    dbPath: resolve(process.env.PIORA_SESSION_INDEX_DB || join(agentDir, "piora", "session-index.sqlite")),
    sessionsRoot: resolve(agentDir, "sessions"),
    mode: process.env.PIORA_SESSION_INDEX_MODE,
  };
}
