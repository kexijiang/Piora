import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { listAllSessions, readSidebarCatalogSnapshot } from "@/lib/session-reader";
import { getRunningRpcSessionIds, getUnpersistedSessionInfos } from "@/lib/rpc-manager";
import { resolveProject } from "@/lib/worktree";
import { sessionPathKey } from "@/lib/session-path";
import type { SessionInfo } from "@/lib/types";
import { getAgentRuntimeProfile } from "@/lib/agent-runtime-profile";
import {
  isSessionVisibleInAgentRuntimeProfile,
  readAgentProfileStore,
} from "@/lib/agent-profile-store";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { listManagedRoomSessionIds } from "@/lib/rooms/storage";
import { listSubagentParents } from "@/lib/subagent-store";
import { getAutomationStore } from "@/lib/automation-store";
import { readSessionFlags } from "@/lib/session-flags";
import { readActivityPreviews } from "@/lib/session-index/activity-preview";
import { withDirectIdentities } from "@/lib/identities/store";

const SIDEBAR_PAGE_SIZE = 400;

// pi only writes a session file once an assistant message exists, so a
// brand-new session is missing from the disk scan until its first turn
// completes. Merge live-but-unflushed sessions from the RPC registry so the
// sidebar shows them immediately; disk entries win once the file lands.
async function withUnpersistedSessions(sessions: SessionInfo[]): Promise<SessionInfo[]> {
  const knownIds = new Set(sessions.map((s) => s.id));
  const unpersisted = getUnpersistedSessionInfos(knownIds);
  if (unpersisted.length === 0) return sessions;

  const pathToId = new Map(sessions.map((s) => [sessionPathKey(s.path), s.id]));
  const extras = await Promise.all(
    unpersisted
      .map(async (info): Promise<SessionInfo> => {
        const projectless = isProjectlessChatCwd(info.cwd);
        const project = projectless ? null : await resolveProject(info.cwd);
        return {
          path: info.path,
          id: info.id,
          cwd: info.cwd,
          name: info.name,
          created: info.created,
          modified: info.modified,
          messageCount: info.messageCount,
          firstMessage: info.firstMessage,
          parentSessionId: info.parentSessionPath
            ? pathToId.get(sessionPathKey(info.parentSessionPath))
            : undefined,
          ...(!projectless ? { projectRoot: project?.projectRoot ?? info.cwd } : {}),
          ...(projectless ? { projectless: true } : {}),
          ...(project?.isWorktree && project.branch ? { worktreeBranch: project.branch } : {}),
          ...(project?.isTopLevel && !project.isWorktree && project.branch ? { mainBranch: project.branch } : {}),
        };
      }),
  );
  return extras.length > 0 ? [...sessions, ...extras] : sessions;
}

export async function GET(request: Request) {
  try {
    const runtimeProfile = getAgentRuntimeProfile();
    const profileStore = readAgentProfileStore();
    const query = new URL(request.url).searchParams;
    const view = query.get("view");
    const previewIds = view === "activity-preview" ? new Set(query.getAll("sessionId")) : null;
    if (previewIds && (previewIds.size === 0 || previewIds.size > 32)) {
      return NextResponse.json({ error: "Expected 1–32 session IDs" }, { status: 400 });
    }
    const sidebar = view === "sidebar";
    const trySnapshot = sidebar && query.get("snapshot") === "1"
      && Number(query.get("offset") ?? "0") === 0 && !query.has("version");
    const catalog = trySnapshot ? await readSidebarCatalogSnapshot() : null;
    if (catalog) void listAllSessions().catch(() => { /* The follow-up request also attempts validation. */ });
    const [allSessions, roomSessions] = await Promise.all([
      (catalog ? Promise.resolve(catalog) : listAllSessions()).then(withUnpersistedSessions),
      listManagedRoomSessionIds(),
    ]);
    const sessions = withDirectIdentities(allSessions.filter((session) =>
      !roomSessions.has(session.id) && isSessionVisibleInAgentRuntimeProfile(session.id, runtimeProfile, profileStore)
    ));
    if (previewIds) {
      const flags = readSessionFlags();
      const targets = sessions.filter(session => previewIds.has(session.id) && !flags[session.id]?.archived);
      const items = await readActivityPreviews(targets, request.signal);
      return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
    }
    let scheduledIds: Set<string> | undefined;
    if (sidebar || view === "metadata") {
      try { scheduledIds = getAutomationStore().listProjectRunSessionIds(); }
      catch { /* A broken scheduling store does not prevent opening chats. */ }
    }
    const preview = (session: SessionInfo): SessionInfo => ({
      ...session,
      firstMessage: session.firstMessage.slice(0, 240),
      ...(scheduledIds?.has(session.id) && { scheduledSession: true }),
    });
    const visibleIds = new Set(sessions.map((session) => session.id));
    const runningSessionIds = getRunningRpcSessionIds().filter((id) => visibleIds.has(id));
    if (query.get("view") === "metadata" || query.get("view") === "subagents") {
      const ids = new Set(query.getAll("sessionId"));
      if (ids.size > 128) return NextResponse.json({ error: "Too many session IDs" }, { status: 400 });
      if (query.get("view") === "subagents") {
        return NextResponse.json({ subagentParentIds: listSubagentParents([...ids].filter(id => visibleIds.has(id))) }, { headers: { "Cache-Control": "no-store" } });
      }
      const requested = ids.size ? sessions.filter(session => ids.has(session.id)) : sessions;
      const result = query.has("presence") ? requested.slice(0, 1) : requested;
      return NextResponse.json({ sessions: result.map(preview), runtimeProfile });
    }
    if (sidebar) {
      if (catalog) return NextResponse.json({ sessions: sessions.slice(0, SIDEBAR_PAGE_SIZE).map(preview), runningSessionIds,
        runtimeProfile, catalogRefreshing: true });
      const requested = Number(query.get("offset") ?? "0");
      const offset = Number.isSafeInteger(requested) && requested >= 0 ? requested : 0;
      const version = createHash("sha256").update(JSON.stringify([...visibleIds])).digest("base64url");
      if (query.has("version") && query.get("version") !== version) {
        return NextResponse.json({ error: "The session list changed" }, { status: 409 });
      }
      const next = offset + SIDEBAR_PAGE_SIZE;
      const page = sessions.slice(offset, next);
      return NextResponse.json({ sessions: page.map(preview), runningSessionIds, runtimeProfile,
        subagentParentIds: listSubagentParents(page.map(session => session.id)),
        version, nextOffset: next < sessions.length ? next : null });
    }
    return NextResponse.json({ sessions, runningSessionIds, runtimeProfile });
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500 }
    );
  }
}
