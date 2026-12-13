"use client";

import { useEffect, useMemo, useState } from "react";
import { startsChatTurn } from "@/lib/chat-history";
import { chatHistoryUrl, isSessionChatHistory, readChatHistorySnapshot } from "@/lib/chat-history-client";
import type { SessionTimelineEntry } from "@/lib/session-read-repository";
import type { AgentMessage, TextContent } from "@/lib/types";

interface Props {
  messages: AgentMessage[];
  entryIds: string[];
  sessionId?: string;
  leafId?: string | null;
  timeline?: SessionTimelineEntry[];
  loadTimeline?: () => Promise<void>;
}

interface TurnPage {
  turn: AgentMessage[];
  newer: string | null;
  version: string;
}

interface Selection {
  key: string;
  sessionId?: string;
  leafId?: string | null;
  previous?: TurnPage;
}

function preview(message: AgentMessage) {
  if (message.role !== "user") return "";
  const content = message.content;
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.find((block): block is TextContent => block?.type === "text" && typeof block.text === "string")?.text : "";
  return (text ?? "").slice(0, 240).replace(/\s+/g, " ").trim();
}

export function localTurns(messages: AgentMessage[], entryIds: string[]) {
  const starts = new Map<string, number>();
  const anchors: { key: string; label: string }[] = [];
  messages.forEach((message, index) => {
    if (!startsChatTurn(message)) return;
    const prompt = message.role === "user" ? message.clientPromptId : undefined;
    const key = entryIds[index] || (prompt ? `prompt:${prompt}` : `local:${index}`);
    starts.set(key, index);
    anchors.push({ key, label: preview(message) });
  });
  return { starts, anchors };
}

export function indexFlowTurns({ starts, anchors }: ReturnType<typeof localTurns>, timeline: SessionTimelineEntry[] = []) {
  // A bounded tail can start in the middle of an unusually long turn.
  const latest = anchors.at(-1)?.key ?? timeline.at(-1)?.entryId;
  const options = anchors.slice(0, -1).reverse();
  for (let i = timeline.length - 1; i >= 0; i--) {
    const row = timeline[i];
    if (row.entryId !== latest && !starts.has(row.entryId)) options.push({ key: row.entryId, label: row.preview });
  }
  // Let a long clipped turn be inspected from its first page without replacing
  // the live tail or automatically fetching every page of the conversation.
  const clipped = latest !== undefined && !starts.has(latest);
  if (clipped) options.unshift({ key: latest, label: timeline?.at(-1)?.preview ?? "" });
  return { latest, options, clipped };
}

function sliceTurn(rows: AgentMessage[], start: number, continuation = false) {
  let end = start + (continuation ? 0 : 1);
  while (end < rows.length && !startsChatTurn(rows[end])) end++;
  return rows.slice(start, end);
}

// Keep historical reads independent from the chat's scroll position and active branch.
export async function readFlowTurn(sessionId: string, key: string, leafId: Props["leafId"], signal: AbortSignal, previous?: TurnPage): Promise<TurnPage> {
  const query = previous?.newer ? { newer: previous.newer } : { around: key, leafId };
  const response = await fetch(chatHistoryUrl(sessionId, query), { signal });
  if (!response.ok) throw new Error("History unavailable");
  const { data } = await readChatHistorySnapshot(response, signal);
  const page = data.historyPage;
  if (!page || !isSessionChatHistory(data, sessionId) || (leafId && data.leafId !== leafId)
    || (previous && (page.contextVersion !== previous.version || page.newer === previous.newer))) {
    throw new Error("History changed");
  }
  const { messages, entryIds } = data.context;
  const start = previous ? 0 : entryIds.indexOf(key);
  if (start < 0 || (!previous && (!messages[start] || !startsChatTurn(messages[start])))) throw new Error("Missing turn");
  const part = sliceTurn(messages, start, Boolean(previous));
  return {
    turn: previous ? [...previous.turn, ...part] : part,
    newer: start + part.length === messages.length ? page.newer : null,
    version: page.contextVersion,
  };
}

export function useFlowTurn({ messages, entryIds, sessionId, leafId, timeline, loadTimeline }: Props) {
  const [choice, setChoice] = useState<Selection | null>(null);
  const [read, setRead] = useState<{ choice: Selection; leafId?: string | null; page?: TurnPage } | null>(null);
  useEffect(() => { void loadTimeline?.(); }, [loadTimeline]);

  const local = useMemo(() => localTurns(messages, entryIds), [messages, entryIds]);
  // Live tool output updates the array frequently. Keep the full timeline stable until a turn changes.
  const [index, setIndex] = useState(local);
  const changed = index.anchors.length !== local.anchors.length || index.anchors.some(({ key, label }, i) =>
    local.anchors[i].key !== key || local.anchors[i].label !== label);
  if (changed) setIndex(local);
  const { latest, options, clipped } = useMemo(() => indexFlowTurns(index, timeline), [index, timeline]);
  const selected = useMemo(() => choice && choice.sessionId === sessionId && options.some(option => option.key === choice.key)
    ? choice.key : "", [choice, sessionId, options]);
  if (choice && !selected && !changed) setChoice(null);
  const start = selected ? local.starts.get(selected) : local.starts.get(latest ?? "") ?? 0;
  const remote = start === undefined;
  const previous = choice?.leafId === leafId ? choice?.previous : undefined;
  useEffect(() => {
    if (!remote || !sessionId || !choice) return;
    const controller = new AbortController();
    void readFlowTurn(sessionId, selected, leafId, controller.signal, previous).then(
      page => { if (!controller.signal.aborted) setRead({ choice, leafId, page }); },
      () => { if (!controller.signal.aborted) setRead({ choice, leafId }); },
    );
    return () => controller.abort();
  }, [remote, sessionId, choice, selected, leafId, previous]);

  const result = remote && read?.choice === choice && read.leafId === leafId ? read : null;
  const page = result?.page ?? previous;
  const turn = useMemo(() => start === undefined ? page?.turn ?? [] : sliceTurn(messages, start), [start, messages, page]);
  return {
    options, selected, turn, clipped,
    select: (key: string) => setChoice(key ? { sessionId, leafId, key } : null),
    loading: remote && !!sessionId && !result,
    failed: remote && (!sessionId || Boolean(result && !result.page)),
    more: result?.page?.newer ? () => setChoice({ sessionId, leafId, key: selected, previous: page }) : undefined,
  };
}
