"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/hooks/useI18n";
import { withReplyText, type ReplyText } from "@/lib/session-index/reply-text";
import { discardDeferredPayload, loadDeferredPayload } from "@/lib/session-payload-client";
import type { AgentMessage, AssistantMessage } from "@/lib/types";

/** This component is keyed by session and entry. A late read cannot fill a
 * recycled row. Do not load overscan rows or expose copy on a preview. */
export function VisibleReply({ sessionId, entryId, message, render }: {
  sessionId: string; entryId: string; message: AssistantMessage;
  render(message: AgentMessage): ReactNode;
}) {
  const { t } = useI18n();
  const marker = useRef<HTMLDivElement>(null);
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ result?: ReplyText }>();
  useEffect(() => {
    let live = true;
    let reader: IntersectionObserver | undefined;
    const load = () => {
      reader?.disconnect();
      if (!live) return;
      void loadDeferredPayload(sessionId, entryId, "assistantText").then(result => {
        if (live) set({ result });
      }, () => { if (live) set({}); });
    };
    if (attempt || !marker.current || typeof IntersectionObserver !== "function") load();
    else {
      reader = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) load();
      });
      reader.observe(marker.current);
    }
    return () => { live = false; reader?.disconnect(); };
  }, [attempt, entryId, sessionId]);
  const full = useMemo(() => state?.result && withReplyText(message, state.result), [message, state]);
  if (full) return render(full);
  return <div ref={marker} className="message-deferred-reply" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", paddingBlock: 10, color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>
    {!state ? <span role="status">{t("chat.loadingLongMessage")}</span> : <>
      <span role="alert">{t("chat.longReplyUnavailable")}</span>
      <button type="button" className="message-user-expand" style={{ width: "fit-content", margin: 0 }} onClick={() => {
        if (state.result) discardDeferredPayload(state.result);
        set(undefined);
        retry(n => n + 1);
      }}>
        {t("chat.retryMessage")}
      </button>
    </>}
  </div>;
}
