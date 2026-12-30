import { isAbsolute, resolve } from "node:path";
import { listAllSessions, invalidateSessionListCache, readSessionHeader, resolveSessionPath } from "../session-reader";
import { getAgentRuntimeProfile } from "../agent-runtime-profile";
import { isSessionVisibleInAgentRuntimeProfile, readAgentProfileStore } from "../agent-profile-store";
import { listManagedRoomSessionIds } from "../rooms/storage";
import { getAutomationStore } from "../automation-store";
import { withDirectIdentities } from "../identities/store";
import { createSession } from "../session-creation";
import { persistLazySessionManager } from "../session-persistence";
import { getRpcSession } from "../rpc-manager";
import { resolveOrStartRpcSession } from "../session-runtime-resolver";
import { dispatchChatInput } from "../chat-input-dispatch";
import { hasPendingApplicationRestore } from "../app-backup-state";
import { workspaceRootIsCurrent, type CapturedWorkspaceRoot } from "../file-changes/workspace-file";
import { BridgeError, type parseMessage } from "./protocol";
import type { AgentSessionWrapper } from "../rpc-manager";

export type BridgeSession = Pick<AgentSessionWrapper, "sessionId" | "cwd" | "onEvent" | "onDestroy" | "isAlive" | "getPendingUiRequests" | "send">;
export interface BridgeHost {
  list(): Promise<{ id: string; name?: string }[]>;
  create(name?: string): Promise<string>;
  select(id: string): Promise<BridgeSession>;
  dispatch(session: BridgeSession, message: ReturnType<typeof parseMessage>): Promise<{ commandId: string; status: string }>;
}

export function createBridgeHost(root: CapturedWorkspaceRoot): BridgeHost {
  const inScope = (cwd: string) => isAbsolute(cwd) && resolve(cwd) === root.path;
  async function ready() {
    if (hasPendingApplicationRestore() || !await workspaceRootIsCurrent(root)) throw new BridgeError(503, "workspace_unavailable");
  }
  async function list() {
    await ready();
    const [sessions, managed] = await Promise.all([listAllSessions(), listManagedRoomSessionIds()]);
    const scheduled = getAutomationStore().listProjectRunSessionIds();
    const profile = getAgentRuntimeProfile(), profiles = readAgentProfileStore();
    return withDirectIdentities(sessions.filter(s => inScope(s.cwd) && !managed.has(s.id) && !scheduled.has(s.id)
      && !s.projectless && isSessionVisibleInAgentRuntimeProfile(s.id, profile, profiles))).filter(s => !s.identity)
      .map(({ id, name }) => ({ id, name }));
  }
  return {
    list,
    async create(name) {
      await ready();
      const { session, sessionId } = await createSession({ cwd: root.path, name });
      try {
        if (!inScope(session.cwd) || !persistLazySessionManager(session.inner.sessionManager)) throw new BridgeError(503, "creation_failed");
        invalidateSessionListCache();
        return sessionId;
      } catch (error) { session.destroy(); throw error; }
    },
    async select(id) {
      const missing = () => new BridgeError(404, "session_not_found");
      if (!(await list()).some(s => s.id === id)) throw missing();
      // Recheck the authoritative header before starting even an idle wrapper.
      const live = getRpcSession(id);
      if (live && (!inScope(live.cwd) || live.sessionId !== id)) throw missing();
      const path = await resolveSessionPath(id);
      const header = path && readSessionHeader(path);
      if (!header || header.id !== id || !inScope(header.cwd)) throw missing();
      const { session } = await resolveOrStartRpcSession(id);
      if (!session.isAlive() || session.sessionId !== id || !inScope(session.cwd)) throw missing();
      return session;
    },
    async dispatch(session, message) {
      await ready();
      if (!session.isAlive() || getRpcSession(session.sessionId) !== session || !inScope(session.cwd)) {
        throw new BridgeError(409, "session_changed");
      }
      try { return await dispatchChatInput(session.sessionId, message); }
      catch (error) {
        if (error instanceof Error && "code" in error && typeof error.code === "string" && /^[A-Z_]+$/.test(error.code)) {
          throw new BridgeError(400, error.code);
        }
        throw error;
      }
    },
  };
}
