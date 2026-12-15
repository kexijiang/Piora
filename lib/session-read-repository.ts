import { getCurrentSystemPrompt, type SystemMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { fileRevision } from "./jsonl-file-index";
import { stat } from "node:fs/promises";
import { readInWorker } from "./read-worker";
import { sessionIndexLocation } from "./session-index/location";
import { buildLiveSessionPage, buildLiveSessionTimeline } from "./session-index/live-page";
import { historyDeferredContent } from "./session-index/payload-projection";
import { buildSessionContext, entryToUiMessage } from "./session-reader";
import { isDeletedUserMessage, persistedMessagePromptIds } from "./session-message-delete";
import { readLatestSessionSystemPromptBinding, summarizeSessionSystemPromptBinding } from "./session-system-prompt";
import { summarizeSessionStats } from "./session-stats";
import type { SessionStatsInfo } from "./pi-types";
import type { AgentMessage, SessionContext, SessionEntry, SessionHeader } from "./types";
import type { SessionSystemPromptBinding } from "./system-prompt-types";

export const HISTORY_PAGE_BYTES = 256 * 1024;
export const HISTORY_PAGE_TURNS = 40;

export interface SessionHistoryCursor {
  generation: string;
  leafId: string;
  before: string;
}

export interface SessionHistoryPage {
  older: string | null;
  newer: string | null;
  contextVersion: string;
  totalVisibleCount: number;
  isTail: boolean;
  leadingAssistantEntryId?: string;
}

export interface SessionTimelineEntry {
  entryId: string;
  preview: string;
  timestamp?: number;
}

export interface SessionContextUsageSeed {
  tokens: number;
  source: "usage" | "estimate";
}

export interface SessionPageOptions {
  cursor?: SessionHistoryCursor;
  direction?: "older" | "newer";
  leafId?: string;
  around?: string;
  includeCompacted?: boolean;
  sessionId?: string;
  deferThinking?: boolean;
  deferMedia?: boolean;
  deferPayloads?: boolean;
  timeline?: "all" | "page" | "none";
  priority?: "prefetch";
  signal?: AbortSignal;
}

function readHistoryWorker<Result>(operation: string, data: object, signal?: AbortSignal): Promise<Result> {
  return readInWorker<Result>(operation, { ...data, index: sessionIndexLocation() }, signal);
}

type WorkerHistory = {
  leafId: string | null;
  branched?: boolean;
  header: SessionHeader;
  name?: string;
  model: SessionContext["model"];
  thinkingLevel: string;
  modelChanges: SessionContext["modelChanges"];
  promptBinding?: SessionSystemPromptBinding;
  entries: SessionEntry[];
  firstMessage?: string;
  messageCount?: number;
  followsDeletedPrompt?: boolean;
  persistedPromptIds?: string[];
};

type WorkerReadFailure = { stale: true } | { unsupported: true };
type WorkerPage = WorkerReadFailure | { missingAnchor: true } | WorkerHistory & {
  generation: string;
  contextVersion: string;
  before: string | null;
  after: string | null;
  timeline?: SessionTimelineEntry[];
  timelineComplete?: boolean;
  leadingAssistantEntryId?: string;
  totalVisibleCount: number;
  contextUsageSeed: SessionContextUsageSeed | null;
};

export class SessionHistoryPageError extends Error {
  readonly code = "SESSION_HISTORY_PAGE";
  constructor(readonly status: number, message: string) { super(message); }
}

export function isSessionHistoryPageError(error: unknown): error is SessionHistoryPageError {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "SESSION_HISTORY_PAGE"
    && "status" in error && typeof error.status === "number" && "message" in error && typeof error.message === "string");
}

export function encodeHistoryCursor(cursor: SessionHistoryCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function decodeHistoryCursor(text: string | null): SessionHistoryCursor | undefined {
  if (text === null) return undefined;
  if (text.length > 512) throw new SessionHistoryPageError(400, "Invalid history cursor");
  try {
    const value = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    if (typeof value.generation === "string" && /^[a-f0-9]{64}$/.test(value.generation)
      && typeof value.leafId === "string" && value.leafId.length <= 128
      && typeof value.before === "string" && value.before.length <= 128) return value;
  } catch {}
  throw new SessionHistoryPageError(400, "Invalid history cursor");
}

export function readHistoryAnchor(query: URLSearchParams, name: "leafId" | "around"): string | undefined {
  const value = query.get(name);
  if (value !== null && (!value || value.length > 128)) throw new SessionHistoryPageError(400, "Invalid history anchor");
  return value ?? undefined;
}

function previewMessage(message: AgentMessage | undefined): string {
  if (message?.role !== "user") return "";
  const text = typeof message.content === "string" ? message.content
    : Array.isArray(message.content) ? message.content.find(block => block.type === "text")?.text ?? "" : "";
  return text.slice(0, 240);
}

function sessionInfo(header: SessionHeader, name: string | undefined, modified: string, count: number, firstMessage: string, path: string) {
  return { path, id: header.id, cwd: header.cwd ?? "", name, created: header.timestamp, modified, messageCount: count, firstMessage };
}

function cursorFor(generation: string, leafId: string | null, before: string | null) {
  return before && leafId && before.length <= 128 && leafId.length <= 128 ? encodeHistoryCursor({ generation, leafId, before }) : null;
}

async function legacyPage(path: string, modified: string, options: SessionPageOptions) {
  const manager = SessionManager.open(path);
  if (options.deferPayloads) {
    const generation = createHash("sha256").update(fileRevision(await stat(path))).digest("hex");
    return projectLiveSessionPage(manager, path, modified, options, generation);
  }
  const header = manager.getHeader() as SessionHeader | null;
  const leafId = options.cursor?.leafId ?? options.leafId ?? manager.getLeafId();
  const generation = createHash("sha256").update(fileRevision(await stat(path))).digest("hex");
  if (options.cursor && options.cursor.generation !== generation) throw new SessionHistoryPageError(409, "History changed; refresh the conversation");
  const entries = manager.getEntries() as unknown as SessionEntry[];
  if (leafId && !entries.some(entry => entry.id === leafId)) throw new SessionHistoryPageError(404, "History branch not found");
  const full = buildSessionContext(entries, leafId, {
    deferThinking: true, deferToolResultImages: true, includeCompactedMessages: options.includeCompacted !== false,
  });
  const before = options.cursor && full.entryIds.indexOf(options.cursor.before);
  const focus = options.around && full.entryIds.indexOf(options.around);
  if (before === -1 || focus === -1) throw new SessionHistoryPageError(404, "History entry not found");
  let end = before ?? full.entryIds.length;
  if (typeof focus === "number") {
    end = focus + 1;
    while (end < full.messages.length && full.messages[end].role !== "user") end++;
  }
  const pageEnd = end;
  let bytes = 0, turns = 0;
  while (end > 0 && turns < HISTORY_PAGE_TURNS) {
    let start = end - 1;
    while (start > 0 && full.messages[start].role !== "user") start--;
    const size = Buffer.byteLength(JSON.stringify(full.messages.slice(start, end)), "utf8");
    if (turns && bytes + size > HISTORY_PAGE_BYTES) break;
    bytes += size;
    end = start;
    turns++;
  }
  const messages = full.messages.slice(end, pageEnd);
  const entryIds = full.entryIds.slice(end, pageEnd);
  const historyPage: SessionHistoryPage = {
    older: cursorFor(generation, leafId, end > 0 ? entryIds[0] ?? null : null),
    newer: cursorFor(generation, leafId, pageEnd < full.entryIds.length ? entryIds.at(-1) ?? null : null),
    contextVersion: generation, totalVisibleCount: full.entryIds.length, isTail: pageEnd === full.entryIds.length,
  };
  return { leafId, historyPage, branched: true, persistedPromptIds: undefined,
    context: { ...full, messages, entryIds, modelChanges: full.modelChanges?.filter(notice => entryIds.includes(notice.afterEntryId)) },
    info: header ? sessionInfo(header, manager.getSessionName(), modified, messages.length, previewMessage(full.messages.find(message => message.role === "user")), path) : null,
    systemPromptBinding: summarizeSessionSystemPromptBinding(readLatestSessionSystemPromptBinding(entries)),
  };
}

function pageArguments(options: SessionPageOptions) {
  const forwards = options.direction === "newer";
  return {
    leafId: options.cursor?.leafId ?? options.leafId, around: options.around, before: forwards ? undefined : options.cursor?.before,
    newer: forwards ? options.cursor?.before : undefined, generation: options.cursor?.generation, turns: HISTORY_PAGE_TURNS,
    bytes: options.deferPayloads ? HISTORY_PAGE_BYTES - 16 * 1024 : HISTORY_PAGE_BYTES,
    includeCompacted: options.includeCompacted, timeline: options.timeline, sessionId: options.sessionId,
    deferThinking: options.deferThinking ?? true, deferMedia: options.deferMedia, deferPayloads: options.deferPayloads,
    mediaRevision: undefined,
  };
}

export async function readSessionPage(path: string, modified: string, options: SessionPageOptions = {}) {
  const result = await readHistoryWorker<WorkerPage>(
    options.priority === "prefetch" ? "prefetchPage" : "sessionPage", { path, ...pageArguments(options) }, options.signal,
  );
  if ("unsupported" in result) return legacyPage(path, modified, options);
  return projectPage(path, modified, result, options);
}

export function projectLiveSessionPage(
  manager: SessionManager, path: string, modified: string, options: SessionPageOptions, generation?: string,
) {
  const result = buildLiveSessionPage(manager, pageArguments(options), options.signal, generation) as Exclude<WorkerPage, { unsupported: true }>;
  return projectPage(path, modified, result, options);
}

function projectPage(
  path: string, modified: string, result: Exclude<WorkerPage, { unsupported: true }>, options: SessionPageOptions,
) {
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; refresh the conversation");
  if ("missingAnchor" in result) throw new SessionHistoryPageError(404, "History entry not found");
  return {
    ...projectWorkerHistory(path, modified, result, { deferThinking: options.deferThinking }, options.deferPayloads),
    timeline: result.timeline,
    timelineComplete: result.timelineComplete,
    contextUsageSeed: result.contextUsageSeed,
    historyPage: {
      older: cursorFor(result.generation, result.leafId, result.before),
      newer: cursorFor(result.generation, result.leafId, result.after),
      contextVersion: result.contextVersion,
      totalVisibleCount: result.totalVisibleCount,
      isTail: result.after === null,
      leadingAssistantEntryId: result.leadingAssistantEntryId,
    } satisfies SessionHistoryPage,
  };
}

interface TranscriptOptions {
  leafId?: string;
  includeCompacted?: boolean;
  deferThinking?: boolean;
  deferMedia?: boolean;
  receipts?: boolean;
}

export function buildSessionTranscript(manager: SessionManager, path: string, modified: string, options: TranscriptOptions = {}) {
  const leafId = options.leafId ?? manager.getLeafId();
  const rawEntries = manager.getEntries();
  const entries = rawEntries as unknown as SessionEntry[];
  if (options.leafId && !entries.some(entry => entry.id === options.leafId)) throw new SessionHistoryPageError(404, "History branch not found");
  const context = buildSessionContext(entries, leafId, {
    deferThinking: options.deferThinking ?? true, deferToolResultImages: options.deferMedia ?? true,
    includeCompactedMessages: options.includeCompacted !== false,
  });
  const header = manager.getHeader() as SessionHeader | null;
  return {
    context, leafId,
    persistedPromptIds: options.receipts ? persistedMessagePromptIds(rawEntries) : undefined,
    systemPromptBinding: summarizeSessionSystemPromptBinding(readLatestSessionSystemPromptBinding(entries)),
    info: header ? sessionInfo(header, manager.getSessionName(), modified, context.messages.length,
      previewMessage(context.messages.find(message => message.role === "user")), path) : null,
  };
}

export async function readSessionTranscript(path: string, modified: string, options: TranscriptOptions = {}) {
  const result = await readHistoryWorker<WorkerHistory | WorkerReadFailure | { missingAnchor: true }>("sessionTranscript", { path, ...options });
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; refresh the conversation");
  if ("missingAnchor" in result) throw new SessionHistoryPageError(404, "History branch not found");
  if ("unsupported" in result) return buildSessionTranscript(SessionManager.open(path), path, modified, options);
  return projectWorkerHistory(path, modified, result, options);
}

export async function readSessionTimeline(path: string, leafId?: string, signal?: AbortSignal) {
  type TimelineResult = { timeline: SessionTimelineEntry[]; leafId: string | null };
  const result = await readHistoryWorker<TimelineResult | WorkerReadFailure | { missingAnchor: true }>("sessionTimeline", { path, leafId }, signal);
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; refresh the conversation");
  if ("missingAnchor" in result) throw new SessionHistoryPageError(404, "History branch not found");
  if ("unsupported" in result) {
    const live = buildLiveSessionTimeline(SessionManager.open(path), leafId, signal) as TimelineResult | { missingAnchor: true };
    if ("missingAnchor" in live) throw new SessionHistoryPageError(404, "History branch not found");
    return live;
  }
  return result;
}

function projectWorkerHistory(
  path: string, modified: string, result: WorkerHistory, options: TranscriptOptions = {}, normalizedAssistantContent = false,
) {
  const context: SessionContext = {
    messages: [], entryIds: [], modelChanges: result.modelChanges, model: result.model, thinkingLevel: result.thinkingLevel,
  };
  let deletedBoundary = result.followsDeletedPrompt ?? false;
  for (const entry of result.entries) {
    if (isDeletedUserMessage(entry)) {
      deletedBoundary = true;
      continue;
    }
    const message = entryToUiMessage(entry, {
      deferThinking: options.deferThinking ?? true, deferToolResultImages: options.deferMedia ?? true, normalizedAssistantContent,
    });
    if (!message) continue;
    context.messages.push({ ...message, ...historyDeferredContent(entry), ...(deletedBoundary && message.role !== "user" ? { followsDeletedPrompt: true } : {}) });
    context.entryIds.push(entry.id);
    deletedBoundary = false;
  }
  return {
    context, leafId: result.leafId,
    ...(result.branched ? { branched: true } : {}),
    persistedPromptIds: result.persistedPromptIds,
    systemPromptBinding: summarizeSessionSystemPromptBinding(result.promptBinding ?? null),
    info: result.header ? sessionInfo(result.header, result.name, modified, result.messageCount ?? context.messages.length,
      result.firstMessage ?? previewMessage(context.messages.find(message => message.role === "user")), path) : null,
  };
}

export async function querySessionPromptReceipts(path: string, ids: string[], anchors: string[], leafId?: string, signal?: AbortSignal, includeCompacted = false) {
  if (!ids.length && !anchors.length) return { ids: [], activeAnchorIds: [] };
  const load = () => readHistoryWorker<{ ids: string[]; activeAnchorIds: string[] } | { stale: true } | { unsupported: true }>("sessionReceipts", { path, ids, anchors, leafId, includeCompacted }, signal);
  let result = await load();
  if ("stale" in result) result = await load();
  if ("ids" in result) return result;
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; retry the receipt query");
  const manager = SessionManager.open(path);
  const entries = manager.getEntries();
  const matches = new Set(persistedMessagePromptIds(entries));
  const visible = anchors.length ? new Set(buildSessionContext(entries as unknown as SessionEntry[], leafId ?? manager.getLeafId(), { includeCompactedMessages: includeCompacted }).entryIds) : new Set<string>();
  return { ids: ids.filter(id => matches.has(id)), activeAnchorIds: anchors.filter(id => visible.has(id)) };
}

export async function readSessionHistoryEntry(
  path: string, entryId: string, signal?: AbortSignal, operation: "sessionEntry" | "sessionPayload" | "sessionMedia" = "sessionEntry",
): Promise<SessionEntry | undefined> {
  const read = () => readHistoryWorker<{ entry: SessionEntry | null } | { stale: true } | { unsupported: true }>(operation, { path, entryId }, signal);
  let result = await read();
  if ("stale" in result) result = await read();
  if ("entry" in result) return result.entry ?? undefined;
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; retry the entry query");
  if (operation !== "sessionEntry") return undefined;
  return (SessionManager.open(path).getEntries() as unknown as SessionEntry[]).find(entry => entry.id === entryId);
}

export async function readSessionStatistics(path: string, signal?: AbortSignal): Promise<SessionStatsInfo> {
  const read = () => readHistoryWorker<{ stats: SessionStatsInfo } | { stale: true } | { unsupported: true }>("sessionStats", { path }, signal);
  let result = await read();
  if ("stale" in result) result = await read();
  if ("stats" in result) return result.stats;
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; retry the statistics query");
  return summarizeSessionStats(SessionManager.open(path));
}

export async function readSessionPromptBinding(path: string, signal?: AbortSignal): Promise<SessionSystemPromptBinding | null> {
  const read = () => readHistoryWorker<{ binding: SessionSystemPromptBinding | null } | { stale: true } | { unsupported: true }>("sessionPromptBinding", { path }, signal);
  let result = await read();
  if ("stale" in result) result = await read();
  if ("binding" in result) return result.binding;
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; retry the system prompt query");
  return readLatestSessionSystemPromptBinding(SessionManager.open(path).getEntries());
}

/** Replay only the selected branch. Inspecting an idle chat must never start its agent or extensions. */
export async function readRecordedSystemPrompt(path: string, signal?: AbortSignal): Promise<string | null> {
  const read = () => readHistoryWorker<{ messages: SystemMessage[] } | WorkerReadFailure>("sessionSystemMessages", { path }, signal);
  let result = await read();
  if ("stale" in result) result = await read();
  if ("stale" in result) throw new SessionHistoryPageError(409, "History changed; retry the system prompt query");
  const messages = "messages" in result ? result.messages : SessionManager.open(path).getBranch()
    .flatMap(entry => entry.type === "message" && entry.message.role === "system" ? [entry.message] : []);
  return messages.length ? getCurrentSystemPrompt(messages) : null;
}
