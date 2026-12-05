import type { AgentMessage, SessionInfo } from "./types";
import { chatHistoryUrl, isSessionChatHistory, readChatHistorySnapshot, type ChatHistorySnapshot, type SessionData } from "./chat-history-client";

const PREFETCH_TTL_MS = 30_000;
const MAX_PREFETCH_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_RECENT_SESSION_COUNT = 40;
const MAX_RECENT_SESSION_BYTES = 24 * 1024 * 1024;
const RECENT_REVALIDATION_DELAY_MS = 5_000;

type PrefetchKind = "hover" | "interactive" | "completion";

interface PrefetchEntry {
  sessionId: string;
  modified: string;
  requestedModified: string;
  createdAt: number;
  lastAccessedAt: number;
  byteLength: number;
  settled: boolean;
  cancelOnLeave: boolean;
  kind: PrefetchKind;
  controller: AbortController;
  promise: Promise<ChatHistorySnapshot | null>;
  snapshot?: ChatHistorySnapshot;
  expiryTimer?: number;
}

const prefetchedSessions = new Map<string, PrefetchEntry>();
let activePrefetch: PrefetchEntry | null = null;
let completionPrefetch: PrefetchEntry | null = null;
const completedHistoryQueue = new Set<string>();
const mountedHistoryReaders = new Map<string, number>();
let cachedPrefetchBytes = 0;
export interface SessionSwitchView {
  data: SessionData | null;
  leafId: string | null;
  messages: AgentMessage[];
  entryIds: string[];
  streamingMessage: Partial<AgentMessage> | null;
}

interface RecentSession {
  snapshot: ChatHistorySnapshot | null;
  view?: SessionSwitchView;
  byteLength: number;
  checkedAt: number | null;
  modified?: string;
  awaitingCompletedHistory?: boolean;
}

const recentSessions = new Map<string, RecentSession>();
let recentSessionBytes = 0;

function removePrefetch(entry: PrefetchEntry, abort = false): void {
  if (prefetchedSessions.get(entry.sessionId) !== entry) return;
  prefetchedSessions.delete(entry.sessionId);
  if (entry.expiryTimer !== undefined) window.clearTimeout(entry.expiryTimer);
  cachedPrefetchBytes = Math.max(0, cachedPrefetchBytes - entry.byteLength);
  if (abort && !entry.settled) entry.controller.abort();
  if (activePrefetch === entry) activePrefetch = null;
}

function prunePrefetchedSessions(now = Date.now()): void {
  for (const entry of prefetchedSessions.values()) {
    if (now - entry.createdAt >= PREFETCH_TTL_MS) removePrefetch(entry, true);
  }
  while (cachedPrefetchBytes > MAX_PREFETCH_CACHE_BYTES) {
    let oldest: PrefetchEntry | null = null;
    for (const candidate of prefetchedSessions) {
      const entry = candidate[1];
      if (!entry.settled || entry.byteLength === 0) continue;
      if (!oldest || entry.lastAccessedAt < oldest.lastAccessedAt) oldest = entry;
    }
    if (!oldest) break;
    removePrefetch(oldest);
  }
}

function createPrefetch(
  session: Pick<SessionInfo, "id" | "modified">,
  cancelOnLeave: boolean,
  kind: PrefetchKind,
): PrefetchEntry {
  if (kind !== "completion" && activePrefetch && activePrefetch.sessionId !== session.id) {
    removePrefetch(activePrefetch, true);
  }
  const createdAt = Date.now();
  const controller = new AbortController();
  const retained = recentSessions.get(session.id)?.snapshot;
  const entry: PrefetchEntry = {
    sessionId: session.id,
    modified: session.modified,
    requestedModified: session.modified,
    createdAt,
    lastAccessedAt: createdAt,
    byteLength: 0,
    settled: false,
    cancelOnLeave,
    kind,
    controller,
    promise: Promise.resolve(null),
  };
  entry.promise = fetch(chatHistoryUrl(session.id, { priority: kind === "hover" ? "prefetch" : undefined }), {
    signal: controller.signal,
    ...(retained?.etag ? { cache: "no-store", headers: { "If-None-Match": retained.etag } } : {}),
  })
      .then(async (response) => {
        const snapshot = response.status === 304 ? retained : response.ok ? await readChatHistorySnapshot(response, controller.signal) : null;
        if (controller.signal.aborted || !snapshot || !isSessionChatHistory(snapshot.data, session.id)) return null;
        entry.byteLength = snapshot === retained ? 0 : snapshot.byteLength;
        cachedPrefetchBytes += entry.byteLength;
        entry.snapshot = snapshot;
        // The sidebar may lag behind this response. Keep both versions until
        // the sidebar publishes a different one.
        if (typeof snapshot.data.info?.modified === "string") entry.modified = snapshot.data.info.modified;
        return snapshot;
      })
      .catch(() => null)
      .finally(() => {
        entry.settled = true;
        if (activePrefetch === entry) activePrefetch = null;
        prunePrefetchedSessions();
      });
  prunePrefetchedSessions(createdAt);
  prefetchedSessions.set(session.id, entry);
  if (kind !== "completion") activePrefetch = entry;
  void entry.promise.then((data) => {
    if (!data) removePrefetch(entry);
  });
  entry.expiryTimer = window.setTimeout(() => {
    removePrefetch(entry, true);
  }, PREFETCH_TTL_MS);
  return entry;
}

export function prefetchSession(
  session: Pick<SessionInfo, "id" | "modified">,
  options: { keepOnMouseLeave?: boolean } = {},
): void {
  prunePrefetchedSessions();
  if (recentSessions.has(session.id)) return;
  if (
    activePrefetch
    && activePrefetch.sessionId !== session.id
    && !activePrefetch.cancelOnLeave
    && !options.keepOnMouseLeave
  ) {
    return;
  }
  const existing = prefetchedSessions.get(session.id);
  if (existing && matchesVersion(existing, session.modified) && Date.now() - existing.createdAt < PREFETCH_TTL_MS) {
    existing.lastAccessedAt = Date.now();
    if (options.keepOnMouseLeave) existing.cancelOnLeave = false;
    return;
  }
  if (existing) removePrefetch(existing, true);
  void createPrefetch(session, !options.keepOnMouseLeave, "hover").promise;
}

export function cancelSessionPrefetch(sessionId: string): void {
  const entry = prefetchedSessions.get(sessionId);
  if (entry?.cancelOnLeave) removePrefetch(entry, true);
}

export function cancelPendingSessionPrefetch(sessionId: string): void {
  const entry = prefetchedSessions.get(sessionId);
  if (entry && !entry.settled && entry.kind !== "completion") removePrefetch(entry, true);
}

function matchesVersion(entry: PrefetchEntry, modified: string): boolean {
  return entry.modified === modified || entry.requestedModified === modified;
}

export function takePrefetchedSession(
  session: Pick<SessionInfo, "id" | "modified">,
  options: { revalidate?: boolean } = {},
): Promise<ChatHistorySnapshot | null> {
  prunePrefetchedSessions();
  const recent = recentSessions.get(session.id);
  const revalidate = options.revalidate || recent?.awaitingCompletedHistory || Boolean(recent?.view) || recent?.snapshot?.etag === null;
  if (recent) {
    recentSessions.delete(session.id);
    recentSessions.set(session.id, recent);
    if (!revalidate && recent.snapshot?.etag && recent.checkedAt !== null
      && (recent.modified === session.modified || recent.snapshot.data.info?.modified === session.modified)
      && Date.now() - recent.checkedAt < RECENT_REVALIDATION_DELAY_MS) {
      return Promise.resolve(recent.snapshot);
    }
  }
  const entry = prefetchedSessions.get(session.id);
  if (entry?.kind === "completion" && !options.revalidate) return entry.promise;
  if (!revalidate && entry && !entry.settled && entry.kind === "interactive" && matchesVersion(entry, session.modified)) return entry.promise;
  if (!revalidate && entry?.settled && entry.snapshot?.etag && matchesVersion(entry, session.modified)) {
    entry.lastAccessedAt = Date.now();
    return Promise.resolve(entry.snapshot);
  }
  // Use the interactive channel for unfinished hover reads and live history.
  if (entry) removePrefetch(entry, true);
  return createPrefetch(session, false, "interactive").promise;
}

/**
 * Returns a completed, version-matched switch snapshot without scheduling any
 * asynchronous work. This lets the newly mounted chat render its first frame
 * from the pointer/hover prefetch instead of flashing a full loading screen.
 */
export function peekPrefetchedSession(
  session: Pick<SessionInfo, "id" | "modified">,
): SessionData | null {
  const entry = prefetchedSessions.get(session.id);
  if (
    !entry
    || !entry.settled
    || !entry.snapshot
    || !matchesVersion(entry, session.modified)
    || Date.now() - entry.createdAt >= PREFETCH_TTL_MS
  ) {
    return null;
  }
  return entry.snapshot.data;
}

export function invalidatePrefetchedSession(sessionId: string): void {
  const entry = prefetchedSessions.get(sessionId);
  if (entry) removePrefetch(entry, true);
}

export function peekSessionHistory(session: Pick<SessionInfo, "id" | "modified">): SessionData | null {
  const recent = recentSessions.get(session.id);
  if (recent?.awaitingCompletedHistory) return null;
  return recent?.snapshot?.data ?? peekPrefetchedSession(session);
}

export function peekSessionSwitchView(sessionId: string): SessionSwitchView | undefined {
  const recent = recentSessions.get(sessionId);
  return recent?.awaitingCompletedHistory ? undefined : recent?.view;
}

export function trackMountedSessionHistory(sessionId: string): () => void {
  mountedHistoryReaders.set(sessionId, (mountedHistoryReaders.get(sessionId) ?? 0) + 1);
  return () => {
    const readers = mountedHistoryReaders.get(sessionId) ?? 0;
    if (readers <= 1) mountedHistoryReaders.delete(sessionId);
    else mountedHistoryReaders.set(sessionId, readers - 1);
  };
}

export function refreshCompletedSessionHistory(sessionId: string): void {
  // The mounted chat already reconciles its own live stream on completion.
  if (mountedHistoryReaders.has(sessionId)) return;
  const prefetched = prefetchedSessions.get(sessionId)?.snapshot;
  if (prefetched && !recentSessions.has(sessionId)) retainSessionHistory(sessionId, prefetched);
  invalidatePrefetchedSession(sessionId);
  const recent = recentSessions.get(sessionId);
  if (!recent) return;
  recent.awaitingCompletedHistory = true;
  recent.checkedAt = null;
  completedHistoryQueue.add(sessionId);
  preloadNextCompletedHistory();
}

function preloadNextCompletedHistory(): void {
  if (completionPrefetch) return;
  for (const id of completedHistoryQueue) {
    completedHistoryQueue.delete(id);
    const recent = recentSessions.get(id);
    if (!recent?.awaitingCompletedHistory || mountedHistoryReaders.has(id) || prefetchedSessions.has(id)) continue;
    // Keep one background history read in flight. Clicking the session can
    // share this request, and an unrelated interactive switch has its own slot.
    const modified = recent.modified ?? recent.snapshot?.data.info?.modified ?? "";
    const request = createPrefetch({ id, modified }, false, "completion");
    completionPrefetch = request;
    void request.promise.then(snapshot => {
      if (snapshot && prefetchedSessions.get(id) === request) retainSessionHistory(id, snapshot);
    }).finally(() => {
      completionPrefetch = null;
      preloadNextCompletedHistory();
    });
    return;
  }
}

function removeRecentSession(sessionId: string): void {
  const entry = recentSessions.get(sessionId);
  if (!entry) return;
  recentSessions.delete(sessionId);
  completedHistoryQueue.delete(sessionId);
  recentSessionBytes -= entry.byteLength;
}

export function retainSessionHistory(sessionId: string, snapshot: ChatHistorySnapshot): void {
  const prefetch = prefetchedSessions.get(sessionId);
  const previous = recentSessions.get(sessionId);
  const completed = prefetch?.snapshot === snapshot ? prefetch : undefined;
  if (completed) removePrefetch(completed);
  retainRecentSession(sessionId, {
    snapshot,
    byteLength: snapshot.byteLength,
    checkedAt: completed?.createdAt ?? (previous?.snapshot === snapshot ? previous.checkedAt : Date.now()),
    modified: completed?.requestedModified ?? (previous?.snapshot === snapshot ? previous.modified : snapshot.data.info?.modified),
  });
}

export function retainSessionSwitchView(sessionId: string, view: SessionSwitchView): void {
  const previous = recentSessions.get(sessionId);
  if (previous?.awaitingCompletedHistory) return;
  const snapshot = previous?.snapshot ?? null;
  // A branch change or deletion can invalidate the base while the view is still mounted.
  if ((snapshot?.data ?? null) !== view.data || (view.data?.leafId ?? null) !== view.leafId) return;
  const saved = snapshot?.data.context.messages ?? [];
  const savedIds = snapshot?.data.context.entryIds ?? [];
  const additionalMessages = view.messages.filter((message, index) => message !== saved[index]);
  if (!view.streamingMessage && view.messages.length === saved.length && !additionalMessages.length
    && view.entryIds.length === savedIds.length && view.entryIds.every((id, index) => id === savedIds[index])) {
    if (snapshot && previous) retainRecentSession(sessionId, { ...previous, view: undefined, byteLength: snapshot.byteLength });
    else removeRecentSession(sessionId);
    return;
  }
  // The view shares its existing messages with the retained HTTP snapshot.
  const additionalBytes = new Blob([JSON.stringify([additionalMessages, view.streamingMessage])]).size
    + (view.messages.length + view.entryIds.length) * 8;
  const byteLength = (snapshot?.byteLength ?? 0) + additionalBytes;
  if (byteLength <= MAX_RECENT_SESSION_BYTES) {
    retainRecentSession(sessionId, { ...previous, snapshot, view, byteLength, checkedAt: null });
  }
}

function retainRecentSession(sessionId: string, entry: RecentSession): void {
  removeRecentSession(sessionId);
  if (entry.byteLength > MAX_RECENT_SESSION_BYTES) return;
  recentSessions.set(sessionId, entry);
  recentSessionBytes += entry.byteLength;
  while (recentSessions.size > MAX_RECENT_SESSION_COUNT || recentSessionBytes > MAX_RECENT_SESSION_BYTES) {
    removeRecentSession(recentSessions.keys().next().value!);
  }
}

export const SESSION_HISTORY_CHANGED_EVENT = "piora:session-history-changed";

export function notifySessionHistoryChanged(sessionId: string): void {
  if (typeof window !== "undefined" && typeof window.CustomEvent === "function" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new window.CustomEvent(SESSION_HISTORY_CHANGED_EVENT, { detail: sessionId }));
  }
}

export function forgetSessionHistory(sessionId: string): void {
  notifySessionHistoryChanged(sessionId);
  invalidatePrefetchedSession(sessionId);
  removeRecentSession(sessionId);
}
