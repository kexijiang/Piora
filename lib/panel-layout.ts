export const MOBILE_MAX_WIDTH = 640;
export const RIGHT_PANEL_OVERLAY_MAX_WIDTH = 1439;
export const SPLIT_PANEL_MIN_WIDTH = RIGHT_PANEL_OVERLAY_MAX_WIDTH + 1;
export const WORKSPACE_MIN_WIDTH = 640;
export const CHAT_MIN_WIDTH_WITH_RIGHT_PANEL = 260;

export const SIDEBAR_DEFAULT_WIDTH = 260;
export const SIDEBAR_MIN_WIDTH = 180;
export const SIDEBAR_MAX_WIDTH = 3200;

export const RIGHT_PANEL_FALLBACK_WIDTH = 560;
export const RIGHT_PANEL_MIN_WIDTH = 420;
export const RIGHT_PANEL_MAX_WIDTH = 3840;

const DESKTOP_PANEL_GUTTER_RESERVE = 32;
// At 960px the shell adds two 8px insets and one gap before the chat.
// The floating file panel does not consume a second gap.
const INSET_SHELL_MIN_WIDTH = 960;
const OVERLAY_SIDEBAR_GUTTERS = 24;
const SIDEBAR_MAX_VIEWPORT_RATIO = 0.66;

export function isRightPanelOverlayViewport(viewportWidth: number): boolean {
  return viewportWidth > MOBILE_MAX_WIDTH && viewportWidth < SPLIT_PANEL_MIN_WIDTH;
}

/** Resize geometry stays live. Commit the panel mode once at the end of a
 * drag, so briefly crossing the breakpoint cannot close an open sidebar. */
export function observePanelMode(view: Window, change: (overlay: boolean) => void) {
  const root = view.document.documentElement;
  let timer: number | undefined;
  // innerWidth rounds to whole pixels. Use the CSS viewport at fractional
  // display scales so the overlay backdrop and the panel stay in sync.
  const media = view.matchMedia?.(`(${MOBILE_MAX_WIDTH}px < width < ${SPLIT_PANEL_MIN_WIDTH}px)`);
  const readMode = () => media?.matches ?? isRightPanelOverlayViewport(view.innerWidth);
  let overlay = readMode();
  change(overlay);
  const resize = () => {
    root.setAttribute("data-window-resizing", "");
    view.clearTimeout(timer);
    timer = view.setTimeout(() => {
      const next = readMode();
      if (next !== overlay) change(next);
      overlay = next;
      root.removeAttribute("data-window-resizing");
    }, 120);
  };
  view.addEventListener("resize", resize);
  return () => {
    view.clearTimeout(timer);
    view.removeEventListener("resize", resize);
    root.removeAttribute("data-window-resizing");
  };
}

export function clampPanelWidth(width: number, minWidth: number, maxWidth: number): number {
  const finiteWidth = Number.isFinite(width) ? width : minWidth;
  const effectiveMax = Math.max(minWidth, maxWidth);
  return Math.round(Math.max(minWidth, Math.min(effectiveMax, finiteWidth)));
}

export function getDefaultRightPanelWidth(viewportWidth: number): number {
  return clampPanelWidth(viewportWidth * 0.5, 560, 960);
}

export function getSidebarMaxWidth(options: {
  viewportWidth: number;
  rightPanelOpen: boolean;
  rightPanelWidth: number;
}): number {
  const { viewportWidth, rightPanelOpen, rightPanelWidth } = options;
  if (viewportWidth <= MOBILE_MAX_WIDTH) return SIDEBAR_MAX_WIDTH;

  const overlay = isRightPanelOverlayViewport(viewportWidth);
  const visibleRightPanelWidth = !overlay && rightPanelOpen ? rightPanelWidth : 0;
  const gutterReserve = !overlay ? DESKTOP_PANEL_GUTTER_RESERVE
    : viewportWidth >= INSET_SHELL_MIN_WIDTH ? OVERLAY_SIDEBAR_GUTTERS : 0;
  const proportionalMaxWidth = Math.floor(viewportWidth * SIDEBAR_MAX_VIEWPORT_RATIO);
  return Math.min(
    SIDEBAR_MAX_WIDTH,
    proportionalMaxWidth,
    viewportWidth - (visibleRightPanelWidth ? CHAT_MIN_WIDTH_WITH_RIGHT_PANEL : WORKSPACE_MIN_WIDTH) - visibleRightPanelWidth - gutterReserve,
  );
}

export function getRightPanelMaxWidth(options: {
  viewportWidth: number;
  sidebarOpen: boolean;
  sidebarWidth: number;
}): number {
  const { viewportWidth, sidebarOpen, sidebarWidth } = options;
  if (isRightPanelOverlayViewport(viewportWidth)) return Math.min(RIGHT_PANEL_MAX_WIDTH, viewportWidth - 48);

  const visibleSidebarWidth = sidebarOpen ? sidebarWidth : 0;
  return Math.min(
    RIGHT_PANEL_MAX_WIDTH,
    viewportWidth - CHAT_MIN_WIDTH_WITH_RIGHT_PANEL - visibleSidebarWidth - DESKTOP_PANEL_GUTTER_RESERVE,
  );
}
