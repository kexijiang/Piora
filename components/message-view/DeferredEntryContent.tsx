"use client";

import { useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { loadDeferredPayload } from "@/lib/session-payload-client";
import { needsReplyText } from "@/lib/session-index/reply-text";
import { VisibleReply } from "./VisibleReply";
import type { AgentMessage } from "@/lib/types";

function restoreAssistantText(message: AgentMessage, full: AgentMessage): AgentMessage {
  if (message.role !== "assistant" || !message.deferredAssistantBlocks) return full;
  if (full.role !== "assistant") return message;
  return {
    ...message,
    content: message.content.map(block => {
      if (block.type !== "text" || block.deferredTextIndex === undefined) return block;
      const original = full.content[block.deferredTextIndex];
      return original?.type === "text" ? { ...original, deferredTextIndex: block.deferredTextIndex } : block;
    }),
  };
}

export function DeferredEntryContent({ sessionId, message, autoRead, render }: {
  autoRead?: boolean; sessionId?: string; message: AgentMessage; render(message: AgentMessage): ReactNode;
}) {
  const { t } = useI18n();
  const sectionNeedsText = message.role !== "assistant" || !message.deferredAssistantBlocks
    || message.content.some(block => block.type === "text" && block.deferredTextIndex !== undefined);
  const entryId = message.role !== "user" && message.deferredContent && sectionNeedsText ? message.deferredEntryId : undefined;
  const key = sessionId && entryId ? JSON.stringify([sessionId, entryId]) : null;
  const [state, setState] = useState<{ key: string; message?: AgentMessage; loading?: boolean; error?: string } | null>(null);
  if (!key || !entryId || !sessionId) return render(message);
  if (autoRead && message.role === "assistant" && needsReplyText(message)) {
    return <VisibleReply key={key} sessionId={sessionId} entryId={entryId} message={message} render={render} />;
  }
  const active = state?.key === key ? state : null;
  const toggle = () => {
    if (active?.message) { setState(null); return; }
    setState({ key, loading: true });
    void loadDeferredPayload(sessionId, entryId, "message").then(result => {
      setState(current => current?.key === key ? { key, message: result.message } : current);
    }).catch(error => {
      setState(current => current?.key === key ? { key, error: error instanceof Error ? error.message : String(error) } : current);
    });
  };
  return <>
    {render(active?.message ? restoreAssistantText(message, active.message) : message)}
    <button type="button" className="message-user-expand" disabled={active?.loading} aria-expanded={Boolean(active?.message)} onClick={toggle}>
      {t(active?.loading ? "chat.loadingLongMessage" : active?.message ? "chat.collapseFullContent" : "chat.expandFullContent")}
    </button>
    {active?.error ? <span role="alert">{active.error}</span> : null}
  </>;
}
