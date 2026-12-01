"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { chatHistoryUrl, isSessionChatHistory, readChatHistorySnapshot, type SessionData } from "@/lib/chat-history-client";
import type { ModelChangeNotice } from "@/lib/model-change-notices";
import type { SessionHistoryPage, SessionTimelineEntry } from "@/lib/session-read-repository";
import type { AgentMessage } from "@/lib/types";
import { chatTimingPromptIds } from "./session-state-client";

interface Rows {
  messages: AgentMessage[];
  entryIds: string[];
  modelChanges: ModelChangeNotice[];
}

interface HistoryWindow {
  rows: Rows;
  page: SessionHistoryPage;
  scope: string;
  anchored: boolean;
}

interface Options extends Rows {
  sessionId?: string;
  data: SessionData | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  visible: boolean;
  preserveViewport(): void;
  reloadTail(): Promise<unknown>;
  onTimingIds(ids: string[] | null): void;
}

const SCROLL_THRESHOLD = 600;

export function mergeChatHistoryRows(first: Rows, second: Rows): Rows {
  const messages: AgentMessage[] = [];
  const entryIds: string[] = [];
  const indices = new Map<string | AgentMessage, number>();
  const prompts = new Map<string, number>();
  for (const source of [first, second]) {
    for (let i = 0; i < source.messages.length; i++) {
      const message = source.messages[i];
      const id = source.entryIds[i] ?? "";
      const promptId = message.role === "user" ? message.clientPromptId : undefined;
      const samePrompt = promptId ? prompts.get(promptId) : undefined;
      const pendingMatch = samePrompt !== undefined && (!id || !entryIds[samePrompt]) ? samePrompt : undefined;
      const previous = indices.get(id || message) ?? pendingMatch;
      const position = previous ?? messages.length;
      if (previous === undefined || id || !entryIds[previous]) {
        messages[position] = message;
        entryIds[position] = id;
      }
      if (id || !promptId) indices.set(id || message, position);
      if (promptId) prompts.set(promptId, position);
    }
  }
  const notices = new Map(first.modelChanges.map(notice => [notice.id, notice]));
  for (const notice of second.modelChanges) notices.set(notice.id, notice);
  return { messages, entryIds, modelChanges: [...notices.values()] };
}

export function usePagedChatHistory(options: Options) {
  const { sessionId, data, visible, scrollContainer, messages, entryIds, modelChanges, onTimingIds } = options;
  const scope = sessionId && data?.historyPage ? JSON.stringify([sessionId, data.leafId, data.historyPage.contextVersion]) : "";
  const [window, setWindow] = useState<HistoryWindow | null>(null);
  const [loading, setLoading] = useState<"older" | "newer" | "around" | null>(null);
  const [fullTimeline, setFullTimeline] = useState<{ scope: string; entries: SessionTimelineEntry[] } | null>(null);
  const pageRequest = useRef<AbortController | null>(null);
  const timelineRequest = useRef<AbortController | null>(null);
  const selectedWindow = window?.scope === scope ? window : null;
  const page = selectedWindow?.page ?? data?.historyPage;
  const rows = useMemo(() => {
    const base = { messages, entryIds, modelChanges };
    if (!selectedWindow) return base;
    return selectedWindow.anchored ? selectedWindow.rows : mergeChatHistoryRows(selectedWindow.rows, base);
  }, [selectedWindow, messages, entryIds, modelChanges]);
  const latest = useRef({ options, scope, page, rows, selectedWindow, fullTimeline });
  latest.current = { options, scope, page, rows, selectedWindow, fullTimeline };

  useEffect(() => {
    setLoading(null);
    onTimingIds(null);
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = null;
      timelineRequest.current?.abort();
      timelineRequest.current = null;
    };
  }, [scope, onTimingIds]);

  const loadPage = useCallback(async (direction: "older" | "newer" | "around", entryId?: string): Promise<boolean> => {
    const current = latest.current;
    const { sessionId, data } = current.options;
    if (!sessionId || !current.scope || !current.page) return false;
    if (direction !== "around" && pageRequest.current) return false;
    const cursor = direction === "around" ? undefined : current.page[direction];
    if (direction !== "around" && !cursor || direction === "around" && !entryId) return false;
    pageRequest.current?.abort();
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoading(direction);
    try {
      const query = direction === "around" ? { around: entryId, leafId: data?.leafId }
        : direction === "older" ? { older: cursor ?? undefined } : { newer: cursor ?? undefined };
      const response = await fetch(chatHistoryUrl(sessionId, query), { signal: controller.signal });
      if (controller.signal.aborted || latest.current.scope !== current.scope) return false;
      if (response.status === 409) {
        setWindow(null);
        await current.options.reloadTail();
        return false;
      }
      if (!response.ok) return false;
      const next = (await readChatHistorySnapshot(response, controller.signal)).data;
      if (controller.signal.aborted || latest.current.scope !== current.scope || !next.historyPage || !isSessionChatHistory(next, sessionId)) return false;
      if (direction !== "around" && next.historyPage.contextVersion !== current.page.contextVersion) return false;
      const incoming: Rows = { messages: next.context.messages, entryIds: next.context.entryIds, modelChanges: next.context.modelChanges ?? [] };
      const wasAnchored = Boolean(current.selectedWindow?.anchored);
      const reachesTail = direction !== "older" && next.historyPage.isTail && !next.historyPage.newer;
      const anchored = (direction === "around" || wasAnchored) && !reachesTail;
      let merged = incoming;
      if (direction !== "around") {
        current.options.preserveViewport();
        // The saved tail and its live updates are owned by the session hook.
        // Keep only added historical rows when extending that tail.
        const existing = wasAnchored ? latest.current.rows : current.selectedWindow?.rows;
        if (existing) merged = direction === "older" ? mergeChatHistoryRows(incoming, existing) : mergeChatHistoryRows(existing, incoming);
      }
      setWindow({
        scope: current.scope, anchored, rows: merged,
        page: {
          ...next.historyPage,
          older: direction === "newer" ? current.page.older : next.historyPage.older,
          leadingAssistantEntryId: direction === "newer" ? current.page.leadingAssistantEntryId : next.historyPage.leadingAssistantEntryId,
          newer: direction === "older" ? current.page.newer : next.historyPage.newer,
          isTail: direction === "older" ? current.page.isTail : next.historyPage.isTail,
        },
      });
      current.options.onTimingIds(chatTimingPromptIds(incoming.messages));
      return true;
    } catch {
      return false;
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoading(null);
      }
    }
  }, []);

  const jumpToEntry = useCallback((entryId: string) => {
    return latest.current.rows.entryIds.includes(entryId) ? Promise.resolve(true) : loadPage("around", entryId);
  }, [loadPage]);

  const jumpToLatest = useCallback(async () => {
    pageRequest.current?.abort();
    const wasAnchored = latest.current.selectedWindow?.anchored;
    setWindow(null);
    latest.current.options.onTimingIds(null);
    if (wasAnchored) await latest.current.options.reloadTail();
  }, []);

  const loadTimeline = useCallback(async () => {
    const current = latest.current;
    const { sessionId, data } = current.options;
    if (!sessionId || !scope || current.scope !== scope || data?.timelineComplete || current.fullTimeline?.scope === scope || timelineRequest.current) return;
    const controller = new AbortController();
    timelineRequest.current = controller;
    const query = new URLSearchParams({ view: "timeline" });
    if (data?.leafId) query.set("leafId", data.leafId);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?${query}`, { signal: controller.signal });
      if (!response.ok) return;
      const body = await response.json() as { timeline?: SessionTimelineEntry[] };
      if (!controller.signal.aborted && latest.current.scope === current.scope && Array.isArray(body.timeline)) {
        setFullTimeline({ scope: current.scope, entries: body.timeline });
      }
    } catch { /* The visible timeline remains usable on a failed metadata read. */ }
    finally { if (timelineRequest.current === controller) timelineRequest.current = null; }
  }, [scope]);

  useEffect(() => {
    const viewport = scrollContainer.current;
    if (!visible || !viewport || !scope) return;
    let previous = viewport.scrollTop;
    const nearTop = () => viewport.scrollTop < SCROLL_THRESHOLD;
    const nearBottom = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < SCROLL_THRESHOLD;
    const onScroll = () => {
      const top = viewport.scrollTop;
      if (top < previous && nearTop()) void loadPage("older");
      else if (top > previous && nearBottom()) void loadPage("newer");
      previous = top;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && nearTop()) void loadPage("older");
      if (event.deltaY > 0 && nearBottom()) void loadPage("newer");
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    viewport.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", onScroll);
      viewport.removeEventListener("wheel", onWheel);
    };
  }, [visible, scrollContainer, scope, loadPage]);

  return {
    ...rows, page, loadingOlder: loading === "older", loadingNewer: loading === "newer",
    timeline: fullTimeline?.scope === scope ? fullTimeline.entries : data?.timeline,
    anchored: Boolean(selectedWindow?.anchored), loadTimeline, jumpToEntry, jumpToLatest,
  };
}
