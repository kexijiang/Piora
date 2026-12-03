"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { CHAT_BOTTOM_FOLLOW_EVENT } from "@/lib/chat-bottom-follow";
import {
  CHAT_TAIL_SPACER_CHANGE_EVENT,
  CHAT_TAIL_SPACER_SYNC_EVENT,
  computeLiveTailSpacerHeight,
  measureChatContentScrollHeight,
  setLiveTailPinnedScrollTop,
} from "@/lib/chat-scroll";

const USER_PROMPT_TOP_INSET = 16;
const SPACER_STYLE = { flexShrink: 0 } as const;

interface PinnedPromptBinding {
  element: HTMLElement | null;
  virtualKey: string | null;
  userIndex: string | null;
  entryId: string | null;
}

interface ChatTailSpacerProps {
  scrollContainer: RefObject<HTMLDivElement | null>;
  lastUserMsgRef: RefObject<HTMLDivElement | null>;
  pinnedScrollTopRef: RefObject<number | null>;
  pendingScrollToUserRef: RefObject<boolean>;
  /** Changes on visibility or message-count transitions to sync before parent effects. */
  syncKey?: string | number;
  /** Optional callback to retry pending send-scroll once spacer & viewport are ready. */
  onSpacerReady?: () => void;
}

function resolveScrollContainer(
  scrollContainer: RefObject<HTMLDivElement | null>,
  spacer: HTMLElement,
): HTMLElement | null {
  if (scrollContainer.current) return scrollContainer.current;
  let element = spacer.parentElement;
  while (element) {
    if (/(auto|scroll)/.test(getComputedStyle(element).overflowY)) return element;
    element = element.parentElement;
  }
  return null;
}

function capturePromptBinding(el: HTMLElement): PinnedPromptBinding {
  const virtualRow = el.closest<HTMLElement>("[data-virtual-key]");
  return {
    element: el,
    virtualKey: virtualRow?.dataset.virtualKey ?? null,
    userIndex: el.dataset.chatUserIndex ?? null,
    entryId: el.dataset.chatEntryId ?? null,
  };
}

function resolveBoundPromptElement(container: HTMLElement, binding: PinnedPromptBinding | null): HTMLElement | null {
  if (!binding) return null;
  if (binding.element && binding.element.isConnected && container.contains(binding.element)) {
    return binding.element;
  }
  if (binding.entryId) {
    const byEntry = container.querySelector<HTMLElement>(`[data-chat-entry-id="${CSS.escape(binding.entryId)}"]`);
    if (byEntry) {
      binding.element = byEntry;
      return byEntry;
    }
  }
  if (binding.virtualKey) {
    const byKey = container.querySelector<HTMLElement>(`[data-virtual-key="${CSS.escape(binding.virtualKey)}"]`);
    if (byKey) {
      const shell = byKey.querySelector<HTMLElement>(".chat-message-shell") ?? byKey;
      binding.element = shell;
      return shell;
    }
  }
  if (binding.userIndex) {
    const byIndex = container.querySelector<HTMLElement>(`[data-chat-user-index="${CSS.escape(binding.userIndex)}"]`);
    if (byIndex) {
      binding.element = byIndex;
      return byIndex;
    }
  }
  return null;
}

/**
 * Dynamically sizes the live-tail spacer to the exact minimum height required
 * to keep the initiating user prompt pinned near the top of the viewport.
 *
 * Key invariants:
 * - Observes only real-content siblings (never an ancestor of the spacer),
 *   preventing ResizeObserver notification loops during streaming.
 * - Binds the pin explicitly to the user prompt element that initiated it, so
 *   later steer / follow-up messages never rewrite the pin or create blank space.
 * - Emits `CHAT_TAIL_SPACER_CHANGE_EVENT` whenever height changes so controls
 *   like `ChatScrollRail` refresh real-content metrics even on 1:1 offset changes.
 */
export function ChatTailSpacer({
  scrollContainer,
  lastUserMsgRef,
  pinnedScrollTopRef,
  pendingScrollToUserRef,
  syncKey = 0,
  onSpacerReady,
}: ChatTailSpacerProps) {
  const spacerRef = useRef<HTMLDivElement>(null);
  const syncFnRef = useRef<(() => void) | null>(null);
  const bindingRef = useRef<PinnedPromptBinding | null>(null);
  const onSpacerReadyRef = useRef(onSpacerReady);
  onSpacerReadyRef.current = onSpacerReady;

  useLayoutEffect(() => {
    const spacer = spacerRef.current;
    if (!spacer) return;
    const container = resolveScrollContainer(scrollContainer, spacer);
    if (!container) return;

    const applyHeight = (nextHeight: number) => {
      const current = spacer.offsetHeight;
      if (Math.abs(nextHeight - current) < 1) return false;
      spacer.style.height = `${nextHeight}px`;
      container.dispatchEvent(new Event(CHAT_TAIL_SPACER_CHANGE_EVENT));
      return true;
    };

    const sync = () => {
      const clientHeight = container.clientHeight;
      if (clientHeight <= 0 || container.getClientRects().length === 0) return;

      const contentScrollHeight = measureChatContentScrollHeight(container);
      let targetScrollTop: number | null = null;

      if (pendingScrollToUserRef.current) {
        const userEl = lastUserMsgRef.current;
        if (userEl && userEl.isConnected && container.contains(userEl)) {
          bindingRef.current = capturePromptBinding(userEl);
          const userAbsTop = userEl.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
          targetScrollTop = Math.max(0, userAbsTop - USER_PROMPT_TOP_INSET);
        } else {
          // Hold one viewport briefly while the newly sent prompt row mounts.
          applyHeight(clientHeight);
          return;
        }
      } else if (pinnedScrollTopRef.current !== null) {
        // Bind on first observation if a pin was established without pending flag
        // (e.g. a caller directly invoking scrollUserMsgToTop).
        if (!bindingRef.current && lastUserMsgRef.current?.isConnected && container.contains(lastUserMsgRef.current)) {
          bindingRef.current = capturePromptBinding(lastUserMsgRef.current);
        }
        const boundEl = resolveBoundPromptElement(container, bindingRef.current);
        if (boundEl) {
          const userAbsTop = boundEl.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
          const promptPinTop = Math.max(0, userAbsTop - USER_PROMPT_TOP_INSET);
          targetScrollTop = promptPinTop;
          pinnedScrollTopRef.current = promptPinTop;
        } else {
          // Bound prompt is currently virtualized offscreen: retain its pinned offset
          // rather than jumping to a newer steer / follow-up user message.
          targetScrollTop = pinnedScrollTopRef.current;
        }
      } else {
        bindingRef.current = null;
      }

      setLiveTailPinnedScrollTop(container, targetScrollTop);
      const nextHeight = computeLiveTailSpacerHeight({
        clientHeight,
        contentScrollHeight,
        targetScrollTop,
      });
      applyHeight(nextHeight);
    };

    const syncAndNotify = () => {
      sync();
      if (pendingScrollToUserRef.current) {
        onSpacerReadyRef.current?.();
      }
    };

    syncFnRef.current = syncAndNotify;

    // Observe only the viewport and independent real-content nodes (never an
    // ancestor wrapping this spacer) so mutating `spacer.style.height` never
    // feeds back into ResizeObserver and triggers loop warnings.
    const observed = new Set<Element>();
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
        syncAndNotify();
      });

    const observeTargets = () => {
      if (!resizeObserver) return;
      const targets: Element[] = [container];
      const contentEl = container.querySelector<HTMLElement>("[data-chat-content]");
      if (contentEl && !contentEl.contains(spacer)) {
        targets.push(contentEl);
      } else {
        const virtualList = container.querySelector<HTMLElement>("[data-virtual-list]");
        if (virtualList && !virtualList.contains(spacer)) targets.push(virtualList);
        const parent = spacer.parentElement;
        if (parent) {
          for (const sibling of Array.from(parent.children)) {
            if (sibling !== spacer && !sibling.contains(spacer)) targets.push(sibling);
          }
        }
      }
      for (const target of targets) {
        if (!observed.has(target)) {
          observed.add(target);
          resizeObserver.observe(target);
        }
      }
    };
    observeTargets();

    const parent = spacer.parentElement;
    const siblingObserver = typeof MutationObserver === "undefined" || !parent
      ? null
      : new MutationObserver(() => {
        observeTargets();
        syncAndNotify();
      });
    siblingObserver?.observe(parent!, { childList: true });

    container.addEventListener(CHAT_TAIL_SPACER_SYNC_EVENT, sync);
    container.addEventListener(CHAT_BOTTOM_FOLLOW_EVENT, sync);
    container.addEventListener("scroll", sync, { passive: true });
    syncAndNotify();

    return () => {
      syncFnRef.current = null;
      bindingRef.current = null;
      resizeObserver?.disconnect();
      siblingObserver?.disconnect();
      container.removeEventListener(CHAT_TAIL_SPACER_SYNC_EVENT, sync);
      container.removeEventListener(CHAT_BOTTOM_FOLLOW_EVENT, sync);
      container.removeEventListener("scroll", sync);
      const hadHeight = spacer.offsetHeight > 0;
      setLiveTailPinnedScrollTop(container, null);
      if (hadHeight) container.dispatchEvent(new Event(CHAT_TAIL_SPACER_CHANGE_EVENT));
    };
  }, [scrollContainer, lastUserMsgRef, pinnedScrollTopRef, pendingScrollToUserRef]);

  useLayoutEffect(() => {
    void syncKey;
    syncFnRef.current?.();
  }, [syncKey]);

  return (
    <div
      ref={spacerRef}
      data-chat-tail-spacer
      aria-hidden="true"
      style={SPACER_STYLE}
    />
  );
}
