"use client";

import { useId, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  CHAT_DISCLOSURE_SCROLL_EVENT,
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_DISCLOSURE_TOGGLE_EVENT,
  CHAT_TAIL_SPACER_SYNC_EVENT,
  computeDisclosureScrollAdjustment,
  getChatDisclosureBottom,
  getChatDisclosureElements,
  getChatScrollKeyDirection,
  getLiveTailPinnedScrollTop,
  getLiveTailScrollLimit,
  isChatScrollRailTarget,
  measureChatContentScrollHeight,
  type ChatDisclosureDirection,
  type ChatDisclosureScope,
  type ChatDisclosureSettleDetail,
  type ChatDisclosureToggleDetail,
} from "@/lib/chat-scroll";
import { AliIcon, type AliIconName } from "./AliIcon";

const NEAR_BOTTOM_THRESHOLD_PX = 48;
const activeExpansionWatchers = new WeakMap<HTMLElement, () => void>();

export interface TogglePreservingScrollOptions extends ChatDisclosureScope {
  /** A nearby row that survives the toggle when the trigger itself is replaced. */
  anchor?: HTMLElement | null;
  /** Current disclosure trigger after collapsing replaces the clicked button. */
  resolveReplacement?: () => HTMLElement | null;
}

function readControlExpanded(control: HTMLElement): boolean | null {
  const aria = control.getAttribute("aria-expanded");
  if (aria === "true") return true;
  if (aria === "false") return false;
  if (control.classList.contains("chat-disclosure")) {
    return control.classList.contains("is-expanded");
  }
  const trigger = control.querySelector<HTMLElement>("[aria-expanded]");
  const triggerAria = trigger?.getAttribute("aria-expanded");
  if (triggerAria === "true") return true;
  if (triggerAria === "false") return false;
  return null;
}

function cancelExpansionWatcher(scroller: HTMLElement): void {
  const stop = activeExpansionWatchers.get(scroller);
  if (!stop) return;
  activeExpansionWatchers.delete(scroller);
  stop();
}

/**
 * Watches an expanded disclosure (including sibling compact-process rows and
 * lazily-loaded CommandLogViewer chunks) for the lifetime of the current
 * expansion. The anchor caps how far growth can move the viewport. User scroll
 * input, another toggle, or removal of the anchor ends the observation.
 */
function watchDelayedDisclosureExpansion(
  scroller: HTMLElement,
  control: HTMLElement,
  anchor: HTMLElement,
  scope: ChatDisclosureScope,
): void {
  cancelExpansionWatcher(scroller);
  let disposed = false;
  let lastExtent = (getChatDisclosureBottom(scroller, anchor, scope) ?? -Infinity) - anchor.getBoundingClientRect().top;
  const observed = new Set<HTMLElement>();
  const listeners = new AbortController();

  const stop = () => {
    if (disposed) return;
    disposed = true;
    if (activeExpansionWatchers.get(scroller) === stop) activeExpansionWatchers.delete(scroller);
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    listeners.abort();
  };

  const revealGrowth = () => {
    if (disposed) return;
    if (!anchor.isConnected || !scroller.contains(anchor) || scroller.clientHeight <= 0
      || (control.isConnected && readControlExpanded(control) === false)) {
      stop();
      return;
    }
    const detailsBottom = getChatDisclosureBottom(scroller, anchor, scope);
    if (detailsBottom === null) return;
    const extent = detailsBottom - anchor.getBoundingClientRect().top;
    // Measuring relative to the anchor keeps viewport movement out of this check.
    if (extent <= lastExtent + 0.5) {
      lastExtent = Math.min(lastExtent, extent);
      return;
    }
    lastExtent = extent;
    scroller.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));
    const scrollerRect = scroller.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const overflowBottom = anchorRect.top + extent - scrollerRect.bottom;
    const maxHeaderLift = Math.max(0, anchorRect.top - scrollerRect.top);
    if (overflowBottom <= 0.5) return;
    if (maxHeaderLift <= 0.5) {
      stop();
      return;
    }

    const spacer = scroller.querySelector<HTMLElement>("[data-chat-tail-spacer]");
    const desiredTop = scroller.scrollTop + Math.min(overflowBottom, maxHeaderLift);
    const maxAllowed = getLiveTailScrollLimit({
      scrollHeight: scroller.scrollHeight,
      scrollTop: desiredTop,
      clientHeight: scroller.clientHeight,
      transientTailHeight: spacer?.offsetHeight ?? 0,
      pinnedScrollTop: getLiveTailPinnedScrollTop(scroller),
    });
    const nextScrollTop = Math.max(0, Math.min(maxAllowed, desiredTop));
    if (Math.abs(nextScrollTop - scroller.scrollTop) > 0.5) {
      scroller.dispatchEvent(new Event(CHAT_DISCLOSURE_SCROLL_EVENT));
      scroller.scrollTop = nextScrollTop;
      const settledTop = anchor.getBoundingClientRect().top - scrollerRect.top;
      scroller.dispatchEvent(new CustomEvent<ChatDisclosureSettleDetail>(CHAT_DISCLOSURE_SETTLE_EVENT, {
        detail: {
          control: anchor,
          anchor,
          ...scope,
          direction: "expand",
          wasNearBottom: false,
          targetTop: settledTop,
          scrollTop: scroller.scrollTop,
        },
      }));
      if (settledTop <= 0.5) stop();
    }
  };

  const observeDetails = () => {
    if (disposed || !resizeObserver) return;
    const details = new Set(getChatDisclosureElements(scroller, anchor, scope));
    for (const el of observed) {
      if (!details.has(el)) {
        observed.delete(el);
        resizeObserver.unobserve(el);
      }
    }
    for (const el of details) {
      if (!observed.has(el)) {
        observed.add(el);
        resizeObserver.observe(el);
      }
    }
  };

  const resizeObserver = typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver(() => {
      observeDetails();
      revealGrowth();
    });
  resizeObserver?.observe(scroller);
  observeDetails();

  const mutationRoot = scope.groupKey || scope.targetCommandId
    ? scroller.querySelector<HTMLElement>("[data-chat-content], [data-virtual-list]") ?? scroller
    : scope.region?.isConnected ? scope.region : anchor;
  const mutationObserver = typeof MutationObserver === "undefined"
    ? null
    : new MutationObserver(() => {
      observeDetails();
      revealGrowth();
    });
  const controlAttributes = { attributes: true, attributeFilter: ["aria-expanded", "class"] };
  mutationObserver?.observe(mutationRoot, {
    childList: true,
    subtree: true,
    ...(control === mutationRoot ? controlAttributes : {}),
  });
  if (control !== mutationRoot && control.isConnected) mutationObserver?.observe(control, controlAttributes);
  // An ancestor can be removed without any mutation inside the observed region.
  for (let parent = mutationRoot.parentElement; parent; parent = parent.parentElement) {
    mutationObserver?.observe(parent, { childList: true });
  }

  const onUserWheel = (event: WheelEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (scroller.contains(target) || isChatScrollRailTarget(scroller, target)) {
      stop();
    }
  };
  const onUserPointerDown = (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (isChatScrollRailTarget(scroller, target)) stop();
  };
  const onUserKeyDown = (event: KeyboardEvent) => {
    if (!getChatScrollKeyDirection(event)) return;
    const target = event.target instanceof Element ? event.target : null;
    if (scroller.contains(target) || isChatScrollRailTarget(scroller, target) || target === document.body || target === document.documentElement) stop();
  };

  const { signal } = listeners;
  window.addEventListener("wheel", onUserWheel, { capture: true, passive: true, signal });
  window.addEventListener("pointerdown", onUserPointerDown, { capture: true, passive: true, signal });
  window.addEventListener("keydown", onUserKeyDown, { capture: true, signal });
  scroller.addEventListener("touchmove", stop, { passive: true, signal });
  scroller.addEventListener(CHAT_DISCLOSURE_TOGGLE_EVENT, stop, { signal });
  activeExpansionWatchers.set(scroller, stop);
}

export function DisclosureChevron() {
  return <AliIcon name="chevron-right" size={12} className="chat-disclosure-chevron" aria-hidden="true" />;
}

/**
 * Keep the reading position natural when a disclosure changes row height:
 * - Preserves the clicked control anchor by default (and falls back to a stable
 *   region when the clicked button is replaced during toggle, e.g. FileToolResultView).
 * - Reveals newly expanded details minimally when they overflow the viewport bottom
 *   without lifting the clicked header past the viewport top, including delayed logs
 *   and sibling rows in compact process groups.
 * - Synchronizes any dynamic live-tail spacer and clamps collapsed scrollTop so
 *   closing details never strands blank space below real content.
 */
export function togglePreservingScroll(
  control: HTMLElement,
  toggle: () => void,
  options?: TogglePreservingScrollOptions,
) {
  const scroller = control.closest(".overflow-y-auto") as HTMLElement | null;
  if (!scroller) { toggle(); return; }

  cancelExpansionWatcher(scroller);

  const region = options?.region ?? (control.classList.contains("chat-disclosure") ? control : null);
  const { groupKey, targetCommandId, revealOnExpand = true } = options ?? {};
  const scope: ChatDisclosureScope = { region, groupKey, targetCommandId, revealOnExpand };
  const beforeAnchor = options?.anchor ?? control;
  const beforeRect = beforeAnchor.getBoundingClientRect();
  const beforeRegionTop = region?.isConnected ? region.getBoundingClientRect().top : beforeRect.top;
  const beforeContentHeight = measureChatContentScrollHeight(scroller);
  const wasNearBottom = beforeContentHeight - scroller.clientHeight - scroller.scrollTop <= NEAR_BOTTOM_THRESHOLD_PX;
  const expandedBefore = readControlExpanded(control);
  const initialDirection: ChatDisclosureDirection = expandedBefore === null
    ? "unknown"
    : expandedBefore ? "collapse" : "expand";

  // Stop live following before the toggle or a queued ResizeObserver pin can
  // override this reading anchor on the next frame. This also covers keyboard
  // activation, which has no pointer scroll-intent event.
  scroller.dispatchEvent(new CustomEvent<ChatDisclosureToggleDetail>(CHAT_DISCLOSURE_TOGGLE_EVENT, {
    detail: {
      control,
      ...(beforeAnchor !== control ? { anchor: beforeAnchor } : {}),
      ...scope,
      direction: initialDirection,
      wasNearBottom,
    },
  }));

  // Commit the disclosure synchronously before virtual row measurements.
  flushSync(toggle);
  // Update dynamic live-tail spacer height synchronously before clamping so
  // collapsing never paints a single blank frame.
  scroller.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));

  const anchor = beforeAnchor.isConnected && scroller.contains(beforeAnchor) ? beforeAnchor : region;
  const anchorBeforeTop = anchor === beforeAnchor ? beforeRect.top : beforeRegionTop;

  const afterScrollerRect = scroller.getBoundingClientRect();
  const spacerAfter = scroller.querySelector<HTMLElement>("[data-chat-tail-spacer]");
  const transientTailHeight = spacerAfter?.offsetHeight ?? 0;
  const afterContentHeight = measureChatContentScrollHeight(scroller);
  const contentDelta = afterContentHeight - beforeContentHeight;
  const direction: ChatDisclosureDirection = initialDirection !== "unknown"
    ? initialDirection
    : contentDelta > 1 ? "expand" : contentDelta < -1 ? "collapse" : "unknown";

  if (anchor && anchor.isConnected && scroller.contains(anchor)) {
    const afterRect = anchor.getBoundingClientRect();
    const afterDetailsBottom = direction === "expand" && revealOnExpand ? getChatDisclosureBottom(scroller, anchor, scope) : null;
    const afterReplacement = direction === "collapse" ? options?.resolveReplacement?.()?.getBoundingClientRect() : null;
    const adjustment = computeDisclosureScrollAdjustment({
      currentScrollTop: scroller.scrollTop,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      transientTailHeight,
      pinnedScrollTop: getLiveTailPinnedScrollTop(scroller),
      viewportTop: afterScrollerRect.top,
      viewportBottom: afterScrollerRect.bottom,
      beforeControlTop: anchorBeforeTop,
      afterControlTop: afterRect.top,
      afterControlBottom: afterRect.bottom,
      direction,
      afterDetailsBottom,
      revealOnExpand: afterDetailsBottom !== null,
      afterReplacement,
    });

    if (Math.abs(adjustment.scrollTop - scroller.scrollTop) > 0.5) {
      scroller.dispatchEvent(new Event(CHAT_DISCLOSURE_SCROLL_EVENT));
      scroller.scrollTop = adjustment.scrollTop;
    }

    const settledTop = anchor.getBoundingClientRect().top - afterScrollerRect.top;
    scroller.dispatchEvent(new CustomEvent<ChatDisclosureSettleDetail>(CHAT_DISCLOSURE_SETTLE_EVENT, {
      detail: {
        control,
        anchor,
        ...scope,
        direction,
        wasNearBottom,
        targetTop: settledTop,
        scrollTop: scroller.scrollTop,
      },
    }));

    if (direction === "expand" && revealOnExpand) {
      watchDelayedDisclosureExpansion(scroller, control, anchor, scope);
    }
    return;
  }

  // Fallback when neither control nor fallback anchor stayed connected: still clamp
  // against live-tail blank space and emit settle so listeners can finalize cleanly.
  const maxAllowed = getLiveTailScrollLimit({
    scrollHeight: scroller.scrollHeight,
    scrollTop: scroller.scrollTop,
    clientHeight: scroller.clientHeight,
    transientTailHeight,
    pinnedScrollTop: getLiveTailPinnedScrollTop(scroller),
  });
  if (scroller.scrollTop > maxAllowed + 0.5) {
    scroller.dispatchEvent(new Event(CHAT_DISCLOSURE_SCROLL_EVENT));
    scroller.scrollTop = maxAllowed;
  }
  scroller.dispatchEvent(new CustomEvent<ChatDisclosureSettleDetail>(CHAT_DISCLOSURE_SETTLE_EVENT, {
    detail: {
      control,
      anchor: null,
      ...scope,
      direction,
      wasNearBottom,
      targetTop: null,
      scrollTop: scroller.scrollTop,
    },
  }));
}

interface TriggerProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  expanded: boolean;
  label: ReactNode;
  icon?: AliIconName;
  description?: ReactNode;
  inlineDescription?: boolean;
  metadata?: ReactNode;
}

export function ChatDisclosureTrigger({ expanded, label, icon, description, inlineDescription, metadata, className = "", ...props }: TriggerProps) {
  const caption = <>
    <span className="chat-disclosure-label" title={typeof label === "string" ? label : undefined}>{label}</span>
    <span className="chat-disclosure-description">
      {typeof description === "string" ? <span title={description}>{description}</span> : description}
    </span>
  </>;
  return (
    <button {...props} type="button" className={`chat-disclosure-trigger ${className}`.trim()} aria-expanded={expanded}>
      <DisclosureChevron />
      <span className="chat-disclosure-icon" aria-hidden="true">{icon ? <AliIcon name={icon} size={14} /> : null}</span>
      {inlineDescription ? <span className="chat-disclosure-caption">{caption}</span> : caption}
      <span className="chat-disclosure-meta">{metadata}</span>
    </button>
  );
}

interface DisclosureProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  label: ReactNode;
  icon?: AliIconName;
  description?: ReactNode;
  inlineDescription?: boolean;
  metadata?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  variant?: "surface" | "inline";
  contentClassName?: string;
  triggerClassName?: string;
  revealOnExpand?: boolean;
}

/** Presentation only: callers own state, loading, and the lifetime of their content. */
export function ChatDisclosure({ expanded, onExpandedChange, label, icon, description, inlineDescription, metadata, actions, children,
  variant = "surface", className = "", contentClassName = "", triggerClassName, revealOnExpand, ...props }: DisclosureProps) {
  const contentId = useId();
  return (
    <div {...props} className={`chat-disclosure chat-disclosure--${variant}${expanded ? " is-expanded" : ""} ${className}`.trim()}>
      <div className="chat-disclosure-header">
        <ChatDisclosureTrigger label={label} icon={icon} description={description} inlineDescription={inlineDescription} metadata={metadata}
          className={triggerClassName} expanded={expanded} aria-controls={contentId}
          onClick={(event) => {
            const trigger = event.currentTarget;
            const disclosure = trigger.closest<HTMLElement>(".chat-disclosure") ?? trigger;
            togglePreservingScroll(disclosure, () => onExpandedChange(!expanded), { region: disclosure, revealOnExpand });
          }} />
        {actions ? <div className="chat-disclosure-actions">{actions}</div> : null}
      </div>
      {expanded ? <div id={contentId} className={`chat-disclosure-content ${contentClassName}`.trim()}>{children}</div> : null}
    </div>
  );
}

/** Shrink the directory before the basename; the tooltip always retains the full path. */
export function DisclosurePath({ path, filePath }: { path: string; filePath?: string }) {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return <span className="chat-disclosure-path" title={path} data-chat-file-path={filePath}>
    {separator >= 0 ? <span className="chat-disclosure-directory">{path.slice(0, separator + 1)}</span> : null}
    <span className="chat-disclosure-basename">{path.slice(separator + 1)}</span>
  </span>;
}
