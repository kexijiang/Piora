"use client";

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  getThinkingBlockDisplay,
  shouldSubscribeToThinkingLoad,
  subscribeToThinkingLoad,
  type ThinkingLoadState,
} from "@/lib/message-display";
import { thinkingPreview } from "@/lib/thinking-preview";
import type { ThinkingContent } from "@/lib/types";
import { ChatDisclosure } from "../ChatDisclosure";
import { LazyMarkdownBody as MarkdownBody } from "../LazyMarkdownBody";
import { useVirtualRowToggle } from "../VirtualRowState";
import { HistoryVersionContext, loadThinkingContent } from "./shared";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const STREAMING_BOTTOM_RESUME_PX = 16;

export interface ThinkingBlockProps {
  block: ThinkingContent;
  duration?: number;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string) => void;
  sessionId?: string;
  entryId?: string;
  blockIndex: number;
}

export function ThinkingBlock({
  block,
  duration,
  isStreaming,
  cwd,
  onOpenFile,
  sessionId,
  entryId,
  blockIndex,
}: ThinkingBlockProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useVirtualRowToggle(`thinking:${blockIndex}`, Boolean(isStreaming));
  const wasThinking = useRef(Boolean(isStreaming));
  useEffect(() => {
    const thinking = Boolean(isStreaming);
    if (wasThinking.current !== thinking) {
      wasThinking.current = thinking;
      setExpanded(thinking);
    }
  }, [isStreaming, setExpanded]);

  const historyVersion = useContext(HistoryVersionContext);
  const [loadState, setLoadState] = useState<ThinkingLoadState | null>(null);
  const sourceKey = sessionId && entryId ? `${sessionId}:${entryId}:${blockIndex}:${historyVersion ?? "chat"}` : null;
  const loadStateRef = useRef(loadState);
  const currentSourceKeyRef = useRef(sourceKey);
  loadStateRef.current = loadState;
  currentSourceKeyRef.current = sourceKey;

  useEffect(() => {
    if (!expanded || !block.deferred || !sourceKey || !sessionId || !entryId) return;
    const existing = loadStateRef.current;
    if (!shouldSubscribeToThinkingLoad(sourceKey, existing)) return;

    return subscribeToThinkingLoad(
      sourceKey,
      loadThinkingContent(sessionId, entryId, blockIndex, historyVersion),
      () => currentSourceKeyRef.current === sourceKey,
      setLoadState,
    );
  }, [block.deferred, blockIndex, entryId, expanded, sessionId, sourceKey, historyVersion]);

  const display = block.deferred && !sourceKey
    ? { status: "error" as const, error: t("i18n.thinkingUnavailable") }
    : getThinkingBlockDisplay(block, sourceKey, loadState);
  const contentText = display.status === "content" ? display.content : "";

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const lastScrollTopRef = useRef(0);

  useIsomorphicLayoutEffect(() => {
    if (!isStreaming || !expanded) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    autoFollowRef.current = true;
    const pinToBottom = () => {
      if (!autoFollowRef.current) return;
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      if (Math.abs(container.scrollTop - maxScrollTop) > 0.5) {
        container.scrollTop = maxScrollTop;
      }
      lastScrollTopRef.current = container.scrollTop;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) autoFollowRef.current = false;
    };
    const onScroll = () => {
      const top = container.scrollTop;
      const distanceFromBottom = container.scrollHeight - container.clientHeight - top;
      if (top < lastScrollTopRef.current - 1 && distanceFromBottom > 2) {
        autoFollowRef.current = false;
      } else if (top > lastScrollTopRef.current && distanceFromBottom <= STREAMING_BOTTOM_RESUME_PX) {
        autoFollowRef.current = true;
      }
      lastScrollTopRef.current = top;
    };

    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pinToBottom);
    observer?.observe(container);
    if (bodyRef.current) observer?.observe(bodyRef.current);
    pinToBottom();

    return () => {
      observer?.disconnect();
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("scroll", onScroll);
    };
  }, [isStreaming, expanded]);

  useIsomorphicLayoutEffect(() => {
    if (!isStreaming || !expanded || !autoFollowRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    if (Math.abs(container.scrollTop - maxScrollTop) > 0.5) {
      container.scrollTop = maxScrollTop;
    }
    lastScrollTopRef.current = container.scrollTop;
  }, [isStreaming, expanded, contentText]);

  const contentClassName = [
    "thinking-block-content",
    isStreaming ? "is-streaming" : "",
    display.status === "error" ? "is-error" : "",
  ].filter(Boolean).join(" ");

  return (
    <ChatDisclosure
      className="thinking-block"
      triggerClassName="thinking-block-trigger"
      expanded={expanded}
      onExpandedChange={setExpanded}
      icon="brain"
      label={t("i18n.thinking")}
      description={!expanded && display.status === "content" ? thinkingPreview(display.content, isStreaming) : undefined}
      metadata={duration !== undefined ? `${duration}s` : undefined}
    >
      <div
        ref={scrollContainerRef}
        className={contentClassName}
        data-thinking-streaming={isStreaming ? "true" : undefined}
      >
        <div ref={bodyRef} className="thinking-block-body">
          {display.status === "loading"
            ? <span className="thinking-block-status">{t("i18n.loadingThinking")}</span>
            : display.status === "error"
              ? <span className="thinking-block-status">{display.error}</span>
              : display.status === "content"
                ? <MarkdownBody className="markdown-thinking" isStreaming={isStreaming} cwd={cwd} sourceSessionId={sessionId} onOpenFile={onOpenFile}>{display.content}</MarkdownBody>
                : null}
        </div>
      </div>
    </ChatDisclosure>
  );
}
