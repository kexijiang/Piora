import { NextResponse } from "next/server";
import { existsSync, statSync } from "fs";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { summarizeSessionStats } from "@/lib/session-stats";
import { persistedMessagePromptIds } from "@/lib/session-message-delete";
import { readLatestSessionSystemPromptBinding } from "@/lib/session-system-prompt";
import {
  resolveSessionPath,
  resolveSessionIdByPath,
  invalidateSessionPathCache,
  invalidateSessionListCache,
  buildSessionContext,
  listAllSessions,
} from "@/lib/session-reader";
import { getRpcSession, stopRpcSessionsForFileMutation } from "@/lib/rpc-manager";
import { readPendingSessionModel } from "@/lib/session-model-selection";
import { SessionControlStore } from "@/lib/session-control-store";
import { acquireSessionMutation, assertSessionNotMutating, collectSessionSubtree } from "@/lib/session-mutation";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { isMissingSessionFileError, resolveSessionDetailSource } from "@/lib/session-detail-source";
import { purgeExpiredTrash, trashSession } from "@/lib/session-trash";
import { collectSideChatFilesForParents, invalidateSideChatCache } from "@/lib/side-chat/store";
import { notifyDesktopAgentSessionClosed } from "@/lib/desktop-browser-agent";
import { fileRevision } from "@/lib/jsonl-file-index";
import { readInlineWorkflowSignature, readInlineWorkflowState } from "@/lib/workflow-runtime";
import { isSessionHistoryPageError } from "@/lib/session-read-repository";
import {
  inlineWorkflowFields, isChatHistoryView, matchesEtag, pruneSessionResponseCache, serializeSessionResponse, serveSessionHistory,
  sessionResponseCache, sessionResponseEtag, type SerializedSessionResponse, type SessionResponseCacheEntry,
} from "@/lib/session-index/history-response";

const MAX_PROJECTED_TREE_DEPTH = 200;

/**
 * Project the session tree into the shallow navigation tree sent to the client.
 * Keeps roots, branch points, and leaves while contracting single-child chains
 * without recursive traversal. Contracted entry IDs are attached to the next
 * visible node so the UI can still recognize an active leaf inside the chain.
 */
function projectTreeForResponse<T extends { entry: { id: string }; children: T[]; compressedEntryIds?: string[] }>(
  nodes: T[]
): T[] {
  const keep = new Set<T>();
  const roots = new Set(nodes);
  const seen = new Set<T>();
  const stack = [...nodes];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);

    if (
      roots.has(node) ||
      node.children.length !== 1
    ) {
      keep.add(node);
    }

    for (const child of node.children) {
      stack.push(child);
    }
  }

  const cloneNode = (node: T, compressedEntryIds?: string[]): T => ({
    ...node,
    children: [],
    ...(compressedEntryIds?.length ? { compressedEntryIds } : {}),
  });
  const projectedRoots = nodes.map((node) => cloneNode(node));
  const tasks = nodes.map((source, index) => ({
    source,
    projected: projectedRoots[index],
    depth: 1,
  }));

  const appendFlattenedKeptDescendants = (source: T, projectedParent: T) => {
    const pending = [{ node: source, compressedEntryIds: [] as string[] }];
    const flattenedSeen = new Set<T>();

    while (pending.length > 0) {
      const { node, compressedEntryIds } = pending.pop()!;
      if (flattenedSeen.has(node)) continue;
      flattenedSeen.add(node);

      if (keep.has(node)) {
        projectedParent.children.push(cloneNode(node, compressedEntryIds));
      }

      for (let i = node.children.length - 1; i >= 0; i--) {
        pending.push({
          node: node.children[i],
          compressedEntryIds: keep.has(node)
            ? []
            : [...compressedEntryIds, node.entry.id],
        });
      }
    }
  };

  while (tasks.length > 0) {
    const { source, projected, depth } = tasks.pop()!;

    for (const sourceChild of source.children) {
      let child = sourceChild;

      if (depth >= MAX_PROJECTED_TREE_DEPTH) {
        appendFlattenedKeptDescendants(child, projected);
        continue;
      }

      const compressedEntryIds: string[] = [];
      while (!keep.has(child) && child.children.length === 1) {
        compressedEntryIds.push(child.entry.id);
        child = child.children[0];
      }

      if (!keep.has(child)) {
        continue;
      }

      const projectedChild = cloneNode(child, compressedEntryIds);
      projected.children.push(projectedChild);
      tasks.push({ source: child, projected: projectedChild, depth: depth + 1 });
    }
  }

  return projectedRoots;
}

async function buildSessionResponse(
  id: string,
  filePath: string,
  modified: string,
  deferThinking: boolean,
  deferToolResultImages: boolean,
  includeTree: boolean,
  manager?: SessionManager,
) {
  const sm = manager ?? SessionManager.open(filePath);
  const entries = sm.getEntries() as never;
  const leafId = sm.getLeafId();
  const tree = includeTree ? projectTreeForResponse(sm.getTree()) : [];
  const context = buildSessionContext(entries, leafId, { deferThinking, deferToolResultImages });
  const selectedModel = readPendingSessionModel(id);
  if (selectedModel && !getRpcSession(id)?.isRunning()) context.model = { provider: selectedModel.provider, modelId: selectedModel.modelId };
  const header = sm.getHeader();
  const parentSessionId = header?.parentSession
    ? await resolveSessionIdByPath(header.parentSession)
    : undefined;
  const info = header ? {
    path: filePath,
    id: header.id,
    cwd: header.cwd ?? "",
    name: sm.getSessionName(),
    created: header.timestamp,
    modified,
    messageCount: context.messages.length,
    firstMessage: context.messages.find((m) => m.role === "user")
      ? (() => {
          const msg = context.messages.find((m) => m.role === "user")!;
          const c = (msg as { content: unknown }).content;
          return typeof c === "string" ? c : (Array.isArray(c) ? (c.find((b: { type: string }) => b.type === "text") as { text: string } | undefined)?.text ?? "" : "");
        })()
      : "",
    parentSessionId,
  } : null;

  const inlineWorkflow = readInlineWorkflowState(id);
  return {
    workflowSignature: inlineWorkflow.signature,
    payload: {
      sessionId: id,
      stats: summarizeSessionStats(sm),
      // A live manager can contain buffered messages before its first disk flush.
      // User receipts require disk history; completed slash commands instead use
      // the durable command journal, since the SDK may never add a user message.
      persistedPromptIds: [...await new SessionControlStore().queryCompletedSlashPromptIds(id), ...(manager ? [] : persistedMessagePromptIds(sm.getEntries()))],
      filePath,
      info,
      leafId,
      tree,
      context,
      systemPromptBinding: readLatestSessionSystemPromptBinding(sm.getEntries()),
      ...inlineWorkflowFields(inlineWorkflow),
    },
  };
}

async function loadCachedSessionResponse(
  id: string,
  filePath: string,
  deferThinking: boolean,
  deferToolResultImages: boolean,
  includeTree: boolean,
  ifNoneMatch: string | null,
): Promise<SerializedSessionResponse | { body: null; etag: string }> {
  const fileState = statSync(filePath);
  const commandState = statSync(new SessionControlStore().commandsPath(id), { throwIfNoEntry: false });
  const baseSignature = [
    fileRevision(fileState),
    readPendingSessionModel(id)?.revision,
    getRpcSession(id)?.isRunning(),
    commandState && fileRevision(commandState),
  ];
  const signature = [...baseSignature, readInlineWorkflowSignature(id)].join(":");
  const projection = `${deferThinking ? "thinking-deferred" : "thinking-full"}\0${deferToolResultImages ? "media-deferred" : "media-full"}\0${includeTree ? "tree" : "no-tree"}`;
  const initialEtag = sessionResponseEtag(id, signature, projection);
  if (matchesEtag(ifNoneMatch, initialEtag)) return { body: null, etag: initialEtag };

  // Only retain the lightweight chat-switch projection. Full-history callers
  // may include large base64 media and should not occupy the in-process LRU.
  if (!deferThinking || !deferToolResultImages) {
    const built = await buildSessionResponse(
      id,
      filePath,
      fileState.mtime.toISOString(),
      deferThinking,
      deferToolResultImages,
      includeTree,
    );
    const finalEtag = sessionResponseEtag(id, [...baseSignature, built.workflowSignature].join(":"), projection);
    return serializeSessionResponse(built.payload, finalEtag);
  }
  const cacheKey = `${filePath}\0${projection}`;
  const cache = sessionResponseCache();
  const existing = cache.get(cacheKey);
  if (existing?.signature === signature) {
    existing.lastAccessedAt = Date.now();
    return existing.promise;
  }

  const promise = buildSessionResponse(
    id,
    filePath,
    fileState.mtime.toISOString(),
    deferThinking,
    deferToolResultImages,
    includeTree,
  ).then((built) => {
    const finalSignature = [...baseSignature, built.workflowSignature].join(":");
    const finalEtag = sessionResponseEtag(id, finalSignature, projection);
    const serialized = serializeSessionResponse(built.payload, finalEtag);
    const current = cache.get(cacheKey);
    if (current?.promise === promise) {
      current.signature = finalSignature;
      current.byteLength = serialized.byteLength;
      pruneSessionResponseCache(cache);
    }
    return serialized;
  });
  const entry: SessionResponseCacheEntry = {
    signature,
    lastAccessedAt: Date.now(),
    byteLength: 0,
    promise,
  };
  cache.set(cacheKey, entry);

  try {
    return await entry.promise;
  } catch (error) {
    if (cache.get(cacheKey) === entry) cache.delete(cacheKey);
    throw error;
  }
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const source = await resolveSessionDetailSource(id, {
      getLiveSession: getRpcSession,
      resolveSessionPath,
      sessionFileExists: existsSync,
    });
    if (!source) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    const searchParams = new URL(req.url).searchParams;
    const deferThinking = searchParams.has("deferThinking");
    const deferToolResultImages = searchParams.has("deferMedia");
    const includeTree = searchParams.has("includeTree");
    const view = searchParams.get("view");
    if (isChatHistoryView(view) && !includeTree) {
      try { return await serveSessionHistory(id, source, req); }
      catch (error) {
        if (!isSessionHistoryPageError(error) || error.status !== 409 || searchParams.has("older") || searchParams.has("newer")) throw error;
        return await serveSessionHistory(id, source, req);
      }
    }
    if (source.kind === "memory") {
      const built = await buildSessionResponse(
        id,
        source.filePath,
        source.manager.getHeader()?.timestamp ?? new Date().toISOString(),
        deferThinking,
        deferToolResultImages,
        includeTree,
        source.manager,
      );
      return new Response(JSON.stringify(built.payload), {
        status: 200,
        headers: {
          "cache-control": "private, no-store",
          "content-type": "application/json; charset=utf-8",
        },
      });
    }

    let response: Awaited<ReturnType<typeof loadCachedSessionResponse>>;
    try {
      response = await loadCachedSessionResponse(
        id,
        source.filePath,
        deferThinking,
        deferToolResultImages,
        includeTree,
        req.headers.get("if-none-match"),
      );
    } catch (error) {
      if (!isMissingSessionFileError(error)) throw error;
      invalidateSessionPathCache(id);
      invalidateSessionListCache();
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    const headers = {
      "cache-control": "private, no-cache",
      "content-type": "application/json; charset=utf-8",
      etag: response.etag,
    };
    if (response.body === null) return new Response(null, { status: 304, headers });
    return new Response(response.body, { status: 200, headers: { ...headers, "content-length": String(response.byteLength) } });
  } catch (error) {
    if (isMissingSessionFileError(error)) {
      invalidateSessionPathCache(id);
      invalidateSessionListCache();
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    if (isSessionHistoryPageError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// PATCH /api/sessions/[id]  body: { name: string }
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const { name } = await req.json() as { name?: string };
    if (typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    const trimmedName = name.trim();
    assertSessionNotMutating(id);
    const liveSession = getRpcSession(id);
    if (liveSession?.isAlive()) liveSession.setSessionName(trimmedName);
    else SessionManager.open(filePath).appendSessionInfo(trimmedName);
    invalidateSessionListCache();
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// DELETE /api/sessions/[id]
// Preserve the whole subtree for exact recovery, including after the undo toast.
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    let expectedIds: Set<string> | undefined;
    if (req.body) {
      const body = await parseJsonWithinLimit(req, 512 * 1024) as { expectedSessionIds?: unknown };
      if (!Array.isArray(body?.expectedSessionIds) || !body.expectedSessionIds.every((value) => typeof value === "string")) {
        return NextResponse.json({ error: "Expected conversation scope" }, { status: 400 });
      }
      expectedIds = new Set(body.expectedSessionIds);
    }
    const filePath = await resolveSessionPath(id);
    if (!filePath) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    // Collect the whole subtree (this session + every descendant that points
    // at a member via parentSessionId) plus all owned side-chat transcripts
    // so deletion & trash restore remain atomic.
    const all = await listAllSessions();
    let subtree = collectSessionSubtree(all, id);
    const parentIds = subtree.length ? subtree.map((session) => session.id) : [id];
    const sideChats = collectSideChatFilesForParents(parentIds);
    const ids = [...new Set([...parentIds, ...sideChats.ids])];
    if (expectedIds && parentIds.some((sessionId) => !expectedIds.has(sessionId))) {
      return NextResponse.json({ error: "Conversation branches changed. Review the affected conversations and try again." }, { status: 409 });
    }
    const releases = [acquireSessionMutation(ids)];
    try {
      let pendingIds = [...ids];
      while (pendingIds.length) {
        await stopRpcSessionsForFileMutation(pendingIds);
        // A fork admitted before our locks may have finished during the drain.
        // Include its descendants and any newly created side chats, and lock each new writer.
        subtree = collectSessionSubtree(await listAllSessions(), id);
        const refreshedParentIds = subtree.length ? subtree.map((session) => session.id) : [id];
        const refreshedSideChats = collectSideChatFilesForParents(refreshedParentIds);
        const locked = new Set(ids);
        pendingIds = [...new Set([...refreshedParentIds, ...refreshedSideChats.ids])].filter((sessionId) => !locked.has(sessionId));
        if (expectedIds && refreshedParentIds.some((sessionId) => !locked.has(sessionId) && !expectedIds.has(sessionId))) {
          return NextResponse.json({ error: "Conversation branches changed. Review the affected conversations and try again." }, { status: 409 });
        }
        if (pendingIds.length) {
          releases.push(acquireSessionMutation(pendingIds));
          ids.push(...pendingIds);
        }
      }
      const finalSideChats = collectSideChatFilesForParents(subtree.length ? subtree.map((session) => session.id) : [id]);
      const subtreePaths = [
        ...(subtree.length ? subtree.map((session) => session.path) : [filePath]),
        ...finalSideChats.files,
      ];
      purgeExpiredTrash();
      const root = subtree.find((session) => session.id === id);
      const { listSSHSessionsForOwner, closeSSHSession } = await import("@/lib/ssh/session-manager");
      trashSession(id, subtreePaths, { title: root?.name || root?.firstMessage?.slice(0, 120), cwd: root?.cwd });
      for (const sessionId of ids) {
        for (const terminal of listSSHSessionsForOwner(sessionId)) closeSSHSession(terminal.id);
        invalidateSessionPathCache(sessionId);
        invalidateSideChatCache(sessionId);
        notifyDesktopAgentSessionClosed(sessionId);
      }
      invalidateSideChatCache();
      invalidateSessionListCache();
      return NextResponse.json({ ok: true, trashedCount: subtreePaths.length, sessionIds: ids });
    } finally {
      for (const release of releases.reverse()) release();
    }
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
