"use client";

import { useI18n } from "@/hooks/useI18n";

import { useMemo, useState } from "react";
import type { RoomMessage } from "@/lib/room-types";
import { previewUserContent, shouldCollapseUserContent } from "@/lib/collapsible-content";
import { UserMessageText } from "./UserMessageText";
import styles from "./RoomWorkspace.module.css";

export function CollapsibleUserContent({ message, sessionId, onRetry, retryDisabled }: { message: RoomMessage; sessionId: string; onRetry?: (content: string) => Promise<void>; retryDisabled?: boolean }) {
  const { t } = useI18n();
  const initiallyCollapsed = shouldCollapseUserContent(message.payload);
  const [expanded, setExpanded] = useState(!initiallyCollapsed);
  const [fullContent, setFullContent] = useState(message.payload.truncated ? null : message.content);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const visibleContent = useMemo(
    () => expanded ? (fullContent ?? message.content) : previewUserContent(message.content),
    [expanded, fullContent, message.content],
  );

  const loadFullContent = async (): Promise<string> => {
    if (fullContent !== null) return fullContent;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(message.roomId)}/messages/${encodeURIComponent(message.id)}/content?sessionId=${encodeURIComponent(sessionId)}`, { cache: "no-store" });
      const data = await response.json() as { content?: string; error?: string };
      if (!response.ok || typeof data.content !== "string") throw new Error(data.error ?? `HTTP ${response.status}`);
      setFullContent(data.content);
      return data.content;
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(detail);
      throw reason;
    } finally {
      setLoading(false);
    }
  };

  const toggle = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (message.payload.truncated) {
      try { await loadFullContent(); } catch { return; }
    }
    setExpanded(true);
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(await loadFullContent()); } catch { /* Error is rendered inline. */ }
  };

  return (
    <div className={styles.collapsibleContent}>
      <UserMessageText text={visibleContent} />
      {initiallyCollapsed ? (
        <div className={styles.contentActions}>
          <button type="button" aria-expanded={expanded} disabled={loading} onClick={() => { void toggle(); }}>{loading ? t("roomUx.loadContent") : expanded ? t("roomUx.collapse") : t("roomUx.expand")}</button>
          <button type="button" disabled={loading} onClick={() => { void copy(); }}>{t("roomUx.copyFull")}</button>
          <span>{t("roomUx.contentSize", { lines: message.payload.lineCount, bytes: message.payload.byteLength.toLocaleString() })}</span>
        </div>
      ) : null}
      {onRetry ? <div className={styles.contentActions}><button type="button" disabled={loading || retrying || retryDisabled} title={t("roomUx.resend")} onClick={() => {
        if (loading || retrying || retryDisabled) return;
        setRetrying(true); setError(null);
        void loadFullContent().then(onRetry).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setRetrying(false));
      }}>{retrying ? t("roomUx.retrying") : t("common.retry")}</button></div> : null}
      {error ? <small className={styles.contentError} role="alert">{error}</small> : null}
    </div>
  );
}
