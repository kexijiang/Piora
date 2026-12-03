"use client";

import { Fragment, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { buildVirtualOffsets, virtualIndexAt, virtualRange } from "@/lib/virtual-window";
import { createVirtualRowState } from "@/lib/virtual-row-state";
import { CHAT_BOTTOM_FOLLOW_EVENT, isChatBottomFollowing, pinChatBottom } from "@/lib/chat-bottom-follow";
import {
  CHAT_DISCLOSURE_SCROLL_EVENT,
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_DISCLOSURE_TOGGLE_EVENT,
  getLiveTailPinnedScrollTop,
  getLiveTailScrollLimit,
  isChatScrollRailTarget,
  type ChatDisclosureDirection,
  type ChatDisclosureSettleDetail,
  type ChatDisclosureToggleDetail,
} from "@/lib/chat-scroll";
import { VirtualRowStateContext } from "./VirtualRowState";

export interface VirtualListHandle { scrollToKey(key: string): void; cancelNavigation(): void; preserveViewport(): void }
interface Props {
  keys: readonly string[];
  renderItem: (key: string, index: number) => ReactNode;
  estimate: number;
  scrollContainer?: RefObject<HTMLElement | null>;
  handleRef?: Ref<VirtualListHandle>;
  initialTail?: boolean;
  pinnedKeys?: readonly string[];
}

const MeasuredRow = memo(function MeasuredRow({ rowKey, measure, children }: { rowKey: string; measure: (key: string, height: number) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      // Settings can hide the chat. Hidden rows have no valid measurement.
      if (rect.width > 0 && rect.height > 0) measure(rowKey, rect.height);
    };
    update();
    const observer = new ResizeObserver(([entry]) => {
      // ResizeObserver already measured the border box. Reading layout again
      // for every changed message forces unnecessary synchronous layout work.
      const box = entry?.borderBoxSize?.[0];
      if (box) {
        if (box.inlineSize > 0 && box.blockSize > 0) measure(rowKey, box.blockSize);
      } else update();
    });
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, [rowKey, measure]);
  return <div ref={ref} data-virtual-key={rowKey} style={{ display: "flow-root", overflowAnchor: "none", contain: "style" }}>{children}</div>;
});

const INITIAL_WINDOW_ROWS = 10;

/** Variable-height windowing with retained measurements and a stable scroll anchor. */
export function VirtualList({ keys, renderItem, estimate, scrollContainer, handleRef, initialTail = false, pinnedKeys = [] }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const parent = useRef<HTMLElement | null>(null);
  const heights = useRef(new Map<string, number>());
  const rowStates = useRef(new Map<string, ReturnType<typeof createVirtualRowState>>());
  const [measurementVersion, setMeasurementVersion] = useState(0);
  const offsets = useMemo(() => {
    // ResizeObserver writes to the measurement map; this version publishes a batch.
    void measurementVersion;
    return buildVirtualOffsets(keys, heights.current, estimate);
  }, [keys, estimate, measurementVersion]);
  const current = useRef({ keys, offsets });
  current.current = { keys, offsets };
  const [range, setRange] = useState(() => ({
    start: initialTail ? Math.max(0, keys.length - INITIAL_WINDOW_ROWS) : 0,
    end: initialTail ? keys.length : Math.min(INITIAL_WINDOW_ROWS, keys.length),
  }));
  const anchor = useRef<{ key: string; inset: number } | null>(null);
  const navigation = useRef<{ key: string } | null>(null);
  const [navigationKey, setNavigationKey] = useState<string | null>(null);
  const initialized = useRef(false);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const frame = useRef<number | null>(null);
  const measuredWidth = useRef(0);
  const viewportSnapshot = useRef({ width: 0, height: 0, atBottom: false });
  // Shared by viewport resizes and manual wheel navigation to the bottom.
  const resizeBottomAnchor = useRef(false);
  const resizeSettleFrame = useRef<number | null>(null);
  const disclosureAnchor = useRef<{
    control: HTMLElement;
    region?: HTMLElement | null;
    groupKey?: string;
    targetCommandId?: string;
    top: number;
    direction: ChatDisclosureDirection;
    revealBottom: boolean;
  } | null>(null);
  const disclosureFrame = useRef<number | null>(null);
  const [disclosureKeys, setDisclosureKeys] = useState<string[]>([]);

  const releaseDisclosure = useCallback(() => {
    disclosureAnchor.current = null;
    if (disclosureFrame.current !== null) cancelAnimationFrame(disclosureFrame.current);
    disclosureFrame.current = null;
    setDisclosureKeys(previous => previous.length ? [] : previous);
  }, []);
  const restoreDisclosure = useCallback(() => {
    const saved = disclosureAnchor.current, scroller = parent.current;
    if (!saved || !scroller) return false;
    if (!saved.control.isConnected) {
      if (saved.region?.isConnected && scroller.contains(saved.region)) {
        saved.control = saved.region;
      } else {
        releaseDisclosure();
        return false;
      }
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const controlRect = saved.control.getBoundingClientRect();
    let nextScrollTop = scroller.scrollTop + (controlRect.top - scrollerRect.top - saved.top);

    // If an expanded disclosure grows further asynchronously, gently reveal its
    // actual details region by the exact overflow amount without pushing the
    // clicked header past the viewport top.
    if (saved.revealBottom) {
      const escapeAttr = (value: string) => (typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(value)
        : value.replace(/["\\]/g, "\\$&"));
      let detailsBottom = controlRect.bottom;
      if (saved.targetCommandId) {
        const cmd = scroller.querySelector<HTMLElement>(`[data-command-id="${escapeAttr(saved.targetCommandId)}"]`);
        if (cmd?.isConnected) detailsBottom = Math.max(detailsBottom, cmd.getBoundingClientRect().bottom);
      } else if (saved.groupKey) {
        const rows = scroller.querySelectorAll<HTMLElement>(`[data-process-group-key="${escapeAttr(saved.groupKey)}"]`);
        for (const row of rows) detailsBottom = Math.max(detailsBottom, row.getBoundingClientRect().bottom);
      } else if (saved.region?.isConnected) {
        detailsBottom = Math.max(detailsBottom, saved.region.getBoundingClientRect().bottom);
      }
      const projectedBottom = detailsBottom - (controlRect.top - scrollerRect.top - saved.top);
      if (projectedBottom > scrollerRect.bottom) {
        const overflowBottom = projectedBottom - scrollerRect.bottom;
        const maxHeaderLift = Math.max(0, saved.top);
        if (overflowBottom > 0.5 && maxHeaderLift > 0.5) {
          const lift = Math.min(overflowBottom, maxHeaderLift);
          nextScrollTop += lift;
          saved.top = Math.max(0, saved.top - lift);
        }
      }
    }

    const spacer = scroller.querySelector<HTMLElement>("[data-chat-tail-spacer]");
    if (spacer) {
      const maxAllowed = getLiveTailScrollLimit({
        scrollHeight: scroller.scrollHeight,
        scrollTop: nextScrollTop,
        clientHeight: scroller.clientHeight,
        transientTailHeight: spacer.offsetHeight,
        pinnedScrollTop: getLiveTailPinnedScrollTop(scroller),
      });
      if (nextScrollTop > maxAllowed) nextScrollTop = maxAllowed;
    }

    const finalScrollTop = Math.max(0, nextScrollTop);
    if (Math.abs(finalScrollTop - scroller.scrollTop) > 0.5) {
      scroller.dispatchEvent(new Event(CHAT_DISCLOSURE_SCROLL_EVENT));
      scroller.scrollTop = finalScrollTop;
    }
    saved.top = saved.control.getBoundingClientRect().top - scrollerRect.top;
    return true;
  }, [releaseDisclosure]);

  const rememberViewport = useCallback(() => {
    const scroller = parent.current;
    if (!scroller || !root.current || scroller.clientHeight === 0) return;
    viewportSnapshot.current = { width: root.current.getBoundingClientRect().width, height: scroller.clientHeight,
      atBottom: resizeBottomAnchor.current || Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) <= 2 };
  }, []);

  const settleBottomResize = useCallback(() => {
    if (resizeSettleFrame.current !== null) return;
    let previous = "", stableFrames = 0;
    const settle = () => {
      resizeSettleFrame.current = null;
      const scroller = parent.current;
      if (!resizeBottomAnchor.current || !scroller || !root.current || scroller.clientHeight === 0) return;
      if (navigation.current || isChatBottomFollowing(scroller) || scroller.querySelector("[data-chat-tail-spacer]")) { resizeBottomAnchor.current = false; rememberViewport(); return; }
      // Keep the tail anchored for the whole width transition and its queued
      // row measurements, rather than releasing after the first React commit.
      scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const geometry = `${root.current.getBoundingClientRect().width}:${scroller.clientHeight}:${scroller.scrollHeight}`;
      stableFrames = geometry === previous && frame.current === null ? stableFrames + 1 : 0;
      previous = geometry;
      if (stableFrames >= 3) { resizeBottomAnchor.current = false; rememberViewport(); }
      else resizeSettleFrame.current = requestAnimationFrame(settle);
    };
    resizeSettleFrame.current = requestAnimationFrame(settle);
  }, [rememberViewport]);

  const listTop = useCallback(() => {
    if (!root.current || !parent.current) return 0;
    return root.current.getBoundingClientRect().top - parent.current.getBoundingClientRect().top + parent.current.scrollTop - parent.current.clientTop;
  }, []);
  const syncRange = useCallback(() => {
    const scroller = parent.current;
    if (!scroller || scroller.clientHeight === 0 || scroller.getClientRects().length === 0) return;
    // Mounted rows have already changed the DOM height, but their offsets are
    // published in the next measurement commit. A scroll/clamp in this gap
    // must not recycle rows using the old offsets: remounting deferred content
    // resets its height and can restart the same scroll/measurement cycle.
    // The measurement layout effect below restores the anchor and retries.
    if (frame.current !== null) return;
    // During a bottom jump the DOM height and cached offsets temporarily differ.
    // Keep the tail mounted until its lazy content is measured; otherwise a
    // scroll correction can unmount it, reset its height, and repeat forever.
    const top = isChatBottomFollowing(scroller) || resizeBottomAnchor.current
      ? Math.max(0, (current.current.offsets.at(-1) ?? 0) - scroller.clientHeight)
      : scroller.scrollTop - listTop();
    const next = virtualRange(current.current.offsets, top, scroller.clientHeight);
    setRange((previous) => previous.start === next.start && previous.end === next.end ? previous : next);
  }, [listTop]);
  const scrollToKey = useCallback((key: string) => {
    const index = current.current.keys.indexOf(key);
    if (index < 0 || !parent.current) return;
    releaseDisclosure();
    navigation.current = { key };
    resizeBottomAnchor.current = false;
    setNavigationKey(key);
    anchor.current = null;
    parent.current.scrollTop = Math.max(0, listTop() + current.current.offsets[index] - parent.current.clientHeight * 0.3);
    syncRange();
  }, [listTop, syncRange, releaseDisclosure]);
  const cancelNavigation = useCallback(() => { navigation.current = null; anchor.current = null; resizeBottomAnchor.current = false; setNavigationKey(null); releaseDisclosure(); }, [releaseDisclosure]);
  const visibleRows = useCallback(() => {
    const viewport = parent.current?.getBoundingClientRect();
    if (!viewport || !root.current) return [];
    return Array.from(root.current.querySelectorAll<HTMLElement>(":scope > [data-virtual-key]")).filter(row => {
      const rect = row.getBoundingClientRect();
      return rect.bottom > viewport.top && rect.top < viewport.bottom;
    });
  }, []);
  const preserveElementPosition = useCallback((
    control: HTMLElement,
    rows = visibleRows(),
    direction: ChatDisclosureDirection = "unknown",
    revealBottom = false,
    meta?: { region?: HTMLElement | null; groupKey?: string; targetCommandId?: string },
  ) => {
    const scroller = parent.current;
    if (!scroller || !root.current?.contains(control)) return;
    anchor.current = null;
    resizeBottomAnchor.current = false;
    disclosureAnchor.current = {
      control,
      ...(meta?.region !== undefined ? { region: meta.region } : {}),
      ...(meta?.groupKey ? { groupKey: meta.groupKey } : {}),
      ...(meta?.targetCommandId ? { targetCommandId: meta.targetCommandId } : {}),
      top: control.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      direction,
      revealBottom,
    };
    // Keep the previous viewport mounted while new row offsets are measured.
    setDisclosureKeys(rows.map(row => row.dataset.virtualKey!));
    let previous = "", stableFrames = 0;
    const settle = () => {
      disclosureFrame.current = null;
      if (!restoreDisclosure()) return;
      syncRange();
      const geometry = `${root.current?.getBoundingClientRect().height}:${scroller.scrollTop}`;
      stableFrames = geometry === previous && frame.current === null ? stableFrames + 1 : 0;
      previous = geometry;
      if (stableFrames >= 3) { releaseDisclosure(); rememberViewport(); }
      else disclosureFrame.current = requestAnimationFrame(settle);
    };
    disclosureFrame.current = requestAnimationFrame(settle);
  }, [visibleRows, restoreDisclosure, syncRange, releaseDisclosure, rememberViewport]);
  const preserveViewport = useCallback(() => {
    if (!parent.current || !current.current.keys.length) return;
    cancelNavigation();
    viewportSnapshot.current.atBottom = false;
    const rows = visibleRows();
    if (rows.length) {
      preserveElementPosition(rows[0], rows);
      return;
    }
    const top = parent.current.scrollTop - listTop();
    const index = virtualIndexAt(current.current.offsets, top);
    const key = current.current.keys[index];
    if (key) anchor.current = { key, inset: top - current.current.offsets[index] };
  }, [cancelNavigation, listTop, preserveElementPosition, visibleRows]);
  useImperativeHandle(handleRef, () => ({ scrollToKey, cancelNavigation, preserveViewport }), [scrollToKey, cancelNavigation, preserveViewport]);

  const measure = useCallback((key: string, height: number) => {
    height = Math.max(1, height);
    if (Math.abs((heights.current.get(key) ?? estimate) - height) < 1) return;
    const scroller = parent.current;
    // Shrinking content can clamp native scrolling before ResizeObserver is
    // delivered. Preserve an already-visible bottom instead of interpreting
    // that clamp as navigation into older messages using the previous offsets.
    if (scroller && viewportSnapshot.current.atBottom && !disclosureAnchor.current && !navigation.current && !isChatBottomFollowing(scroller)
      && !scroller.querySelector("[data-chat-tail-spacer]")) {
      resizeBottomAnchor.current = true;
      anchor.current = null;
      settleBottomResize();
    }
    if (!anchor.current && !resizeBottomAnchor.current && !disclosureAnchor.current && parent.current && !navigation.current && !isChatBottomFollowing(parent.current)) {
      const top = parent.current.scrollTop - listTop();
      const index = virtualIndexAt(current.current.offsets, top);
      if (current.current.keys[index]) anchor.current = { key: current.current.keys[index], inset: top - current.current.offsets[index] };
    }
    heights.current.set(key, height);
    if (frame.current === null) frame.current = requestAnimationFrame(() => {
      frame.current = null;
      // Publish offsets and restore the reading anchor in this frame before
      // another scroll event can consume the old geometry.
      flushSync(() => setMeasurementVersion((version) => version + 1));
    });
  }, [estimate, listTop, settleBottomResize]);

  const measureChangedLayout = useCallback(() => {
    const element = root.current;
    if (!element || !parent.current?.clientHeight || Math.abs(element.getBoundingClientRect().height - (current.current.offsets.at(-1) ?? 0)) < 1) return;
    // Scroll events may precede the row observers. Detect that gap before
    // choosing a window, not only after the observers queue their update.
    element.querySelectorAll<HTMLElement>(":scope > [data-virtual-key]").forEach((row) => {
      const rect = row.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && row.dataset.virtualKey) measure(row.dataset.virtualKey, rect.height);
    });
  }, [measure]);

  useLayoutEffect(() => {
    let element = scrollContainer?.current ?? root.current?.parentElement ?? null;
    // Child layout effects can run before the ancestor's ref is attached.
    // Resolve the real scrolling ancestor in that case; the immediate content
    // wrapper grows with the list and would make the window include every row.
    if (!scrollContainer?.current) {
      while (element && !/(auto|scroll)/.test(getComputedStyle(element).overflowY)) element = element.parentElement;
    }
    parent.current = element;
    if (!element) return;
    const onScroll = () => {
      if (element.clientHeight === 0) return;
      // Reaching the bottom with the wheel needs the same stable tail window
      // as an explicit jump. Keep it through row recycling and deferred sizes;
      // otherwise the native clamp can look like a request for older rows.
      if (!navigation.current && !isChatBottomFollowing(element)
        && Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 2
        && !element.querySelector("[data-chat-tail-spacer]")) {
        resizeBottomAnchor.current = true;
        anchor.current = null;
        settleBottomResize();
      }
      measureChangedLayout();
      // A browser scroll clamp may arrive before ResizeObserver. Keep the last
      // pre-resize position until the new geometry has been anchored.
      if (!resizeBottomAnchor.current && Math.abs((root.current?.getBoundingClientRect().width ?? 0) - viewportSnapshot.current.width) <= 1
        && element.clientHeight === viewportSnapshot.current.height) rememberViewport();
      syncRange();
    };
    const onInput = (event: Event) => {
      if (element.clientHeight === 0) return;
      cancelNavigation();
      if (event.type === "wheel" || event.type === "touchstart" || event.type === "touchmove") viewportSnapshot.current.atBottom = false;
    };
    const onWindowWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (element.contains(target) || isChatScrollRailTarget(element, target)) {
        onInput(event);
      }
    };
    const onDisclosureToggle = (event: Event) => {
      // Focus and pending measurements can have captured the previous tail
      // between pointerdown and click. The disclosure now owns the anchor.
      cancelNavigation();
      viewportSnapshot.current.atBottom = false;
      const rawDetail = (event as CustomEvent<ChatDisclosureToggleDetail | HTMLElement>).detail;
      const control = rawDetail instanceof HTMLElement ? rawDetail : rawDetail?.control;
      const anchor = rawDetail instanceof HTMLElement ? control : rawDetail?.anchor ?? control;
      const direction: ChatDisclosureDirection = rawDetail instanceof HTMLElement ? "unknown" : rawDetail?.direction ?? "unknown";
      const meta = rawDetail instanceof HTMLElement
        ? undefined
        : {
          ...(rawDetail?.region !== undefined ? { region: rawDetail.region } : {}),
          ...(rawDetail?.groupKey ? { groupKey: rawDetail.groupKey } : {}),
          ...(rawDetail?.targetCommandId ? { targetCommandId: rawDetail.targetCommandId } : {}),
        };
      if (anchor) preserveElementPosition(anchor, undefined, direction, direction === "expand", meta);
    };
    const onDisclosureSettle = (event: Event) => {
      const detail = (event as CustomEvent<ChatDisclosureSettleDetail>).detail;
      if (!detail) return;
      if (!disclosureAnchor.current) {
        // A cold log can mount after the original disclosure anchor was released.
        // Carry its revealed position through the pending virtual row measurements.
        if (detail.direction === "expand" && detail.anchor && detail.targetTop !== null) {
          preserveElementPosition(detail.anchor, undefined, detail.direction, false, detail);
        }
        return;
      }
      if (disclosureAnchor.current.control !== detail.control && disclosureAnchor.current.control !== detail.anchor) return;
      if (!detail.anchor || detail.targetTop === null) {
        releaseDisclosure();
        return;
      }
      disclosureAnchor.current.control = detail.anchor;
      if (detail.region !== undefined) disclosureAnchor.current.region = detail.region;
      if (detail.groupKey) disclosureAnchor.current.groupKey = detail.groupKey;
      if (detail.targetCommandId) disclosureAnchor.current.targetCommandId = detail.targetCommandId;
      disclosureAnchor.current.top = detail.targetTop;
      disclosureAnchor.current.direction = detail.direction;
      disclosureAnchor.current.revealBottom = detail.direction === "expand";
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    element.addEventListener(CHAT_DISCLOSURE_TOGGLE_EVENT, onDisclosureToggle);
    element.addEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onDisclosureSettle);
    element.addEventListener(CHAT_BOTTOM_FOLLOW_EVENT, syncRange);
    window.addEventListener("wheel", onWindowWheel, { capture: true, passive: true });
    element.addEventListener("touchstart", onInput, { passive: true });
    element.addEventListener("touchmove", onInput, { passive: true });
    document.addEventListener("pointerdown", onInput, { capture: true, passive: true });
    document.addEventListener("keydown", onInput);
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === 0) return;
      measureChangedLayout();
      const width = root.current?.getBoundingClientRect().width ?? 0;
      const viewportChanged = width > 0 && viewportSnapshot.current.width > 0
        && (Math.abs(width - viewportSnapshot.current.width) > 1 || element.clientHeight !== viewportSnapshot.current.height);
      if (viewportChanged && viewportSnapshot.current.atBottom && !navigation.current && !isChatBottomFollowing(element)) {
        resizeBottomAnchor.current = true;
        anchor.current = null;
        settleBottomResize();
        setMeasurementVersion((version) => version + 1);
      }
      if (width > 0 && measuredWidth.current > 0 && Math.abs(width - measuredWidth.current) > 1) {
        const top = element.scrollTop - listTop();
        const index = virtualIndexAt(current.current.offsets, top);
        if (!resizeBottomAnchor.current && !navigation.current && !isChatBottomFollowing(element) && current.current.keys[index]) anchor.current = { key: current.current.keys[index], inset: top - current.current.offsets[index] };
        // Wrapping changes invalidate offscreen heights as well as mounted ones.
        heights.current.clear();
        root.current?.querySelectorAll<HTMLElement>("[data-virtual-key]").forEach((row) => {
          const height = row.getBoundingClientRect().height;
          if (height > 0 && row.dataset.virtualKey) heights.current.set(row.dataset.virtualKey, height);
        });
        setMeasurementVersion((version) => version + 1);
      }
      if (width > 0) measuredWidth.current = width;
      if (!resizeBottomAnchor.current) rememberViewport();
      syncRange();
    });
    observer.observe(element);
    if (root.current) observer.observe(root.current);
    syncRange();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
      element.removeEventListener(CHAT_DISCLOSURE_TOGGLE_EVENT, onDisclosureToggle);
      element.removeEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onDisclosureSettle);
      element.removeEventListener(CHAT_BOTTOM_FOLLOW_EVENT, syncRange);
      window.removeEventListener("wheel", onWindowWheel, true);
      element.removeEventListener("touchstart", onInput);
      element.removeEventListener("touchmove", onInput);
      document.removeEventListener("pointerdown", onInput, true);
      document.removeEventListener("keydown", onInput);
    };
  }, [scrollContainer, syncRange, cancelNavigation, releaseDisclosure, listTop, rememberViewport, settleBottomResize, measureChangedLayout, preserveElementPosition]);

  useLayoutEffect(() => {
    const scroller = parent.current;
    if (!scroller || scroller.clientHeight === 0) return;
    if (!initialized.current && keys.length) {
      initialized.current = true;
      if (initialTail) scroller.scrollTop = listTop() + offsets[offsets.length - 1];
    }
    if (restoreDisclosure()) {
      // Retain the measured element while the new row structure settles.
    } else if (navigation.current) {
      const index = keys.indexOf(navigation.current.key);
      // Mount first, then align against actual layout. Estimated offsets alone
      // are stale during the first commit and while images/markdown settle.
      const target = Array.from(root.current?.querySelectorAll<HTMLElement>(":scope > [data-virtual-key]") ?? [])
        .find((row) => row.dataset.virtualKey === navigation.current?.key);
      if (index >= 0) {
        const top = target
          ? target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientTop
          : listTop() + offsets[index];
        const inset = -scroller.clientHeight * 0.3;
        scroller.scrollTop = Math.max(0, top + inset);
      }
    } else if (resizeBottomAnchor.current && !isChatBottomFollowing(scroller)) {
      scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    } else if (anchor.current && !isChatBottomFollowing(scroller)) {
      const index = keys.indexOf(anchor.current.key);
      if (index >= 0) scroller.scrollTop = Math.max(0, listTop() + offsets[index] + anchor.current.inset);
    }
    anchor.current = null;
    rememberViewport();
    syncRange();
  }, [keys, offsets, navigationKey, listTop, syncRange, initialTail, rememberViewport, restoreDisclosure]);

  // Range-only commits also replace spacers with measured content. Keep the
  // requested bottom aligned in the same commit, before the browser paints.
  useLayoutEffect(() => {
    const scroller = parent.current;
    if (!scroller || scroller.clientHeight === 0) return;
    if (restoreDisclosure()) return;
    if (resizeBottomAnchor.current && !isChatBottomFollowing(scroller)) {
      scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    } else pinChatBottom(scroller);
  });

  useEffect(() => {
    const retained = new Set(keys);
    for (const key of heights.current.keys()) if (!retained.has(key)) heights.current.delete(key);
    for (const key of rowStates.current.keys()) if (!retained.has(key)) rowStates.current.delete(key);
  }, [keys]);
  useEffect(() => {
    // Strict Mode can cancel the initial measurement frame and replay effects
    // with the populated map. Publish it even if the row sizes did not change.
    if (frame.current === null && heights.current.size) setMeasurementVersion((version) => version + 1);
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (resizeSettleFrame.current !== null) cancelAnimationFrame(resizeSettleFrame.current);
      if (disclosureFrame.current !== null) cancelAnimationFrame(disclosureFrame.current);
      frame.current = null;
      resizeSettleFrame.current = null;
      disclosureFrame.current = null;
    };
  }, []);
  const start = Math.min(range.start, keys.length);
  const end = Math.min(Math.max(start, range.end), keys.length);
  const mounted = new Set(Array.from({ length: end - start }, (_, index) => start + index));
  for (const key of [...pinnedKeys, ...disclosureKeys, ...(focusedKey ? [focusedKey] : []), ...(navigationKey ? [navigationKey] : [])]) {
    const index = keys.indexOf(key); if (index >= 0) mounted.add(index);
  }
  const indices = [...mounted].sort((a, b) => a - b);
  return <div ref={root} data-virtual-list="" data-virtual-total={keys.length} style={{ overflowAnchor: "none" }}
    onFocusCapture={(event) => setFocusedKey((event.target as HTMLElement).closest<HTMLElement>("[data-virtual-key]")?.dataset.virtualKey ?? null)}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedKey(null); }}>
    {indices.map((index, position) => {
      const key = keys[index];
      let rowState = rowStates.current.get(key);
      if (!rowState) { rowState = createVirtualRowState(); rowStates.current.set(key, rowState); }
      return <Fragment key={key}>
      <div aria-hidden="true" style={{ height: Math.max(0, offsets[index] - offsets[position ? indices[position - 1] + 1 : 0]) }} />
      <MeasuredRow rowKey={key} measure={measure}><VirtualRowStateContext.Provider value={rowState}>{renderItem(key, index)}</VirtualRowStateContext.Provider></MeasuredRow>
    </Fragment>;
    })}
    <div aria-hidden="true" style={{ height: Math.max(0, (offsets.at(-1) ?? 0) - offsets[indices.length ? indices[indices.length - 1] + 1 : 0]) }} />
  </div>;
}
