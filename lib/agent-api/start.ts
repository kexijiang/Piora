import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pinWorkspaceRoot } from "../file-changes/workspace-file";
import { registerAgentServer } from "../rpc/registry";
import { createBridgeHost } from "./host";
import { createAgentServer } from "./server";

export async function startAgentApi(configPath: string) {
  if (!isAbsolute(configPath)) throw new Error("Expected absolute configuration path");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (config.version !== 1 || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
    typeof config.tokenSha256 !== "string" || typeof config.workspace !== "string" || !isAbsolute(config.workspace)) {
    throw new Error("Invalid Agent API configuration");
  }
  const root = await pinWorkspaceRoot(config.workspace);
  if (!root) throw new Error("Invalid workspace");
  const server = createAgentServer(createBridgeHost(root), config.tokenSha256);
  if (!registerAgentServer(server)) return;
  server.on("error", () => {
    server.close();
    console.error("[piora-agent-api] Local listener unavailable");
  });
  server.listen(config.port, "127.0.0.1").unref();
}
