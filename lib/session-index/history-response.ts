import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { getRpcSession } from "../rpc-manager";
import { fileRevision } from "../jsonl-file-index";
import type { SessionDetailSource } from "../session-detail-source";
import { readPendingSessionModel } from "../session-model-selection";
import { SessionControlStore } from "../session-control-store";
import { readInlineWorkflowSignature, readInlineWorkflowState, type InlineWorkflowState } from "../workflow-runtime";
import {
  buildSessionTranscript, decodeHistoryCursor, projectLiveSessionPage, readHistoryAnchor,
  readSessionPage, readSessionTimeline, readSessionTranscript, SessionHistoryPageError, type SessionPageOptions,
} from "../session-read-repository";
import { buildLiveSessionTimeline } from "./live-page";
import { boundedChatHistoryQuery } from "./history-query";
import { chatTimingPromptIds } from "./state-bundle-types";

export type SerializedSessionResponse = { body: string; etag: string; byteLength: number; timingPromptIds?: string[] };
export type SessionResponseCacheEntry = {
  signature: string;
  lastAccessedAt: number;
  byteLength: number;
  promise: Promise<SerializedSessionResponse>;
};
declare global {
  var __pioraSessionResponseCache: Map<string, SessionResponseCacheEntry> | undefined;
}

const MAX_SESSION_RESPONSE_CACHE_BYTES = 48 * 1024 * 1024;
const MAX_SESSION_RESPONSE_CACHE_ENTRIES = 128;
const baseHeaders = { "cache-control": "private, no-cache", "content-type": "application/json; charset=utf-8" };

export function sessionResponseCache() {
  return globalThis.__pioraSessionResponseCache ??= new Map();
}

export function sessionResponseEtag(id: string, signature: string, projection: string): string {
  const digest = createHash("sha256").update(`${id}\0${signature}\0${projection}`).digest("base64url");
  return `"${digest}"`;
}

export function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  const normalizedEtag = etag.replace(/^W\//, "");
  return header.split(",").some(candidate => {
    const normalizedCandidate = candidate.trim();
    return normalizedCandidate === "*" || normalizedCandidate.replace(/^W\//, "") === normalizedEtag;
  });
}

export function serializeSessionResponse(payload: unknown, etag: string): SerializedSessionResponse {
  const body = JSON.stringify(payload);
  return { body, etag, byteLength: Buffer.byteLength(body, "utf8") };
}

export function pruneSessionResponseCache(cache: Map<string, SessionResponseCacheEntry>): void {
  let bytes = 0;
  for (const entry of cache.values()) bytes += entry.byteLength;
  while (bytes > MAX_SESSION_RESPONSE_CACHE_BYTES || cache.size > MAX_SESSION_RESPONSE_CACHE_ENTRIES) {
    let oldest: [string, SessionResponseCacheEntry] | null = null;
    for (const candidate of cache) {
      if (!oldest || candidate[1].lastAccessedAt < oldest[1].lastAccessedAt) oldest = candidate;
    }
    if (!oldest) break;
    cache.delete(oldest[0]);
    bytes -= oldest[1].byteLength;
  }
}

export function inlineWorkflowFields(workflow: InlineWorkflowState) {
  if (workflow.status === "ok") return { workflowSnapshot: workflow.snapshot, workflowStateStatus: "ok" as const };
  if (workflow.status === "corrupt") return { workflowStateStatus: "corrupt" as const };
  return {};
}

function pageOptions(id: string, query: URLSearchParams): SessionPageOptions {
  const older = query.get("older");
  const newer = query.get("newer");
  const leafId = readHistoryAnchor(query, "leafId");
  const around = readHistoryAnchor(query, "around");
  if (older !== null && newer !== null || (older !== null || newer !== null) && (leafId || around)) {
    throw new SessionHistoryPageError(400, "History cursor and anchor cannot be combined");
  }
  const deferPayloads = query.get("deferPayloads") === "1";
  const full = query.get("includeCompacted");
  const includeCompacted = full == null ? deferPayloads : full === "1";
  return {
    sessionId: id, cursor: decodeHistoryCursor(older ?? newer), direction: newer === null ? "older" : "newer",
    leafId, around, deferPayloads, deferMedia: deferPayloads && query.get("deferMedia") === "1",
    deferThinking: true, includeCompacted,
    fitBranch: deferPayloads && includeCompacted && !around && !older && !newer && query.get("fitBranch") === "1",
    timeline: includeCompacted || deferPayloads ? "page" : "none",
    priority: !older && !newer && !around && !leafId && query.get("priority") === "prefetch" ? "prefetch" : undefined,
  };
}

export function isChatHistoryView(view: string | null) {
  return view === "chat" || view === "transcript" || view === "timeline";
}

function currentManager(id: string, source: SessionDetailSource<SessionManager>) {
  if (source.kind === "memory") return source.manager;
  const live = getRpcSession(id);
  return live?.isAlive() && live.isRunning() ? live.inner.sessionManager : null;
}

export async function readSessionTailTimingIds(
  id: string, source: SessionDetailSource<SessionManager>, signal?: AbortSignal, fitBranch = false,
): Promise<string[]> {
  const query = boundedChatHistoryQuery(fitBranch);
  const manager = currentManager(id, source);
  if (manager) {
    const modified = manager.getLeafEntry()?.timestamp ?? manager.getHeader()?.timestamp ?? new Date().toISOString();
    const page = projectLiveSessionPage(manager, source.filePath, modified, { ...pageOptions(id, query), signal });
    return chatTimingPromptIds(page.context.messages);
  }
  // The parallel history request uses the same cache key and in-flight disk read.
  const result = await readDiskHistory(id, source.filePath, query, false, signal);
  return "notModified" in result ? [] : result.timingPromptIds ?? [];
}

export async function serveSessionHistory(id: string, source: SessionDetailSource<SessionManager>, request: Request, context = false): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const view = query.get("view");
  const leafId = readHistoryAnchor(query, "leafId");
  const path = source.filePath;
  const manager = currentManager(id, source);
  if (view === "timeline") {
    const result = manager ? buildLiveSessionTimeline(manager, leafId, request.signal) : await readSessionTimeline(path, leafId, request.signal);
    if ("missingAnchor" in result) throw new SessionHistoryPageError(404, "History branch not found");
    return Response.json(result, { headers: { "Cache-Control": "private, no-cache" } });
  }

  const transcript = view !== "chat";
  const page = transcript ? undefined : pageOptions(id, query);
  const includeWorkflow = !page?.deferPayloads;
  const transcriptOptions = {
    leafId, includeCompacted: view === "transcript",
    deferThinking: context ? query.has("deferThinking") : true, deferMedia: context ? query.has("deferMedia") : true,
    receipts: context && !manager,
  };
  if (manager) {
    const modified = manager.getLeafEntry()?.timestamp ?? manager.getHeader()?.timestamp ?? new Date().toISOString();
    const history = page ? projectLiveSessionPage(manager, path, modified, { ...page, signal: request.signal })
      : buildSessionTranscript(manager, path, modified, transcriptOptions);
    if (history.info) history.info.id = id;
    const slash = transcript && context ? await new SessionControlStore().queryCompletedSlashPromptIds(id) : undefined;
    return Response.json({ sessionId: id, filePath: path, tree: [], ...history,
      ...(slash && { persistedPromptIds: slash }), ...(includeWorkflow && inlineWorkflowFields(readInlineWorkflowState(id))) },
    { headers: { "cache-control": "private, no-store" } });
  }

  const result = await readDiskHistory(id, path, query, context, request.signal, request.headers.get("if-none-match"));
  if ("notModified" in result) return new Response(null, { status: 304, headers: { ...baseHeaders, etag: result.etag } });
  return new Response(result.body, { headers: { ...baseHeaders, etag: result.etag, "content-length": String(result.byteLength) } });
}

async function readDiskHistory(
  id: string, path: string, query: URLSearchParams, context: boolean, signal?: AbortSignal, ifNoneMatch?: string | null,
): Promise<SerializedSessionResponse | { notModified: true; etag: string }> {
  const view = query.get("view");
  const transcript = view !== "chat";
  const page = transcript ? undefined : pageOptions(id, query);
  const includeWorkflow = !page?.deferPayloads;
  const transcriptOptions = {
    leafId: readHistoryAnchor(query, "leafId"), includeCompacted: view === "transcript",
    deferThinking: context ? query.has("deferThinking") : true, deferMedia: context ? query.has("deferMedia") : true, receipts: context,
  };
  const commandStore = transcript && context ? new SessionControlStore() : undefined;
  const info = await stat(path);
  const fileVersion = fileRevision(info);
  const pendingModel = readPendingSessionModel(id);
  const commandStat = commandStore ? await stat(commandStore.commandsPath(id)).catch(() => null) : null;
  const baseSignature = [fileVersion, pendingModel?.revision, commandStat && fileRevision(commandStat)];
  const signature = [...baseSignature, includeWorkflow ? readInlineWorkflowSignature(id) : ""].join(":");
  const projection = transcript ? "transcript-v2:" + JSON.stringify(transcriptOptions)
    : "paged-v6:" + JSON.stringify([page?.cursor, page?.direction, page?.leafId, page?.around, page?.includeCompacted,
      page?.deferMedia, page?.deferPayloads, page?.fitBranch]);
  const etag = sessionResponseEtag(id, signature, projection);
  if (matchesEtag(ifNoneMatch ?? null, etag)) return { notModified: true, etag };

  const cache = sessionResponseCache();
  const cacheKey = path + "\0" + id + "\0" + projection;
  const prefetch = page?.priority === "prefetch";
  const ownKey = prefetch ? cacheKey + "\0prefetch" : cacheKey;
  // A click may reuse a completed prefetch. It can never wait behind a
  // pending background worker request for the same representation.
  const canonical = cache.get(cacheKey);
  let cached = canonical?.signature === signature ? canonical : cache.get(ownKey);
  if (!cached || cached.signature !== signature) {
    const modified = info.mtime.toISOString();
    const history = page ? readSessionPage(path, modified, { ...page, signal: prefetch ? signal : undefined })
      : readSessionTranscript(path, modified, transcriptOptions);
    let finalSignature = signature;
    const promise = history.then(async result => {
      if (fileRevision(await stat(path)) !== fileVersion) throw new SessionHistoryPageError(409, "History changed; refresh the conversation");
      if (pendingModel) result.context.model = { provider: pendingModel.provider, modelId: pendingModel.modelId };
      if (result.info) result.info.id = id;
      const inline = includeWorkflow ? readInlineWorkflowState(id) : null;
      finalSignature = [...baseSignature, inline?.signature ?? ""].join(":");
      const persistedPromptIds = commandStore
        ? [...(result.persistedPromptIds ?? []), ...await commandStore.queryCompletedSlashPromptIds(id)] : undefined;
      const response = serializeSessionResponse(
        { sessionId: id, filePath: path, tree: [], ...result, persistedPromptIds, ...(inline && inlineWorkflowFields(inline)) },
        sessionResponseEtag(id, finalSignature, projection),
      );
      if (page?.deferPayloads) response.timingPromptIds = chatTimingPromptIds(result.context.messages);
      return response;
    });
    cached = { signature, lastAccessedAt: Date.now(), byteLength: 0, promise };
    const owned = cached;
    cache.set(ownKey, owned);
    pruneSessionResponseCache(cache);
    void promise.then(result => {
      if (cache.get(ownKey) !== owned) return;
      owned.signature = finalSignature;
      owned.byteLength = result.byteLength;
      if (prefetch) {
        cache.delete(ownKey);
        if (cache.get(cacheKey)?.signature !== finalSignature) cache.set(cacheKey, owned);
      }
      pruneSessionResponseCache(cache);
    }, () => { if (cache.get(ownKey) === owned) cache.delete(ownKey); });
  }
  cached.lastAccessedAt = Date.now();
  return cached.promise;
}
