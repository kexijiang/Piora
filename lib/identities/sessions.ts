import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { bindSessionAgentRuntimeProfile } from "../agent-profile-store";
import { getAgentRuntimeProfile } from "../agent-runtime-profile";
import { cacheSessionPath, invalidateSessionListCache } from "../session-reader";
import { persistLazySessionManager } from "../session-persistence";
import { readDefaultToolPermission, writeToolPermission } from "../tool-permission-store";
import type { IdentityModel } from "./types";

/** A durable, empty identity conversation. Load models, tools and extensions
 * when the user actually sends a message. No previous conversation is copied. */
export async function prepareIdentitySession(cwd: string) {
  const manager = SessionManager.create(cwd);
  const sessionId = manager.getSessionId();
  const profile = getAgentRuntimeProfile();
  // Unlike normal legacy files, a device-control chat cannot be inferred
  // from a header. Bind it before it can become visible to the session index.
  if (profile !== "normal") await bindSessionAgentRuntimeProfile(sessionId, profile);
  return (title: string, model?: IdentityModel) => {
    writeToolPermission(sessionId, readDefaultToolPermission(getAgentDir()), getAgentDir());
    manager.appendCustomEntry("piora-identity-chat", { version: 1 });
    manager.appendSessionInfo(title);
    if (model) manager.appendModelChange(model.provider, model.modelId);
    const file = persistLazySessionManager(manager);
    if (!file) throw new Error("无法保存独立会话。");
    cacheSessionPath(sessionId, file);
    invalidateSessionListCache();
    return { sessionId, file };
  };
}
