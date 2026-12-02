/** Pure browser-agent rules. No Electron imports: unit tests drive these directly. */

export const AGENT_OFFSCREEN_BOUNDS = { x: -3000, y: 0, width: 1280, height: 800 } as const;
export const AGENT_VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false } as const;
export const ISOLATED_WORLD_ID = 1001;
export const MAX_AGENT_TABS = 5;
export const MAX_SNAPSHOT_NODES = 400;
export const IDLE_UNLOAD_MS = 10 * 60 * 1000;
export const AUTO_IDLE_MS = 3 * 60 * 1000;
export const MANUAL_BROWSER_SESSION_ID = "__piora_browser_manual__";
export const CDP_TIMEOUT_MS = 10_000;
export const FILE_CHOOSER_TIMEOUT_MS = 8_000;
export const REQUEST_TIMEOUT_MS = 40_000;

export const EVALUATE_DISABLED_ERROR = "evaluate requires a matching inspected document token.";
export const EVALUATE_PAGE_CHANGED_ERROR = "The page changed after inspection. evaluate was not run; take a new snapshot and try again.";
export const UPLOAD_PAGE_CHANGED_ERROR = "The upload page changed. Take a new snapshot and verify the destination before retrying.";
export const MAX_AGENT_TABS_ERROR = "This session already has 5 agent browser tabs. Close unused tabs before opening another.";
export const REFS_INVALID_ERROR = "Element refs are invalid after the tab was reloaded. Take a new snapshot before interacting.";
export const RENDERER_CRASHED_ERROR = "Browser tab renderer crashed.";
export const BRIDGE_UNAVAILABLE_ERROR = "Desktop browser bridge unavailable.";
export const RELOAD_NOTICE = "This tab was unloaded while idle and has been reloaded. Previous element refs are invalid; take a snapshot before clicking or typing.";
export const PASSWORD_HINT = "A password field is present. You may type a password to complete the requested login. Call wait_for_user only if you cannot proceed without the user.";
export const PASSWORD_FOCUS_UNCONFIRMED_ERROR = "Cannot inspect the focused element. Use a ref from snapshot, or call wait_for_user.";
export const NAVIGATION_TIMEOUT_MS = 30_000;
export const GLOBAL_BROWSER_TAB_CAP = 20;
export const AGENT_GLOBAL_TAB_CAP_ERROR = "The browser tab limit of 20 has been reached. Close a tab before the agent opens another.";
export const SENSITIVE_PAGE_HINT = "For login or verification, proceed with available credentials, including passwords; call wait_for_user only when blocked and user help is needed. Payment or account-security confirmations require wait_for_user with purpose: confirmation. Do not type payment details.";
export const WAITING_FOR_USER_ERROR = "The browser is waiting for the user. Other browser actions are rejected until the user continues or cancels.";

const SENSITIVE_PAGE_PATTERN = /login|sign[\s-]?in|captcha|verify|2fa|otp|checkout|payment|billing|security|登录|验证码|支付|账号安全/i;

export function rejectAgentCreateAtCapacity(openTabs: number, cap = GLOBAL_BROWSER_TAB_CAP): void {
  if (openTabs >= cap) throw new Error(AGENT_GLOBAL_TAB_CAP_ERROR);
}

export function isNonFatalNavigationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { errorCode?: unknown; errno?: unknown; code?: unknown; message?: unknown };
  if (candidate.errorCode === -3 || candidate.errno === -3) return true;
  if (candidate.code === "ERR_ABORTED" || candidate.code === -3) return true;
  return typeof candidate.message === "string" && (/ERR_ABORTED/.test(candidate.message) || /\(-3\)/.test(candidate.message));
}

export function navigationFailure(error: unknown): Error {
  if (error instanceof Error && /timed out|crashed|closed|aborted/i.test(error.message) && !isNonFatalNavigationError(error)) return error;
  const message = error instanceof Error && error.message ? error.message : "Page failed to load.";
  if (/^Page failed to load\b/i.test(message)) return error instanceof Error ? error : new Error(message);
  return new Error(`Page failed to load: ${message}`);
}

export function sensitivePageNotice(input: { url?: string; title?: string; visibleText?: string; passwordField?: boolean }): string | undefined {
  if (input.passwordField) return undefined;
  const haystack = `${input.url ?? ""}\n${input.title ?? ""}\n${input.visibleText ?? ""}`;
  return SENSITIVE_PAGE_PATTERN.test(haystack) ? SENSITIVE_PAGE_HINT : undefined;
}

/** Binds one tab to one main-frame document. The epoch changes even when the URL stays the same. */
export function formatNavigationToken(tabId: string, epoch: number, url: string): string {
  const count = Number.isFinite(epoch) ? Math.max(0, Math.floor(epoch)) : 0;
  return `${tabId}:${count}:${url}`;
}

/** Tab id bound into a navigation token, or "" when the token is not tab:epoch:url. */
export function navigationTokenTabId(token: string): string {
  const match = /^([^:]+):(\d+):/.exec(token);
  return match?.[1] ?? "";
}

export class InFlightCounter {
  private readonly counts = new Map<string, number>();

  increment(id: string): void {
    this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
  }

  decrement(id: string): void {
    const next = (this.counts.get(id) ?? 0) - 1;
    if (next <= 0) this.counts.delete(id);
    else this.counts.set(id, next);
  }

  count(id: string): number {
    return this.counts.get(id) ?? 0;
  }
}

export interface PendingRequestTable {
  track(id: string, controller: AbortController, timeoutMs?: number): void;
  cancel(id: string, error?: Error): boolean;
  failAll(error: Error): void;
  finish(id: string): void;
  has(id: string): boolean;
  size(): number;
}

export function createPendingRequestTable(options: {
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  timeoutError?: () => Error;
} = {}): PendingRequestTable {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const entries = new Map<string, { controller: AbortController; timer: unknown }>();
  const timeoutError = options.timeoutError ?? (() => new Error("Browser agent request timed out"));

  return {
    track(id, controller, overrideTimeoutMs) {
      const existing = entries.get(id);
      if (existing) clearTimer(existing.timer);
      const timer = setTimer(() => {
        const current = entries.get(id);
        if (!current) return;
        entries.delete(id);
        if (!controller.signal.aborted) controller.abort(timeoutError());
      }, overrideTimeoutMs ?? timeoutMs);
      entries.set(id, { controller, timer });
    },
    cancel(id, error = new Error("Browser action aborted")) {
      const current = entries.get(id);
      if (!current) return false;
      clearTimer(current.timer);
      entries.delete(id);
      if (!current.controller.signal.aborted) current.controller.abort(error);
      return true;
    },
    failAll(error) {
      for (const [id, current] of entries) {
        clearTimer(current.timer);
        entries.delete(id);
        if (!current.controller.signal.aborted) current.controller.abort(error);
      }
    },
    finish(id) {
      const current = entries.get(id);
      if (!current) return;
      clearTimer(current.timer);
      entries.delete(id);
    },
    has(id) {
      return entries.has(id);
    },
    size() {
      return entries.size;
    },
  };
}

export interface OwnedTabCandidate {
  id: string;
  sessionId: string;
  webContentsId: number;
  closed: boolean;
}

export function resolveOwnedTab(input: {
  sessionId: string;
  requestedTabId?: string;
  agentTabId?: string;
  tabs: readonly OwnedTabCandidate[];
  mainWebContentsId: number;
  manualSessionId?: string;
}): { ok: true; tab: OwnedTabCandidate } | { ok: false; error: string } {
  const manualSessionId = input.manualSessionId ?? MANUAL_BROWSER_SESSION_ID;
  const sessionId = input.sessionId.trim();
  if (!sessionId || sessionId === manualSessionId) {
    return { ok: false, error: "Refusing to control the manual browser session." };
  }
  const targetId = input.requestedTabId || input.agentTabId;
  if (!targetId) return { ok: false, error: "No agent tab for this session. Open a page first." };
  const tab = input.tabs.find((candidate) => candidate.id === targetId);
  if (!tab || tab.closed) return { ok: false, error: "Browser tab is closed." };
  if (tab.webContentsId === input.mainWebContentsId) {
    return { ok: false, error: "Refusing to control the main window." };
  }
  if (tab.sessionId === manualSessionId) {
    return { ok: false, error: "Refusing to control the manual browser session." };
  }
  if (tab.sessionId !== sessionId) {
    return { ok: false, error: "Refusing to control a tab from another session." };
  }
  return { ok: true, tab };
}

export function assertAgentTabCapacity(openAgentTabs: number): void {
  if (openAgentTabs >= MAX_AGENT_TABS) throw new Error(MAX_AGENT_TABS_ERROR);
}

export interface SnapshotNode {
  ref: string;
  tag: string;
  role: string;
  type?: string;
  name?: string;
  password?: boolean;
  value?: string;
}

export function formatSnapshotNode(node: SnapshotNode): string {
  const kind = node.role || node.tag || "element";
  if (node.password || node.type === "password") {
    return `[${node.ref}] ${kind} type=password — password field`;
  }
  const label = (node.name ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
  return `[${node.ref}] ${kind}${node.type === "file" ? " type=file" : ""}${label ? ` — ${label}` : ""}`;
}

export function formatSnapshot(input: {
  title?: string;
  url?: string;
  nodes: readonly SnapshotNode[];
  truncated?: boolean;
  passwordField?: boolean;
  notice?: string;
  visibleFrame?: boolean;
}): string {
  const elements = input.nodes.map((node) => formatSnapshotNode(node));
  const passwordField = input.passwordField === true || input.nodes.some((node) => node.password === true || node.type === "password");
  let text = `${input.title || "Untitled"}\n${input.url || ""}\n\nInteractive elements:\n${elements.join("\n") || "(none)"}`;
  if (input.notice) text += `\n${input.notice}`;
  if (input.visibleFrame) text += "\nEmbedded frame controls are not available in this snapshot. If the requested control is inside a frame, ask the user to operate it via wait_for_user (purpose: confirmation), then take a fresh snapshot.";
  if (input.truncated) text += "\n… snapshot truncated";
  if (passwordField) text += `\n${PASSWORD_HINT}`;
  return text;
}

export const REF_NOT_FOUND_ERROR = "Element ref was not found. Take a new snapshot.";

/** Isolated-world only. The page cannot see or forge this map. */
export const REF_LOOKUP_SOURCE = `function pioraRefElement(ref) {
  const map = globalThis.__pioraRefs;
  const held = map && typeof map.get === "function" ? map.get(ref) : undefined;
  const element = held && typeof held.deref === "function" ? held.deref() : held;
  if (!element || element.nodeType !== 1 || element.isConnected === false) return null;
  return element;
}`;

export const SNAPSHOT_COLLECT_SCRIPT = `(() => {
  const maxNodes = ${MAX_SNAPSHOT_NODES};
  const selectors = "a, button, input, textarea, select, summary, [role], [contenteditable='true']";
  const refs = new Map();
  globalThis.__pioraRefs = refs;
  const nodes = [];
  let passwordField = false;
  let truncated = false;
  const width = window.innerWidth || ${AGENT_VIEWPORT.width};
  const height = window.innerHeight || ${AGENT_VIEWPORT.height};
  const isVisible = (element) => {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.right >= 0 && rect.top <= height && rect.left <= width;
  };
  let visibleFrame = false;
  for (const frame of document.querySelectorAll("iframe, frame")) {
    if ((frame.tagName === "IFRAME" || frame.tagName === "FRAME") && isVisible(frame)) {
      visibleFrame = true;
      break;
    }
  }
  for (const element of document.querySelectorAll(selectors)) {
    if (nodes.length >= maxNodes) { truncated = true; break; }
    if (!isVisible(element)) continue;
    const tag = element.tagName.toLowerCase();
    const type = String(element.getAttribute("type") || "").toLowerCase();
    const password = type === "password";
    if (password) passwordField = true;
    const ref = "e" + (nodes.length + 1);
    refs.set(ref, typeof WeakRef === "function" ? new WeakRef(element) : element);
    const role = element.getAttribute("role") || "";
    const name = password ? "" : String(
      element.getAttribute("aria-label")
      || element.getAttribute("title")
      || element.getAttribute("placeholder")
      || element.innerText
      || ""
    ).replace(/\\s+/g, " ").trim().slice(0, 180);
    nodes.push({ ref, tag, role, type, name, password });
  }
  const visibleText = String((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").trim().slice(0, 4000);
  return { title: document.title || "", url: String(location.href || ""), nodes, truncated, passwordField, visibleText, visibleFrame };
})()`;

export const SCROLL_FUNCTION_SOURCE = `function pioraScroll(args) {
  const overflowScroll = (value) => value === "auto" || value === "scroll" || value === "overlay";
  const canScroll = (element) => {
    if (!element || element.nodeType !== 1) return false;
    const style = getComputedStyle(element);
    const vertical = overflowScroll(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
    const horizontal = overflowScroll(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
    return vertical || horizontal;
  };
  const nearestScrollable = (start) => {
    let current = start;
    while (current && current !== document.documentElement && current !== document.body) {
      if (canScroll(current)) return current;
      current = current.parentElement;
    }
    if (canScroll(document.body)) return document.body;
    if (canScroll(document.documentElement)) return document.documentElement;
    return document.scrollingElement || document.documentElement;
  };
  let target = null;
  if (args.ref) target = pioraRefElement(args.ref);
  else if (args.selector) target = document.querySelector(args.selector);
  else if (typeof args.x === "number" && typeof args.y === "number") target = document.elementFromPoint(args.x, args.y);
  if ((args.ref || args.selector) && !target) return { ok: false, error: ${JSON.stringify(REF_NOT_FOUND_ERROR)} };
  if (args.intoView && target && target.scrollIntoView) {
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    return { ok: true, mode: "intoView" };
  }
  const scroller = nearestScrollable(target);
  if (scroller && scroller.scrollBy) scroller.scrollBy({ left: Number(args.deltaX) || 0, top: Number(args.deltaY) || 0, behavior: "instant" });
  return { ok: true, mode: "scrollBy", tag: scroller && scroller.tagName ? String(scroller.tagName).toLowerCase() : "" };
}`;

export function scrollInvocation(args: {
  ref?: string;
  selector?: string;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  intoView?: boolean;
}): string {
  return `(() => {\nconst args = ${JSON.stringify(args)};\n${REF_LOOKUP_SOURCE}\n${SCROLL_FUNCTION_SOURCE}\nreturn pioraScroll(args);\n})()`;
}

/**
 * Isolated-world check used when type has no ref or selector.
 * `{ password: false }` only after a readable editable non-password element.
 * Non-editable focus, no focus, or an inaccessible frame stays unconfirmed (`password: null`).
 */
export const ACTIVE_ELEMENT_PASSWORD_SCRIPT = `(() => {
  const nonTextInputTypes = new Set([
    "button",
    "submit",
    "reset",
    "checkbox",
    "radio",
    "file",
    "image",
    "range",
    "color",
    "hidden",
  ]);
  const isPasswordInput = (element) => {
    if (!element || element.nodeType !== 1) return false;
    if (String(element.tagName || "").toLowerCase() !== "input") return false;
    const type = String((element.getAttribute && element.getAttribute("type")) || element.type || "").toLowerCase();
    return type === "password";
  };
  const isEditableTextTarget = (element) => {
    if (!element || element.nodeType !== 1) return false;
    const tag = String(element.tagName || "").toLowerCase();
    if (tag === "textarea") {
      return !element.disabled && !element.readOnly;
    }
    if (tag === "input") {
      if (element.disabled || element.readOnly) return false;
      const type = String(element.type || (element.getAttribute && element.getAttribute("type")) || "text").toLowerCase();
      return !nonTextInputTypes.has(type);
    }
    if (typeof element.isContentEditable === "boolean") return element.isContentEditable;
    const contentEditable = element.getAttribute && element.getAttribute("contenteditable");
    if (contentEditable === null || contentEditable === undefined) return false;
    const normalized = String(contentEditable).toLowerCase();
    return normalized === "" || normalized === "true" || normalized === "plaintext-only";
  };
  const frameFocus = (frame) => {
    try {
      const doc = frame.contentDocument;
      if (!doc) return { ok: false };
      return { ok: true, child: doc.activeElement || null };
    } catch (error) {
      return { ok: false };
    }
  };
  let current = document.activeElement || null;
  if (!current) return { password: null, reason: "no-focus" };
  for (let depth = 0; current && depth < 8; depth += 1) {
    const shadow = current.shadowRoot;
    if (shadow && shadow.activeElement && shadow.activeElement !== current) {
      current = shadow.activeElement;
      continue;
    }
    const tag = String(current.tagName || "").toLowerCase();
    if (tag === "iframe" || tag === "frame") {
      const nested = frameFocus(current);
      if (!nested.ok) return { password: null, reason: "inaccessible-frame" };
      if (nested.child && nested.child !== current) {
        current = nested.child;
        continue;
      }
      return { password: null, reason: "no-focus" };
    }
    break;
  }
  if (!current || current.nodeType !== 1) return { password: null, reason: "unconfirmed" };
  if (!isEditableTextTarget(current)) return { password: null, reason: "non-editable" };
  return { password: isPasswordInput(current) };
})()`;

/** No-ref type may insert text only when the probe positively says the focus is not a password. */
export function unreferencedTypeFocus(result: unknown): "ok" | "password" | "unconfirmed" {
  if (!result || typeof result !== "object") return "unconfirmed";
  const password = (result as { password?: unknown }).password;
  if (password === true) return "password";
  if (password === false) return "ok";
  return "unconfirmed";
}

export function referencedTypeTargetIsFrame(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const tag = (result as { tag?: unknown }).tag;
  if (typeof tag !== "string") return false;
  const normalized = tag.toLowerCase();
  return normalized === "iframe" || normalized === "frame";
}

export function focusInvocation(args: { ref?: string; selector?: string; forType?: boolean }): string {
  return `(() => {
const args = ${JSON.stringify(args)};
${REF_LOOKUP_SOURCE}
const target = args.ref ? pioraRefElement(args.ref) : args.selector ? document.querySelector(args.selector) : null;
if (!target) return { ok: false, error: ${JSON.stringify(REF_NOT_FOUND_ERROR)} };
const tag = String(target.tagName || "").toLowerCase();
const type = String((target.getAttribute && target.getAttribute("type")) || "").toLowerCase();
const password = type === "password";
if (!args.forType) {
  if (target.focus) target.focus();
  if (!password && typeof target.select === "function") target.select();
  const rect = target.getBoundingClientRect();
  return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, type: type, password: password, tag: tag };
}
if (tag === "iframe" || tag === "frame") {
  const rect = target.getBoundingClientRect();
  return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, type: type, password: password, tag: tag };
}
const nonTextInputTypes = new Set([
  "button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color", "hidden",
]);
const isPasswordInput = (element) => {
  if (!element || element.nodeType !== 1) return false;
  if (String(element.tagName || "").toLowerCase() !== "input") return false;
  const inputType = String((element.getAttribute && element.getAttribute("type")) || element.type || "").toLowerCase();
  return inputType === "password";
};
const isEditableTextTarget = (element) => {
  if (!element || element.nodeType !== 1) return false;
  const elementTag = String(element.tagName || "").toLowerCase();
  if (elementTag === "textarea") return !element.disabled && !element.readOnly;
  if (elementTag === "input") {
    if (element.disabled || element.readOnly) return false;
    const inputType = String(element.type || (element.getAttribute && element.getAttribute("type")) || "text").toLowerCase();
    return !nonTextInputTypes.has(inputType);
  }
  if (typeof element.isContentEditable === "boolean") return element.isContentEditable;
  const contentEditable = element.getAttribute && element.getAttribute("contenteditable");
  if (contentEditable === null || contentEditable === undefined) return false;
  const normalized = String(contentEditable).toLowerCase();
  return normalized === "" || normalized === "true" || normalized === "plaintext-only";
};
const isInside = (container, node) => {
  let current = node;
  for (let depth = 0; current && depth < 16; depth += 1) {
    if (current === container) return true;
    if (typeof container.contains === "function" && container.contains(current)) return true;
    const root = current.getRootNode && current.getRootNode();
    if (root && root.host && root.host !== current) {
      current = root.host;
      continue;
    }
    break;
  }
  return false;
};
let editable = null;
if (isEditableTextTarget(target)) {
  editable = target;
  if (editable.focus) editable.focus();
} else {
  let active = document.activeElement || null;
  for (let depth = 0; active && depth < 8; depth += 1) {
    const shadow = active.shadowRoot;
    if (shadow && shadow.activeElement && shadow.activeElement !== active) {
      active = shadow.activeElement;
      continue;
    }
    break;
  }
  if (active && isInside(target, active) && isEditableTextTarget(active)) {
    editable = active;
  }
}
if (!editable) return { ok: false, error: "Target element is not editable." };
const editableTag = String(editable.tagName || "").toLowerCase();
const editableType = String((editable.getAttribute && editable.getAttribute("type")) || "").toLowerCase();
const editablePassword = isPasswordInput(editable);
if (!editablePassword) {
  if (typeof editable.select === "function") {
    editable.select();
  } else if (typeof window.getSelection === "function" && typeof document.createRange === "function") {
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(editable);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
}
const rect = editable.getBoundingClientRect();
return { ok: true, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height, type: editableType, password: editablePassword, tag: editableTag };
})()`;
}

export function elementCenterInvocation(args: { ref?: string; selector?: string }): string {
  return focusInvocation(args);
}

export function uploadTargetInvocation(args: { ref?: string; selector?: string; url: string }): string {
  return `(() => {
    const args = ${JSON.stringify(args)};
    ${REF_LOOKUP_SOURCE}
    if (location.href !== args.url) return { error: ${JSON.stringify(UPLOAD_PAGE_CHANGED_ERROR)} };
    const target = args.ref ? pioraRefElement(args.ref) : document.querySelector(args.selector);
    if (!target) return { error: ${JSON.stringify(REF_NOT_FOUND_ERROR)} };
    if (target.matches(":disabled")) return { error: "Upload control is disabled." };
    if (target instanceof HTMLInputElement && target.type === "file") {
      target.showPicker();
      return { click: false };
    }
    return { click: true };
  })()`;
}

export function browserUploadNotice(count: number): string {
  return `Selected ${count} ${count === 1 ? "file" : "files"} for upload. Check the page and submit or verify completion as appropriate.`;
}

export async function captureFileChooser<T>(
  subscribe: (accept: (chooser: T) => void) => () => void,
  open: () => Promise<unknown>,
  signal?: AbortSignal,
): Promise<T> {
  let accept!: (chooser: T) => void;
  let fail!: (error: Error) => void;
  const chosen = new Promise<T>((resolve, reject) => {
    accept = resolve;
    fail = reject;
  });
  const unsubscribe = subscribe(accept);
  const onAbort = () => fail(new Error("Browser action aborted"));
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = setTimeout(() => fail(new Error(
    "No file picker opened. Target a file input or a button that opens one.",
  )), FILE_CHOOSER_TIMEOUT_MS);
  const opened = Promise.resolve().then(() => {
    if (signal?.aborted) throw new Error("Browser action aborted");
    return open();
  });
  try {
    const [chooser] = await Promise.all([chosen, opened]);
    return chooser;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    // Keep interception active until the click or showPicker call has settled.
    await opened.catch(() => undefined);
    unsubscribe();
  }
}

export interface KeyDispatchEvent {
  type: "keyDown" | "keyUp" | "char";
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: number;
  text?: string;
}

const NAMED_KEYS: Record<string, { key: string; code: string; keyCode: number }> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Esc: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Space: { key: " ", code: "Space", keyCode: 32 },
  " ": { key: " ", code: "Space", keyCode: 32 },
};

const MODIFIER_KEYS: Record<string, { key: string; code: string; keyCode: number; bit: number }> = {
  Control: { key: "Control", code: "ControlLeft", keyCode: 17, bit: 2 },
  Ctrl: { key: "Control", code: "ControlLeft", keyCode: 17, bit: 2 },
  Alt: { key: "Alt", code: "AltLeft", keyCode: 18, bit: 1 },
  Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, bit: 8 },
  Meta: { key: "Meta", code: "MetaLeft", keyCode: 91, bit: 4 },
  Command: { key: "Meta", code: "MetaLeft", keyCode: 91, bit: 4 },
  Cmd: { key: "Meta", code: "MetaLeft", keyCode: 91, bit: 4 },
};

function namedKey(token: string): { key: string; code: string; keyCode: number; text?: string } {
  const named = NAMED_KEYS[token];
  if (named) return named.key === " " ? { ...named, text: " " } : named;
  if (/^[a-zA-Z]$/.test(token)) {
    const letter = token.toLowerCase();
    return { key: letter, code: `Key${letter.toUpperCase()}`, keyCode: letter.toUpperCase().charCodeAt(0), text: letter };
  }
  if (/^[0-9]$/.test(token)) {
    return { key: token, code: `Digit${token}`, keyCode: token.charCodeAt(0), text: token };
  }
  return { key: token, code: token, keyCode: 0 };
}

export function buildKeyDispatchEvents(combo: string): KeyDispatchEvent[] {
  const parts = combo.split("+").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new Error("press requires a key");
  const modifiers = [];
  const main = parts[parts.length - 1] ?? "";
  for (const part of parts.slice(0, -1)) {
    const modifier = MODIFIER_KEYS[part];
    if (!modifier) throw new Error(`Unsupported modifier: ${part}`);
    modifiers.push(modifier);
  }
  if (MODIFIER_KEYS[main] && parts.length === 1) {
    const only = MODIFIER_KEYS[main];
    return [
      { type: "keyDown", key: only.key, code: only.code, windowsVirtualKeyCode: only.keyCode, modifiers: 0 },
      { type: "keyUp", key: only.key, code: only.code, windowsVirtualKeyCode: only.keyCode, modifiers: only.bit },
    ];
  }
  const resolved = namedKey(main);
  const mask = modifiers.reduce((bits, modifier) => bits | modifier.bit, 0);
  const events: KeyDispatchEvent[] = [];
  let running = 0;
  for (const modifier of modifiers) {
    events.push({ type: "keyDown", key: modifier.key, code: modifier.code, windowsVirtualKeyCode: modifier.keyCode, modifiers: running });
    running |= modifier.bit;
  }
  events.push({ type: "keyDown", key: resolved.key, code: resolved.code, windowsVirtualKeyCode: resolved.keyCode, modifiers: mask });
  if (resolved.text && mask === 0) {
    events.push({ type: "char", key: resolved.key, code: resolved.code, windowsVirtualKeyCode: resolved.keyCode, modifiers: 0, text: resolved.text });
  } else if (resolved.text && (mask & ~8) === 0) {
    const shifted = mask & 8 ? resolved.text.toUpperCase() : resolved.text;
    events.push({ type: "char", key: shifted, code: resolved.code, windowsVirtualKeyCode: resolved.keyCode, modifiers: mask, text: shifted });
  }
  events.push({ type: "keyUp", key: resolved.key, code: resolved.code, windowsVirtualKeyCode: resolved.keyCode, modifiers: mask });
  for (const modifier of [...modifiers].reverse()) {
    running &= ~modifier.bit;
    events.push({ type: "keyUp", key: modifier.key, code: modifier.code, windowsVirtualKeyCode: modifier.keyCode, modifiers: running });
  }
  return events;
}

export function abortReason(signal: AbortSignal, fallback: string): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === "string" && reason) return new Error(reason);
  return new Error(fallback);
}

export function httpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("The built-in browser accepts only http:// and https:// URLs.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The built-in browser accepts only http:// and https:// URLs.");
  }
  return parsed.href;
}
