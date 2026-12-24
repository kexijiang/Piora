/** A manual disclosure owns the reading position while its layout settles. */
export const CHAT_DISCLOSURE_TOGGLE_EVENT = "piora:chat-disclosure-toggle";
/** Emitted right after a disclosure toggle finishes its synchronous scroll adjustment. */
export const CHAT_DISCLOSURE_SETTLE_EVENT = "piora:chat-disclosure-settle";
/** Emitted immediately before a disclosure/virtual-list programmatic scroll write. */
export const CHAT_DISCLOSURE_SCROLL_EVENT = "piora:chat-disclosure-scroll";
/** Requests an immediate synchronous recomputation of the dynamic live-tail spacer. */
export const CHAT_TAIL_SPACER_SYNC_EVENT = "piora:chat-tail-spacer-sync";
/** Emitted whenever the dynamic live-tail spacer changes height or unmounts. */
export const CHAT_TAIL_SPACER_CHANGE_EVENT = "piora:chat-tail-spacer-change";

export type ChatDisclosureDirection = "expand" | "collapse" | "unknown";

export interface ChatDisclosureScope {
  /** Stable container for the details or a fallback anchor. */
  region?: HTMLElement | null;
  /** Compact process group with details spread across sibling rows. */
  groupKey?: string;
  /** Command selected through the compact process preview. */
  targetCommandId?: string;
  /** Set to false to open in place while preserving the reading anchor. */
  revealOnExpand?: boolean;
}

export interface ChatDisclosureToggleDetail extends ChatDisclosureScope {
  control: HTMLElement;
  anchor?: HTMLElement;
  direction: ChatDisclosureDirection;
  wasNearBottom: boolean;
}

export interface ChatDisclosureSettleDetail extends ChatDisclosureScope {
  control: HTMLElement;
  anchor: HTMLElement | null;
  direction: ChatDisclosureDirection;
  wasNearBottom: boolean;
  /** Settled top offset of `anchor` relative to the scroll container's viewport top. */
  targetTop: number | null;
  scrollTop: number;
}

export interface LiveTailSpacerHeightInput {
  clientHeight: number;
  contentScrollHeight: number;
  /** Target scrollTop needed to keep the newly sent user prompt pinned near the top, or null if no pin is active. */
  targetScrollTop: number | null;
}

export interface DisclosureScrollAdjustmentInput {
  currentScrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  transientTailHeight?: number;
  pinnedScrollTop?: number | null;
  viewportTop: number;
  viewportBottom: number;
  beforeControlTop: number;
  afterControlTop: number;
  afterControlBottom: number;
  direction: ChatDisclosureDirection;
  /** Optional explicit bottom edge of the actual expanded details region in viewport coordinates. */
  afterDetailsBottom?: number | null;
  revealOnExpand?: boolean;
  /** Replacement trigger to keep visible when collapsing swaps the original button. */
  afterReplacement?: Pick<DOMRectReadOnly, "top" | "bottom"> | null;
}

export interface DisclosureScrollAdjustment {
  scrollTop: number;
  revealed: boolean;
  clamped: boolean;
}

export interface ScrollToBottomVisibilityInput {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  transientTailHeight?: number;
  threshold: number;
}

export interface ContentScrollMetricsInput {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  transientTailHeight?: number;
}

export interface ContentScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  maxScrollTop: number;
}

export interface LiveTailScrollLimitInput extends ContentScrollMetricsInput {
  pinnedScrollTop?: number | null;
}

const pinnedScrollTopRegistry = new WeakMap<HTMLElement, number | null>();

export function setLiveTailPinnedScrollTop(container: HTMLElement | null | undefined, top: number | null): void {
  if (!container) return;
  if (top === null) pinnedScrollTopRegistry.delete(container);
  else pinnedScrollTopRegistry.set(container, top);
}

export function getLiveTailPinnedScrollTop(container: HTMLElement | null | undefined): number | null {
  if (!container) return null;
  return pinnedScrollTopRegistry.get(container) ?? null;
}

/**
 * Measure real conversation content height independently of `[data-chat-tail-spacer]`.
 * Prefers the dedicated `[data-chat-content]` wrapper so spacer height edits never
 * perturb real-content measurements or re-trigger content ResizeObservers.
 */
export function measureChatContentScrollHeight(container: HTMLElement): number {
  const content = container.querySelector<HTMLElement>("[data-chat-content]");
  if (content) {
    const containerRect = container.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const style = typeof getComputedStyle === "function" ? getComputedStyle(container) : null;
    const paddingBottom = parseFloat(style?.paddingBottom || "0") || 0;
    const measured = contentRect.bottom - containerRect.top + container.scrollTop - container.clientTop + paddingBottom;
    if (Number.isFinite(measured) && measured >= 0) return measured;
  }
  const spacer = container.querySelector<HTMLElement>("[data-chat-tail-spacer]");
  return Math.max(0, container.scrollHeight - (spacer?.offsetHeight ?? 0));
}

/**
 * Compute the minimal live-tail spacer height needed to allow `scrollTop` to
 * reach `targetScrollTop` (pinning a newly sent user prompt near the top).
 * Returns 0 whenever no prompt pin is active or real content already fills
 * the viewport below that pinned position.
 */
export function computeLiveTailSpacerHeight({
  clientHeight,
  contentScrollHeight,
  targetScrollTop,
}: LiveTailSpacerHeightInput): number {
  const viewport = Math.max(0, clientHeight);
  if (viewport === 0 || targetScrollTop === null || !Number.isFinite(targetScrollTop) || targetScrollTop <= 0) {
    return 0;
  }
  const requiredHeight = targetScrollTop + viewport;
  return Math.max(0, Math.ceil(requiredHeight - Math.max(0, contentScrollHeight)));
}

function escapeDisclosureKey(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

export function getChatDisclosureElements(
  scroller: HTMLElement,
  anchor: HTMLElement,
  { region, groupKey, targetCommandId }: ChatDisclosureScope,
): HTMLElement[] {
  if (targetCommandId) {
    const target = scroller.querySelector<HTMLElement>(`[data-command-id="${escapeDisclosureKey(targetCommandId)}"]`);
    return target ? [anchor, target] : [anchor];
  }
  if (groupKey) {
    return [anchor, ...scroller.querySelectorAll<HTMLElement>(`[data-process-group-key="${escapeDisclosureKey(groupKey)}"]`)];
  }
  return region?.isConnected && region !== anchor ? [anchor, region] : [anchor];
}

export function getChatDisclosureBottom(scroller: HTMLElement, anchor: HTMLElement, scope: ChatDisclosureScope): number | null {
  const elements = getChatDisclosureElements(scroller, anchor, scope);
  const last = elements.at(-1)!;
  if (scope.targetCommandId && last === anchor) return null;
  const wholeGroup = scope.groupKey && !scope.targetCommandId;
  // A partially mounted group would keep scrolling as each new row entered the virtual window.
  if (wholeGroup && (last.contains(anchor) || last.hasAttribute("data-process-join-after"))) return null;
  const anchorRect = anchor.getBoundingClientRect();
  let bottom = anchorRect.bottom;
  for (const element of elements) {
    const rect = element.getBoundingClientRect();
    if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
  }
  if (wholeGroup && bottom - anchorRect.top > scroller.clientHeight) return null;
  return bottom;
}

/**
 * Compute the exact post-toggle `scrollTop` for a chat disclosure:
 * 1. Preserves the clicked control's viewport Y position by default.
 * 2. When expanding pushes the actual details region below `viewportBottom`,
 *    applies the exact minimal scroll needed to bring it into view (continuous
 *    with 0px at the edge—no sudden jump on 1px overflow) without lifting the
 *    control header past `viewportTop`.
 * 3. Hard-clamps against the live-tail limit so collapsing never leaves blank
 *    spacer space stranded below real conversation content.
 */
export function computeDisclosureScrollAdjustment({
  currentScrollTop,
  clientHeight,
  scrollHeight,
  transientTailHeight = 0,
  pinnedScrollTop = null,
  viewportTop,
  viewportBottom,
  beforeControlTop,
  afterControlTop,
  afterControlBottom,
  direction,
  afterDetailsBottom = null,
  revealOnExpand = true,
  afterReplacement = null,
}: DisclosureScrollAdjustmentInput): DisclosureScrollAdjustment {
  const anchorDelta = afterControlTop - beforeControlTop;
  let nextScrollTop = currentScrollTop + anchorDelta;
  const projectedTop = afterControlTop - anchorDelta;
  const effectiveBottom = afterDetailsBottom !== null && Number.isFinite(afterDetailsBottom)
    ? Math.max(afterControlBottom, afterDetailsBottom)
    : afterControlBottom;
  const projectedBottom = effectiveBottom - anchorDelta;
  let revealed = false;

  if (direction === "expand" && revealOnExpand && projectedBottom > viewportBottom) {
    const overflowBottom = projectedBottom - viewportBottom;
    const maxHeaderLift = Math.max(0, projectedTop - viewportTop);
    if (overflowBottom > 0.5 && maxHeaderLift > 0.5) {
      nextScrollTop += Math.min(overflowBottom, maxHeaderLift);
      revealed = true;
    }
  }
  if (direction === "collapse" && afterReplacement) {
    const top = afterReplacement.top - anchorDelta;
    const bottom = afterReplacement.bottom - anchorDelta;
    if (top < viewportTop) nextScrollTop -= viewportTop - top;
    else if (bottom > viewportBottom) nextScrollTop += bottom - viewportBottom;
  }

  const maxAllowed = getLiveTailScrollLimit({
    scrollHeight,
    scrollTop: nextScrollTop,
    clientHeight,
    transientTailHeight,
    pinnedScrollTop,
  });
  const clampedScrollTop = Math.max(0, Math.min(maxAllowed, nextScrollTop));
  return {
    scrollTop: clampedScrollTop,
    revealed,
    clamped: clampedScrollTop < nextScrollTop - 0.5,
  };
}

/**
 * Normalize native scroll metrics to the height of actual conversation
 * content. The live-tail spacer may extend the browser's scroll range while
 * an agent is running, but controls must not expose that empty range.
 */
export function getContentScrollMetrics({
  scrollHeight,
  scrollTop,
  clientHeight,
  transientTailHeight = 0,
}: ContentScrollMetricsInput): ContentScrollMetrics {
  const contentScrollHeight = Math.max(0, scrollHeight - Math.max(0, transientTailHeight));
  const maxScrollTop = Math.max(0, contentScrollHeight - Math.max(0, clientHeight));
  return {
    scrollHeight: contentScrollHeight,
    scrollTop: Math.min(maxScrollTop, Math.max(0, scrollTop)),
    maxScrollTop,
  };
}

/**
 * Limit native scrolling while the live-tail spacer is mounted. A pinned
 * position may temporarily keep the latest user message near the top, but the
 * spacer itself must never create additional user-scrollable blank space.
 */
export function getLiveTailScrollLimit({
  scrollHeight,
  scrollTop,
  clientHeight,
  transientTailHeight = 0,
  pinnedScrollTop = null,
}: LiveTailScrollLimitInput): number {
  const metrics = getContentScrollMetrics({
    scrollHeight,
    scrollTop,
    clientHeight,
    transientTailHeight,
  });
  const nativeMaxScrollTop = Math.max(0, scrollHeight - Math.max(0, clientHeight));
  const preservedPinnedTop = pinnedScrollTop === null
    ? 0
    : Math.max(0, pinnedScrollTop);
  return Math.min(nativeMaxScrollTop, Math.max(metrics.maxScrollTop, preservedPinnedTop));
}

/** Whether a nested log or another scrollable pane will consume this input. */
export function nestedChatCanScroll(container: HTMLElement, target: Element | null, delta: number): boolean {
  let child = target;
  while (child && child !== container) {
    const style = getComputedStyle(child);
    if (/(auto|scroll)/.test(style.overflowY) && child.scrollHeight > child.clientHeight + 1) {
      if (delta < 0 ? child.scrollTop > 0 : child.scrollTop + child.clientHeight < child.scrollHeight - 1) return true;
      if (style.overscrollBehaviorY === "contain" || style.overscrollBehaviorY === "none") return true;
    }
    child = child.parentElement;
  }
  return false;
}

export function getChatWheelDirection(container: HTMLElement, event: WheelEvent): number {
  if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return 0;
  const target = event.target instanceof Element ? event.target : null;
  return nestedChatCanScroll(container, target, event.deltaY) ? 0 : Math.sign(event.deltaY);
}

export function getChatScrollKeyDirection(event: KeyboardEvent): number {
  const target = event.target instanceof Element ? event.target : null;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey
    || target?.closest("input, textarea, select, [role='menu'], [contenteditable]:not([contenteditable='false'])")) return 0;
  switch (event.key) {
    case "ArrowUp":
    case "PageUp":
    case "Home":
      return -1;
    case "ArrowDown":
    case "PageDown":
    case "End":
      return 1;
    case " ":
    case "Space":
    case "Spacebar":
      return target?.closest("button, a, [role='button']") ? 0 : event.shiftKey ? -1 : 1;
    default:
      return 0;
  }
}

export function isChatScrollRailTarget(container: HTMLElement, target: Element | null): boolean {
  const rail = target?.closest(".chat-column-scroll-rail");
  return Boolean(rail && container.parentElement?.contains(rail));
}

export function getActiveLiveTailScrollLimit(container: HTMLElement, pinnedScrollTop = getLiveTailPinnedScrollTop(container)): number | null {
  const spacer = container.querySelector<HTMLElement>("[data-chat-tail-spacer]");
  if (!container.clientHeight || !spacer?.offsetHeight) return null;
  const realBottom = Math.max(0, measureChatContentScrollHeight(container) - container.clientHeight);
  return Math.min(container.scrollHeight - container.clientHeight, Math.max(realBottom, pinnedScrollTop ?? 0));
}

/** Consume viewport wheel input before the compositor enters the invisible tail.
 * Correcting scrollTop in a later scroll event produces visible bounce on Windows.
 */
export function scrollLiveTailWheel(container: HTMLElement, event: WheelEvent, pinnedScrollTop: number | null): boolean {
  const max = getActiveLiveTailScrollLimit(container, pinnedScrollTop);
  if (max === null || !event.cancelable || !getChatWheelDirection(container, event)) return false;
  const unit = event.deltaMode === 2 ? container.clientHeight : event.deltaMode === 1 ? 16 : 1;
  const top = Math.max(0, Math.min(max, container.scrollTop + event.deltaY * unit));
  event.preventDefault();
  if (Math.abs(top - container.scrollTop) > 0.01) container.scrollTo({ top, behavior: "instant" });
  return true;
}

/** Consume viewport scroll keys (PageDown / End / ArrowDown / Space) before
 * native key scrolling can jump into an active live-tail spacer.
 */
export function scrollLiveTailKey(container: HTMLElement, event: KeyboardEvent, pinnedScrollTop: number | null): boolean {
  const max = getActiveLiveTailScrollLimit(container, pinnedScrollTop);
  if (max === null || !event.cancelable) return false;
  const target = event.target instanceof Element ? event.target : null;
  const isRail = isChatScrollRailTarget(container, target);
  const inViewport = container.contains(target) || isRail
    || (typeof document !== "undefined" && (target === document.body || target === document.documentElement));
  if (!inViewport) return false;
  const direction = getChatScrollKeyDirection(event);
  if (!direction || (!isRail && container.contains(target) && nestedChatCanScroll(container, target, direction))) return false;
  const lineStep = 56;
  const pageStep = Math.max(lineStep, container.clientHeight * 0.85);
  let nextTop: number;
  switch (event.key) {
    case "Home":
      nextTop = 0;
      break;
    case "End":
      nextTop = max;
      break;
    case "ArrowUp":
      nextTop = container.scrollTop - lineStep;
      break;
    case "ArrowDown":
      nextTop = container.scrollTop + lineStep;
      break;
    case "PageUp":
      nextTop = container.scrollTop - pageStep;
      break;
    case "PageDown":
      nextTop = container.scrollTop + pageStep;
      break;
    case " ":
    case "Space":
    case "Spacebar":
      nextTop = container.scrollTop + (event.shiftKey ? -pageStep : pageStep);
      break;
    default:
      return false;
  }
  const top = Math.max(0, Math.min(max, nextTop));
  event.preventDefault();
  if (Math.abs(top - container.scrollTop) > 0.01) container.scrollTo({ top, behavior: "instant" });
  return true;
}

/** Hard-clamp any non-wheel scroll (scrollbar drag, track click, trackpad
 * inertia, touch fling) before the viewport rests inside a live-tail spacer.
 */
export function clampLiveTailScrollPosition(container: HTMLElement, pinnedScrollTop: number | null): boolean {
  const maxScrollTop = getActiveLiveTailScrollLimit(container, pinnedScrollTop);
  if (maxScrollTop === null || container.scrollTop <= maxScrollTop + 0.5) return false;
  container.scrollTo({ top: maxScrollTop, behavior: "instant" });
  return true;
}

/**
 * The live chat adds a viewport-sized tail spacer so the latest user message
 * can be positioned near the top while an agent is working. That spacer is a
 * scrolling aid, not message content, and must not make the jump-to-bottom
 * control appear before the conversation itself fills the viewport.
 */
export function shouldShowScrollToBottom({
  scrollHeight,
  scrollTop,
  clientHeight,
  transientTailHeight = 0,
  threshold,
}: ScrollToBottomVisibilityInput): boolean {
  const metrics = getContentScrollMetrics({
    scrollHeight,
    scrollTop,
    clientHeight,
    transientTailHeight,
  });
  const contentHeight = metrics.scrollHeight;
  const contentOverflowsViewport = contentHeight > clientHeight + 1;
  // Measure against the real content height, not scrollHeight, so the tail
  // spacer cannot keep the button visible after the user already reached the
  // bottom of the conversation.
  const distanceFromBottom = contentHeight - metrics.scrollTop - clientHeight;
  return contentOverflowsViewport && distanceFromBottom > threshold;
}
