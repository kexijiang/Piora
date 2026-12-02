/** Pure multi-frame browser helpers. No Electron or Playwright runtime imports. */

import {
  AGENT_VIEWPORT,
  MAX_SNAPSHOT_NODES,
  PASSWORD_HINT,
  REF_LOOKUP_SOURCE,
  REF_NOT_FOUND_ERROR,
  UPLOAD_PAGE_CHANGED_ERROR,
  formatSnapshot,
  formatSnapshotNode,
  type SnapshotNode,
} from "../browser-agent-logic.js";

export const MAX_SNAPSHOT_FRAMES = 16;
export const MAX_FRAME_DEPTH = 6;
export const FRAME_NOT_FOUND_ERROR = "Requested browser frame was not found. Call browser({ action: \"frames\" }) or take a new snapshot.";
export const FRAME_DETACHED_ERROR = "Target browser frame was detached or navigated. Take a new snapshot before interacting.";
export const FRAME_REF_CONFLICT_ERROR = "The specified frame conflicts with the frame prefix in ref.";

const FRAME_TOKEN_MARKER = " ::frame=";
const SAFE_REF_PATTERN = /^(?:(f\d{1,4}):)?([A-Za-z0-9_-]{1,64})$/;

export interface FrameDescriptor {
  /** Short stable snapshot id: f0 (main), f1, f2, ... */
  id: string;
  /** CDP frameId (Desktop) or internal synthetic id (Playwright). */
  cdpFrameId: string;
  /** CDP Page.Frame.loaderId identifying the current document generation. */
  loaderId?: string;
  /** Short id of parent frame (undefined for f0). */
  parentId?: string;
  /** Nesting depth (0 for main frame). */
  depth: number;
  name: string;
  url: string;
  origin: string;
  crossOrigin: boolean;
  /** Flat CDP target sessionId for OOPIF frames (undefined for root process). */
  cdpSessionId?: string;
  /** False when the frame's owner iframe has zero layout size or is hidden. */
  visible: boolean;
  /** Present when the frame exists and is visible but its document could not be inspected. */
  inaccessibleReason?: string;
  /** True when nested child frames beyond MAX_FRAME_DEPTH were omitted under this frame. */
  depthTruncated?: boolean;
}

export interface FrameSnapshotSection {
  frame: FrameDescriptor;
  title: string;
  url: string;
  nodes: readonly SnapshotNode[];
  truncated: boolean;
  passwordField: boolean;
  visibleText: string;
  inaccessibleReason?: string;
}

export interface MultiFrameSnapshotInput {
  title?: string;
  url?: string;
  frames: readonly FrameDescriptor[];
  sections: readonly FrameSnapshotSection[];
  scopedFrame?: FrameDescriptor;
  truncated?: boolean;
  framesTruncated?: boolean;
  passwordField?: boolean;
  notice?: string;
  sensitiveNotice?: string;
  mainVisibleFrame?: boolean;
}

export function safeBrowserRef(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const ref = value.trim();
  if (!SAFE_REF_PATTERN.test(ref)) throw new Error("Invalid element ref.");
  return ref;
}

export function parseElementRef(ref: string | undefined): { frameId?: string; localRef: string } | null {
  if (!ref) return null;
  const normalized = safeBrowserRef(ref);
  if (!normalized) return null;
  const match = SAFE_REF_PATTERN.exec(normalized);
  if (!match || !match[2]) throw new Error("Invalid element ref.");
  const frameId = match[1];
  return frameId ? { frameId, localRef: match[2] } : { localRef: match[2] };
}

export function formatFrameRef(frameId: string, localRef: string): string {
  if (!frameId || frameId === "f0") return localRef;
  return `${frameId}:${localRef}`;
}

export function deriveFrameOrigin(url: string, securityOrigin?: string, parentOrigin?: string): string {
  const explicit = securityOrigin?.trim();
  if (explicit && explicit !== "://") {
    if (explicit === "null") return "null";
    try {
      const parsed = new URL(explicit);
      if (parsed.origin && parsed.origin !== "null") return parsed.origin;
    } catch {
      // Fall through to URL parsing.
    }
  }
  const trimmed = url.trim();
  if (!trimmed || trimmed === "about:blank" || trimmed === "about:srcdoc") {
    return parentOrigin || "null";
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : "null";
  } catch {
    return "null";
  }
}

export function isCrossOriginFrame(mainOrigin: string, childOrigin: string): boolean {
  if (!childOrigin || childOrigin === "null") return true;
  if (!mainOrigin || mainOrigin === "null") return true;
  return mainOrigin !== childOrigin;
}

export function resolveFrameTarget(
  frames: readonly FrameDescriptor[],
  input: { frame?: string; ref?: string },
): { frame: FrameDescriptor; localRef?: string } {
  const parsedRef = parseElementRef(input.ref);
  const explicit = input.frame?.trim();
  const main = frames.find((candidate) => candidate.id === "f0") ?? frames[0];
  if (!main) throw new Error(FRAME_NOT_FOUND_ERROR);

  const lookup = (selector: string): FrameDescriptor => {
    const lower = selector.toLowerCase();
    if (lower === "main" || lower === "top" || lower === "f0") return main;
    if (/^f\d+$/i.test(selector)) {
      const byId = frames.find((candidate) => candidate.id.toLowerCase() === lower);
      if (!byId) throw new Error(`Frame "${selector}" was not found. Call browser({ action: "frames" }) or take a new snapshot.`);
      return byId;
    }
    const exactName = frames.filter((candidate) => candidate.name === selector);
    if (exactName.length === 1 && exactName[0]) return exactName[0];
    if (exactName.length > 1) {
      throw new Error(`Frame selector "${selector}" matched multiple frames (${exactName.map((f) => f.id).join(", ")}). Use an explicit frame id such as "${exactName[0]?.id}".`);
    }
    const ciName = frames.filter((candidate) => candidate.name && candidate.name.toLowerCase() === lower);
    if (ciName.length === 1 && ciName[0]) return ciName[0];
    if (ciName.length > 1) {
      throw new Error(`Frame selector "${selector}" matched multiple frames (${ciName.map((f) => f.id).join(", ")}). Use an explicit frame id such as "${ciName[0]?.id}".`);
    }
    const byUrl = frames.filter((candidate) => candidate.url.toLowerCase().includes(lower));
    if (byUrl.length === 1 && byUrl[0]) return byUrl[0];
    if (byUrl.length > 1) {
      throw new Error(`Frame selector "${selector}" matched multiple frames (${byUrl.map((f) => f.id).join(", ")}). Use an explicit frame id such as "${byUrl[0]?.id}".`);
    }
    throw new Error(`Frame "${selector}" was not found. Call browser({ action: "frames" }) or take a new snapshot.`);
  };

  if (parsedRef?.frameId && explicit) {
    const fromRef = lookup(parsedRef.frameId);
    const fromExplicit = lookup(explicit);
    if (fromRef.id !== fromExplicit.id) {
      throw new Error(`${FRAME_REF_CONFLICT_ERROR} (frame="${explicit}" vs ref="${input.ref}")`);
    }
    return { frame: fromRef, localRef: parsedRef.localRef };
  }
  if (parsedRef?.frameId) {
    return { frame: lookup(parsedRef.frameId), localRef: parsedRef.localRef };
  }
  if (explicit) {
    const frame = lookup(explicit);
    return parsedRef ? { frame, localRef: parsedRef.localRef } : { frame };
  }
  return parsedRef ? { frame: main, localRef: parsedRef.localRef } : { frame: main };
}

/**
 * Binds an evaluate navigation token to an optional child frame while preserving
 * `navigationTokenTabId(token)` and staying identical to `baseToken` for `f0`.
 */
export function formatFrameNavigationToken(
  baseToken: string,
  frame?: Pick<FrameDescriptor, "id" | "cdpFrameId" | "url" | "loaderId">,
): string {
  if (!frame || frame.id === "f0") return baseToken;
  const loaderPart = frame.loaderId ? `::loader=${encodeURIComponent(frame.loaderId)}` : "";
  return `${baseToken}${FRAME_TOKEN_MARKER}${encodeURIComponent(frame.cdpFrameId)}${loaderPart}::${frame.url}`;
}

export function parseFrameNavigationToken(
  token: string,
): { baseToken: string; cdpFrameId?: string; loaderId?: string; frameUrl?: string } {
  const index = token.indexOf(FRAME_TOKEN_MARKER);
  if (index < 0) return { baseToken: token };
  const baseToken = token.slice(0, index);
  const rest = token.slice(index + FRAME_TOKEN_MARKER.length);
  const sep = rest.indexOf("::");
  if (sep < 0) return { baseToken: token };
  const encodedId = rest.slice(0, sep);
  let tail = rest.slice(sep + 2);
  let loaderId: string | undefined;
  if (tail.startsWith("loader=")) {
    const urlSep = tail.indexOf("::");
    if (urlSep < 0) return { baseToken: token };
    const encodedLoader = tail.slice("loader=".length, urlSep);
    try {
      loaderId = decodeURIComponent(encodedLoader);
    } catch {
      return { baseToken: token };
    }
    tail = tail.slice(urlSep + 2);
  }
  const frameUrl = tail;
  try {
    return {
      baseToken,
      cdpFrameId: decodeURIComponent(encodedId),
      ...(loaderId ? { loaderId } : {}),
      frameUrl,
    };
  } catch {
    return { baseToken: token };
  }
}

export function formatFrameList(frames: readonly FrameDescriptor[]): string {
  if (!frames.length) return "(none)";
  const lines: string[] = [];
  for (const frame of frames) {
    const indent = "  ".repeat(Math.min(Math.max(0, frame.depth), MAX_FRAME_DEPTH));
    const tags: string[] = [];
    if (frame.id === "f0") {
      tags.push("main");
    } else {
      tags.push(frame.name ? `iframe name=${JSON.stringify(frame.name)}` : "iframe");
      if (frame.crossOrigin) tags.push("cross-origin");
      if (!frame.visible) tags.push("hidden");
      if (frame.inaccessibleReason) tags.push(`inaccessible: ${frame.inaccessibleReason}`);
    }
    lines.push(`${indent}- ${frame.id} (${tags.join(", ")}): ${frame.url || "about:blank"}`);
    if (frame.depthTruncated) {
      lines.push(`${indent}  - … nested frames omitted by depth limit (max depth ${MAX_FRAME_DEPTH})`);
    }
  }
  return lines.join("\n");
}

function sectionHeading(frame: FrameDescriptor, inaccessibleReason?: string): string {
  if (frame.id === "f0") return "Interactive elements [f0 main]:";
  const parts: string[] = [frame.id];
  if (frame.name) parts.push(`name=${JSON.stringify(frame.name)}`);
  if (frame.url) parts.push(frame.url);
  if (inaccessibleReason) parts.push(`— inaccessible: ${inaccessibleReason}`);
  return `Interactive elements [${parts.join(" ")}]:`;
}

export function formatMultiFrameSnapshot(input: MultiFrameSnapshotInput): string {
  const onlyMain = !input.scopedFrame
    && input.frames.length <= 1
    && input.sections.length === 1
    && input.sections[0]?.frame.id === "f0"
    && !input.sections[0].inaccessibleReason;

  if (onlyMain && input.sections[0]) {
    const main = input.sections[0];
    let text = formatSnapshot({
      title: input.title ?? main.title,
      url: input.url ?? main.url,
      nodes: main.nodes,
      truncated: input.truncated ?? main.truncated,
      passwordField: input.passwordField ?? main.passwordField,
      ...(input.notice !== undefined ? { notice: input.notice } : {}),
      ...(input.mainVisibleFrame ? { visibleFrame: true } : {}),
    });
    if (input.sensitiveNotice) text += `\n${input.sensitiveNotice}`;
    return text;
  }

  const title = input.title || input.sections[0]?.title || "Untitled";
  const url = input.url || input.sections[0]?.url || "";
  const passwordField = input.passwordField === true
    || input.sections.some((section) => section.passwordField || section.nodes.some((node) => node.password === true || node.type === "password"));
  const truncated = input.truncated === true || input.sections.some((section) => section.truncated);

  const blocks: string[] = [`${title}\n${url}`];
  if (input.scopedFrame) {
    const scoped = input.scopedFrame;
    const label = scoped.name ? `${scoped.id} name=${JSON.stringify(scoped.name)}` : scoped.id;
    blocks.push(`Scoped frame: ${label} — ${scoped.url || "about:blank"}`);
  } else if (input.frames.length > 0) {
    blocks.push(`Frames:\n${formatFrameList(input.frames)}`);
  }

  for (const section of input.sections) {
    if (section.inaccessibleReason) {
      blocks.push(
        `${sectionHeading(section.frame, section.inaccessibleReason)}\n`
        + "(frame content could not be inspected; if the requested control is inside this frame, ask the user to operate it via wait_for_user (purpose: confirmation), then take a fresh snapshot)",
      );
      continue;
    }
    const elements = section.nodes.map((node) => formatSnapshotNode(node));
    blocks.push(`${sectionHeading(section.frame)}\n${elements.join("\n") || "(none)"}`);
  }

  let text = blocks.join("\n\n");
  if (input.notice) text += `\n${input.notice}`;
  if (input.framesTruncated) {
    text += "\n… additional frames omitted; call browser({ action: \"frames\" }) and snapshot({ frame: \"fN\" }) to inspect specific frames";
  }
  if (truncated) text += "\n… snapshot truncated";
  if (passwordField) text += `\n${PASSWORD_HINT}`;
  if (input.sensitiveNotice) text += `\n${input.sensitiveNotice}`;
  return text;
}

/**
 * Isolated-world snapshot collector parameterized by node budget and optional frame ref prefix.
 * Never writes `data-piora-ref` into page DOM; keeps WeakRefs inside the isolated world only.
 */
export function buildSnapshotCollectScript(options: { maxNodes?: number; refPrefix?: string } = {}): string {
  const maxNodes = Math.max(1, Math.min(MAX_SNAPSHOT_NODES, Math.floor(options.maxNodes ?? MAX_SNAPSHOT_NODES)));
  const refPrefix = options.refPrefix ?? "";
  return `(() => {
  const maxNodes = ${maxNodes};
  const refPrefix = ${JSON.stringify(refPrefix)};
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
    const localRef = "e" + (nodes.length + 1);
    refs.set(localRef, typeof WeakRef === "function" ? new WeakRef(element) : element);
    const role = element.getAttribute("role") || "";
    const name = password ? "" : String(
      element.getAttribute("aria-label")
      || element.getAttribute("title")
      || element.getAttribute("placeholder")
      || element.innerText
      || ""
    ).replace(/\\s+/g, " ").trim().slice(0, 180);
    nodes.push({ ref: refPrefix + localRef, tag, role, type, name, password });
  }
  const visibleText = String((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").trim().slice(0, 4000);
  return { title: document.title || "", url: String(location.href || ""), nodes, truncated, passwordField, visibleText, visibleFrame };
})()`;
}

/**
 * Isolated-world locator that optionally scrolls the target into view inside its frame
 * and returns its frame-local viewport center and metadata.
 */
export function buildElementCenterScript(args: { ref?: string; selector?: string; scrollIntoView?: boolean }): string {
  return `(() => {
const args = ${JSON.stringify(args)};
${REF_LOOKUP_SOURCE}
const target = args.ref ? pioraRefElement(args.ref) : args.selector ? document.querySelector(args.selector) : null;
if (!target) return { ok: false, error: ${JSON.stringify(REF_NOT_FOUND_ERROR)} };
const tag = String(target.tagName || "").toLowerCase();
const type = String((target.getAttribute && target.getAttribute("type")) || "").toLowerCase();
const password = type === "password";
if (args.scrollIntoView !== false && target.scrollIntoView) {
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}
const rect = target.getBoundingClientRect();
if (!(rect.width > 0) || !(rect.height > 0)) {
  return { ok: false, error: "Target element is not visible." };
}
const x = rect.left + rect.width / 2;
const y = rect.top + rect.height / 2;
const vw = window.innerWidth || ${AGENT_VIEWPORT.width};
const vh = window.innerHeight || ${AGENT_VIEWPORT.height};
if (x < 0 || y < 0 || x > vw || y > vh) {
  return { ok: false, error: "Target element is outside the frame viewport." };
}
const root = typeof target.getRootNode === "function" ? target.getRootNode() : document;
const hit = root && typeof root.elementFromPoint === "function"
  ? root.elementFromPoint(x, y)
  : (typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null);
if (!hit || (hit !== target && !(target.contains && target.contains(hit)))) {
  return { ok: false, error: "Target element is obstructed or clipped." };
}
return { ok: true, x, y, width: rect.width, height: rect.height, type, password, tag };
})()`;
}

/**
 * Isolated-world upload helper for child frames: validates the frame's current URL
 * rather than requiring the top-level document URL to match the iframe's URL.
 */
export function buildFrameUploadTargetScript(args: { ref?: string; selector?: string; frameUrl: string }): string {
  return `(() => {
    const args = ${JSON.stringify(args)};
    ${REF_LOOKUP_SOURCE}
    if (location.href !== args.frameUrl) return { error: ${JSON.stringify(UPLOAD_PAGE_CHANGED_ERROR)} };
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
