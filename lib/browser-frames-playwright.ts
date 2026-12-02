import type { ElementHandle, Frame, Locator, Page } from "playwright-core";
import {
  MAX_SNAPSHOT_NODES,
  PASSWORD_HINT,
  sensitivePageNotice,
  type SnapshotNode,
} from "../desktop/src/browser-agent-logic.ts";
import {
  FRAME_DETACHED_ERROR,
  MAX_FRAME_DEPTH,
  MAX_SNAPSHOT_FRAMES,
  deriveFrameOrigin,
  formatFrameList,
  formatMultiFrameSnapshot,
  isCrossOriginFrame,
  parseElementRef,
  resolveFrameTarget,
  type FrameDescriptor,
  type FrameSnapshotSection,
} from "../desktop/src/browser/frame-logic.ts";

export interface PlaywrightFrameEntry {
  descriptor: FrameDescriptor;
  frame: Frame;
}

const STALE_REF_ERROR =
  "Target frame navigated after the last snapshot. Take a fresh snapshot to refresh element refs.";

interface SnapshotRefBinding {
  frame: Frame;
  descriptor: FrameDescriptor;
  navigationEpoch: number;
}

interface PageFrameState {
  frameIds: WeakMap<Frame, string>;
  nextFrameIndex: number;
  navigationEpochs: WeakMap<Frame, number>;
  snapshotBindings: Map<string, SnapshotRefBinding>;
  listenersAttached: boolean;
}

const pageFrameStates = new WeakMap<Page, PageFrameState>();

function getPageFrameState(page: Page): PageFrameState {
  let state = pageFrameStates.get(page);
  if (!state) {
    state = {
      frameIds: new WeakMap<Frame, string>(),
      nextFrameIndex: 1,
      navigationEpochs: new WeakMap<Frame, number>(),
      snapshotBindings: new Map<string, SnapshotRefBinding>(),
      listenersAttached: false,
    };
    pageFrameStates.set(page, state);
  }
  if (!state.listenersAttached && typeof page.on === "function") {
    state.listenersAttached = true;
    const bumpEpoch = (frame: Frame) => {
      state.navigationEpochs.set(frame, (state.navigationEpochs.get(frame) ?? 0) + 1);
    };
    page.on("framenavigated", bumpEpoch);
    page.on("framedetached", bumpEpoch);
  }
  return state;
}

function getStableFrameId(state: PageFrameState, frame: Frame, isMain: boolean): string {
  if (isMain) {
    state.frameIds.set(frame, "f0");
    return "f0";
  }
  const existing = state.frameIds.get(frame);
  if (existing) return existing;
  const assigned = `f${state.nextFrameIndex++}`;
  state.frameIds.set(frame, assigned);
  return assigned;
}

function getFrameNavigationEpoch(state: PageFrameState, frame: Frame): number {
  return state.navigationEpochs.get(frame) ?? 0;
}

function assertSnapshotBindingFresh(state: PageFrameState, binding: SnapshotRefBinding): void {
  if (binding.frame.isDetached()) throw new Error(FRAME_DETACHED_ERROR);
  if (getFrameNavigationEpoch(state, binding.frame) !== binding.navigationEpoch) {
    throw new Error(STALE_REF_ERROR);
  }
}

function shortError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const cleaned = message.replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 140) : "unreadable";
}

interface SandboxPolicy {
  opaqueOrigin: boolean;
  scriptsBlocked: boolean;
}

const SANDBOX_SCRIPTS_DISABLED_REASON = "sandboxed (scripts disabled)";

function resolveSandboxPolicy(
  sandboxAttr: string | null | undefined,
  inherited?: SandboxPolicy,
): SandboxPolicy {
  let opaqueOrigin = inherited?.opaqueOrigin ?? false;
  let scriptsBlocked = inherited?.scriptsBlocked ?? false;
  if (sandboxAttr !== null && sandboxAttr !== undefined) {
    const tokens = new Set(sandboxAttr.trim().toLowerCase().split(/\s+/).filter(Boolean));
    if (!tokens.has("allow-same-origin")) opaqueOrigin = true;
    if (!tokens.has("allow-scripts")) scriptsBlocked = true;
  }
  return { opaqueOrigin, scriptsBlocked };
}

async function inspectPlaywrightChildOwner(
  frame: Frame,
  checkVisibility = true,
): Promise<{ visible: boolean; x?: number; y?: number; sandboxAttr: string | null }> {
  if (frame.isDetached()) return { visible: false, sandboxAttr: null };
  try {
    const handle = await frame.frameElement();
    try {
      const sandboxAttr = await handle.getAttribute("sandbox").catch(() => null);
      if (!checkVisibility) return { visible: false, sandboxAttr };
      const box = await handle.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) return { visible: false, sandboxAttr };
      const visible = await handle.isVisible().catch(() => true);
      return visible ? { visible: true, x: box.x, y: box.y, sandboxAttr } : { visible: false, sandboxAttr };
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  } catch {
    return { visible: checkVisibility && !frame.isDetached(), sandboxAttr: null };
  }
}

export async function discoverPlaywrightFrames(page: Page): Promise<PlaywrightFrameEntry[]> {
  const state = getPageFrameState(page);
  const main = page.mainFrame();
  const mainUrl = main.url();
  const mainOrigin = deriveFrameOrigin(mainUrl);
  const entries: PlaywrightFrameEntry[] = [];
  const visited = new Set<Frame>();

  const walk = async (
    frame: Frame,
    parent: FrameDescriptor | undefined,
    depth: number,
    inheritedSandbox: SandboxPolicy,
    precomputed?: { visible: boolean; sandboxAttr: string | null },
  ): Promise<void> => {
    if (visited.has(frame) || depth > MAX_FRAME_DEPTH || frame.isDetached()) return;
    visited.add(frame);

    const shortId = getStableFrameId(state, frame, depth === 0);
    const url = frame.url();
    const ownerInfo = parent
      ? (precomputed ?? await inspectPlaywrightChildOwner(frame, parent.visible))
      : { visible: true, sandboxAttr: null };
    const sandbox = depth === 0
      ? { opaqueOrigin: false, scriptsBlocked: false }
      : resolveSandboxPolicy(ownerInfo.sandboxAttr, inheritedSandbox);
    const origin = depth === 0
      ? mainOrigin
      : sandbox.opaqueOrigin
        ? "null"
        : deriveFrameOrigin(url, undefined, parent?.origin);
    const crossOrigin = depth === 0 ? false : isCrossOriginFrame(mainOrigin, origin);
    const visible = parent ? (parent.visible ? ownerInfo.visible : false) : true;
    const inaccessibleReason = depth > 0 && sandbox.scriptsBlocked ? SANDBOX_SCRIPTS_DISABLED_REASON : undefined;
    const children = frame.childFrames().filter((child) => !child.isDetached());
    const depthTruncated = depth >= MAX_FRAME_DEPTH && children.length > 0;

    const descriptor: FrameDescriptor & { depthTruncated?: boolean } = {
      id: shortId,
      cdpFrameId: `pw-${shortId}`,
      ...(parent ? { parentId: parent.id } : {}),
      depth,
      name: frame.name() || "",
      url,
      origin,
      crossOrigin,
      visible,
      ...(inaccessibleReason ? { inaccessibleReason } : {}),
      ...(depthTruncated ? { depthTruncated: true } : {}),
    };
    entries.push({ descriptor, frame });

    if (depth < MAX_FRAME_DEPTH && children.length > 0) {
      const inspected = await Promise.all(children.map(async (child, orderIndex) => {
        const info = await inspectPlaywrightChildOwner(child, visible);
        return { child, orderIndex, ...info };
      }));
      inspected.sort((a, b) => {
        const visDiff = Number(b.visible) - Number(a.visible);
        if (visDiff !== 0) return visDiff;
        if (a.y !== undefined && b.y !== undefined && Math.abs(a.y - b.y) > 1) return a.y - b.y;
        if (a.x !== undefined && b.x !== undefined && Math.abs(a.x - b.x) > 1) return a.x - b.x;
        return a.orderIndex - b.orderIndex;
      });
      for (const item of inspected) {
        await walk(item.child, descriptor, depth + 1, sandbox, {
          visible: item.visible,
          sandboxAttr: item.sandboxAttr,
        });
      }
    }
  };

  await walk(main, undefined, 0, { opaqueOrigin: false, scriptsBlocked: false });
  return entries;
}

export async function formatPlaywrightFrameTree(page: Page): Promise<{ text: string; frames: FrameDescriptor[] }> {
  const entries = await discoverPlaywrightFrames(page);
  const frames = entries.map((entry) => entry.descriptor);
  const title = (await page.title().catch(() => "")) || "Untitled";
  const url = page.url();
  return {
    frames,
    text: `${title}\n${url}\n\nFrames:\n${formatFrameList(frames)}`,
  };
}

async function collectPlaywrightFrameSection(
  entry: PlaywrightFrameEntry,
  maxNodes: number,
): Promise<FrameSnapshotSection> {
  const { descriptor, frame } = entry;
  if (frame.isDetached()) {
    descriptor.inaccessibleReason = "detached";
    return {
      frame: descriptor,
      title: "",
      url: descriptor.url,
      nodes: [],
      truncated: false,
      passwordField: false,
      visibleText: "",
      inaccessibleReason: "detached",
    };
  }
  if (descriptor.id !== "f0" && descriptor.url.startsWith("chrome-error://")) {
    descriptor.inaccessibleReason = "error page";
    return {
      frame: descriptor,
      title: "",
      url: descriptor.url,
      nodes: [],
      truncated: false,
      passwordField: false,
      visibleText: "",
      inaccessibleReason: "error page",
    };
  }
  if (descriptor.inaccessibleReason) {
    return {
      frame: descriptor,
      title: "",
      url: descriptor.url,
      nodes: [],
      truncated: false,
      passwordField: false,
      visibleText: "",
      inaccessibleReason: descriptor.inaccessibleReason,
    };
  }
  const refPrefix = descriptor.id === "f0" ? "" : `${descriptor.id}:`;
  try {
    const raw = await frame.evaluate(({ limit, prefix }) => {
      const selectors = "a, button, input, textarea, select, summary, [role], [contenteditable='true']";
      const nodes: Array<{ ref: string; tag: string; role: string; type: string; name: string; password: boolean }> = [];
      let passwordField = false;
      let truncated = false;
      const width = window.innerWidth || 1280;
      const height = window.innerHeight || 800;
      const isVisible = (element: Element): boolean => {
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.right >= 0 && rect.top <= height && rect.left <= width;
      };
      for (const element of document.querySelectorAll("[data-piora-ref]")) {
        element.removeAttribute("data-piora-ref");
      }
      for (const element of document.querySelectorAll(selectors)) {
        if (nodes.length >= limit) {
          truncated = true;
          break;
        }
        if (!isVisible(element)) continue;
        const tag = element.tagName.toLowerCase();
        const type = String(element.getAttribute("type") || "").toLowerCase();
        const password = type === "password";
        if (password) passwordField = true;
        const localRef = `e${nodes.length + 1}`;
        element.setAttribute("data-piora-ref", localRef);
        const role = element.getAttribute("role") || "";
        const html = element as HTMLElement;
        const input = element as HTMLInputElement;
        const name = password ? "" : String(
          element.getAttribute("aria-label")
          || element.getAttribute("title")
          || input.placeholder
          || html.innerText
          || input.value
          || "",
        ).replace(/\s+/g, " ").trim().slice(0, 180);
        nodes.push({ ref: `${prefix}${localRef}`, tag, role, type, name, password });
      }
      const visibleText = String((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim().slice(0, 4000);
      return {
        title: document.title || "",
        url: String(location.href || ""),
        nodes,
        truncated,
        passwordField,
        visibleText,
      };
    }, { limit: Math.max(1, maxNodes), prefix: refPrefix });

    const nodes: SnapshotNode[] = raw.nodes.map((node) => ({
      ref: node.ref,
      tag: node.tag,
      role: node.role,
      ...(node.type ? { type: node.type } : {}),
      ...(node.name ? { name: node.name } : {}),
      ...(node.password ? { password: true } : {}),
    }));
    return {
      frame: descriptor,
      title: raw.title,
      url: raw.url || descriptor.url,
      nodes,
      truncated: raw.truncated,
      passwordField: raw.passwordField,
      visibleText: raw.visibleText,
    };
  } catch (error) {
    if (descriptor.id === "f0") throw error;
    const reason = shortError(error);
    descriptor.inaccessibleReason = reason;
    return {
      frame: descriptor,
      title: "",
      url: descriptor.url,
      nodes: [],
      truncated: false,
      passwordField: false,
      visibleText: "",
      inaccessibleReason: reason,
    };
  }
}

export async function snapshotPlaywrightPage(
  page: Page,
  options: { frame?: string; maxInteractiveElements?: number } = {},
): Promise<{ text: string; frames: FrameDescriptor[]; truncated: boolean; passwordField: boolean }> {
  const state = getPageFrameState(page);
  const entries = await discoverPlaywrightFrames(page);
  const descriptors = entries.map((entry) => entry.descriptor);
  const maxNodes = options.maxInteractiveElements ?? MAX_SNAPSHOT_NODES;
  const title = (await page.title().catch(() => "")) || "Untitled";
  const url = page.url();

  const recordBinding = (entry: PlaywrightFrameEntry, navigationEpoch: number) => {
    state.snapshotBindings.set(entry.descriptor.id, {
      frame: entry.frame,
      descriptor: entry.descriptor,
      navigationEpoch,
    });
  };

  // Single-frame page with no explicit frame scope: preserve ARIA accessibility snapshot alongside refs.
  if (!options.frame && entries.length <= 1 && entries[0]) {
    const main = entries[0];
    const mainEpoch = getFrameNavigationEpoch(state, main.frame);
    const body = page.locator("body");
    const accessibility = await body.ariaSnapshot({ timeout: 12_000 }).catch(async () => (
      await body.innerText({ timeout: 12_000 }).catch(() => "")
    ));
    const section = await collectPlaywrightFrameSection(main, maxNodes);
    state.snapshotBindings.clear();
    recordBinding(main, mainEpoch);
    const elements = section.nodes.map((node) => {
      const kind = node.role || node.tag || "element";
      if (node.password || node.type === "password") return `[${node.ref}] ${kind} type=password — password field`;
      return `[${node.ref}] ${kind}${node.type === "file" ? " type=file" : ""}${node.name ? ` — ${node.name}` : ""}`;
    });
    const sensitive = sensitivePageNotice({ url, title, visibleText: section.visibleText, passwordField: section.passwordField });
    let text = `${title}\n${url}\n\nAccessibility snapshot:\n${accessibility}\n\nInteractive elements:\n${elements.join("\n") || "(none)"}`;
    if (section.truncated) text += "\n… snapshot truncated";
    if (section.passwordField) text += `\n${PASSWORD_HINT}`;
    if (sensitive) text += `\n${sensitive}`;
    return { text, frames: descriptors, truncated: section.truncated, passwordField: section.passwordField };
  }

  const sections: FrameSnapshotSection[] = [];
  let scopedFrame: FrameDescriptor | undefined;
  let truncated = false;
  let framesTruncated = false;

  if (options.frame) {
    const resolved = resolveFrameTarget(descriptors, { frame: options.frame });
    scopedFrame = resolved.frame;
    const targetEntry = entries.find((entry) => entry.descriptor.id === resolved.frame.id);
    if (!targetEntry) throw new Error(FRAME_DETACHED_ERROR);
    const targetEpoch = getFrameNavigationEpoch(state, targetEntry.frame);
    const section = await collectPlaywrightFrameSection(targetEntry, maxNodes);
    recordBinding(targetEntry, targetEpoch);
    sections.push(section);
    truncated = section.truncated;
  } else {
    state.snapshotBindings.clear();
    const mainEntry = entries[0]!;
    const mainEpoch = getFrameNavigationEpoch(state, mainEntry.frame);
    const mainSection = await collectPlaywrightFrameSection(mainEntry, maxNodes);
    recordBinding(mainEntry, mainEpoch);
    sections.push(mainSection);
    truncated = mainSection.truncated;
    let remaining = Math.max(0, maxNodes - mainSection.nodes.length);
    const visibleChildren = entries.filter((entry) => entry.descriptor.id !== "f0" && entry.descriptor.visible);
    framesTruncated = visibleChildren.length > MAX_SNAPSHOT_FRAMES - 1;
    for (const child of visibleChildren.slice(0, MAX_SNAPSHOT_FRAMES - 1)) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const childEpoch = getFrameNavigationEpoch(state, child.frame);
      const section = await collectPlaywrightFrameSection(child, remaining);
      recordBinding(child, childEpoch);
      sections.push(section);
      remaining = Math.max(0, remaining - section.nodes.length);
      if (section.truncated) truncated = true;
    }
  }

  const passwordField = sections.some((section) => section.passwordField);
  const visibleText = sections.map((section) => section.visibleText).filter(Boolean).join("\n").slice(0, 4000);
  const sensitiveNotice = sensitivePageNotice({ url, title, visibleText, passwordField });
  const text = formatMultiFrameSnapshot({
    title,
    url,
    frames: descriptors,
    sections,
    ...(scopedFrame ? { scopedFrame } : {}),
    truncated,
    framesTruncated,
    passwordField,
    ...(sensitiveNotice ? { sensitiveNotice } : {}),
  });
  return { text, frames: descriptors, truncated, passwordField };
}

export async function resolvePlaywrightFrameTarget(
  page: Page,
  input: { frame?: string; ref?: string; selector?: string; requireLocator?: boolean },
): Promise<{ frame: Frame; descriptor: FrameDescriptor; locator?: Locator; localRef?: string }> {
  const state = getPageFrameState(page);
  const parsed = parseElementRef(input.ref);
  let targetFrame: Frame;
  let descriptor: FrameDescriptor;
  let localRef = parsed?.localRef;

  if (!input.frame && !parsed?.frameId) {
    targetFrame = page.mainFrame();
    if (parsed) {
      const mainBinding = state.snapshotBindings.get("f0");
      if (mainBinding) {
        if (mainBinding.frame !== targetFrame) throw new Error(FRAME_DETACHED_ERROR);
        assertSnapshotBindingFresh(state, mainBinding);
      }
    }
    const mainUrl = targetFrame.url();
    descriptor = {
      id: "f0",
      cdpFrameId: "pw-f0",
      depth: 0,
      name: targetFrame.name() || "",
      url: mainUrl,
      origin: deriveFrameOrigin(mainUrl),
      crossOrigin: false,
      visible: true,
    };
  } else if (!parsed) {
    const entries = await discoverPlaywrightFrames(page);
    const resolved = resolveFrameTarget(
      entries.map((entry) => entry.descriptor),
      { frame: input.frame },
    );
    const matched = entries.find((entry) => entry.descriptor.id === resolved.frame.id);
    if (!matched || matched.frame.isDetached()) throw new Error(FRAME_DETACHED_ERROR);
    targetFrame = matched.frame;
    descriptor = matched.descriptor;
    localRef = resolved.localRef;
  } else {
    const targetInput = {
      ...(input.frame ? { frame: input.frame } : {}),
      ...(input.ref ? { ref: input.ref } : {}),
    };
    let resolvedBinding: SnapshotRefBinding | undefined;
    let resolved: { frame: FrameDescriptor; localRef?: string } | undefined;

    if (state.snapshotBindings.size > 0) {
      const boundDescriptors = Array.from(state.snapshotBindings.values(), (binding) => binding.descriptor);
      try {
        resolved = resolveFrameTarget(boundDescriptors, targetInput);
        resolvedBinding = state.snapshotBindings.get(resolved.frame.id);
      } catch (error) {
        if (parsed.frameId || /conflicts with|matched multiple frames/i.test(error instanceof Error ? error.message : String(error))) {
          throw error;
        }
      }
    }

    if (resolvedBinding && resolved) {
      assertSnapshotBindingFresh(state, resolvedBinding);
      targetFrame = resolvedBinding.frame;
      descriptor = resolvedBinding.descriptor;
      localRef = resolved.localRef;
    } else {
      const entries = await discoverPlaywrightFrames(page);
      const fallbackResolved = resolveFrameTarget(entries.map((entry) => entry.descriptor), targetInput);
      const matched = entries.find((entry) => entry.descriptor.id === fallbackResolved.frame.id);
      if (!matched || matched.frame.isDetached()) throw new Error(FRAME_DETACHED_ERROR);
      const existingBinding = state.snapshotBindings.get(matched.descriptor.id);
      if (existingBinding) {
        assertSnapshotBindingFresh(state, existingBinding);
      }
      targetFrame = matched.frame;
      descriptor = matched.descriptor;
      localRef = fallbackResolved.localRef;
    }
  }

  if (descriptor.inaccessibleReason) {
    throw new Error(
      `Target frame "${descriptor.id}" is inaccessible (${descriptor.inaccessibleReason}). Ask the user to operate it via wait_for_user (purpose: confirmation), then take a fresh snapshot.`,
    );
  }

  let locator: Locator | undefined;
  if (localRef) {
    locator = targetFrame.locator(`[data-piora-ref="${localRef}"]`).first();
  } else if (input.selector) {
    locator = targetFrame.locator(input.selector).first();
  } else if (input.requireLocator) {
    throw new Error("This browser action requires selector or ref.");
  }

  return {
    frame: targetFrame,
    descriptor,
    ...(locator ? { locator } : {}),
    ...(localRef ? { localRef } : {}),
  };
}

const ELEMENT_OBSCURED_ERROR =
  "Target element is obscured by another element and cannot be clicked.";

function collectAncestorFrames(page: Page, frame: Frame): Frame[] {
  const chain: Frame[] = [];
  let current: Frame | null = frame;
  while (current && current !== page.mainFrame()) {
    chain.unshift(current);
    current = current.parentFrame();
  }
  return chain;
}

async function scrollAncestorFramesIntoView(
  chain: Frame[],
  options?: { timeout?: number },
): Promise<void> {
  for (const frame of chain) {
    const handle = await frame.frameElement().catch(() => null);
    if (!handle) throw new Error(FRAME_DETACHED_ERROR);
    try {
      await handle.scrollIntoViewIfNeeded(options);
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  }
}

export async function clickPlaywrightTarget(
  page: Page,
  target:
    | { frame: Frame; locator: Locator; handle?: undefined; timeout?: number }
    | { frame: Frame; handle: ElementHandle<SVGElement | HTMLElement>; locator?: undefined; timeout?: number },
): Promise<void> {
  const clickTarget = target.handle ?? target.locator;
  const actionOptions = target.timeout !== undefined ? { timeout: target.timeout } : undefined;
  if (target.frame === page.mainFrame()) {
    await clickTarget.click(actionOptions);
    return;
  }

  // Collect ancestor frames top-down and detect iframe border/padding where
  // Playwright's built-in OOPIF hit-test can drift off-center by border+padding.
  const chain = collectAncestorFrames(page, target.frame);

  let hasFrameInset = false;
  for (const frame of chain) {
    const handle = await frame.frameElement().catch(() => null);
    if (!handle) continue;
    try {
      const inset = await handle.evaluate((node) => {
        const el = node as Element;
        const s = getComputedStyle(el);
        return (
          (parseFloat(s.borderLeftWidth || "0") || 0) > 0
          || (parseFloat(s.borderTopWidth || "0") || 0) > 0
          || (parseFloat(s.paddingLeft || "0") || 0) > 0
          || (parseFloat(s.paddingTop || "0") || 0) > 0
        );
      });
      if (inset) {
        hasFrameInset = true;
        break;
      }
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  }

  if (!hasFrameInset) {
    await clickTarget.click(actionOptions);
    return;
  }

  await scrollAncestorFramesIntoView(chain, actionOptions);
  await clickTarget.scrollIntoViewIfNeeded(actionOptions);

  const inspectLocalTarget = (el: Element) => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const inViewport = x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight;
    const docHit = inViewport ? document.elementFromPoint(x, y) : null;
    let hitMatches = Boolean(docHit && (docHit === el || el.contains(docHit) || docHit.contains(el)));
    if (!hitMatches && inViewport && typeof el.getRootNode === "function") {
      const root = el.getRootNode();
      if (root instanceof ShadowRoot) {
        const host = root.host;
        const hostMatches = Boolean(docHit && (docHit === host || host.contains(docHit) || docHit.contains(host)));
        const shadowHit = typeof root.elementFromPoint === "function" ? root.elementFromPoint(x, y) : null;
        hitMatches = hostMatches && Boolean(shadowHit && (shadowHit === el || el.contains(shadowHit) || shadowHit.contains(el)));
      }
    }
    return { x, y, width: r.width, height: r.height, inViewport, hitMatches };
  };
  const local = target.handle
    ? await target.handle.evaluate(inspectLocalTarget)
    : await target.locator.evaluate(inspectLocalTarget);
  if (!Number.isFinite(local.x) || !Number.isFinite(local.y) || local.width <= 0 || local.height <= 0) {
    throw new Error("Element is not visible.");
  }
  if (!local.inViewport || !local.hitMatches) {
    throw new Error(ELEMENT_OBSCURED_ERROR);
  }

  let x = local.x;
  let y = local.y;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const frame = chain[index]!;
    const handle = await frame.frameElement().catch(() => null);
    if (!handle) throw new Error(FRAME_DETACHED_ERROR);
    try {
      const projected = await handle.evaluate((node, point) => {
        const el = node as Element;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const parentX = r.left + (parseFloat(s.borderLeftWidth || "0") || 0) + (parseFloat(s.paddingLeft || "0") || 0) + point.x;
        const parentY = r.top + (parseFloat(s.borderTopWidth || "0") || 0) + (parseFloat(s.paddingTop || "0") || 0) + point.y;
        const inBounds = parentX >= Math.max(0, r.left)
          && parentY >= Math.max(0, r.top)
          && parentX <= Math.min(window.innerWidth, r.right)
          && parentY <= Math.min(window.innerHeight, r.bottom);
        const hit = inBounds ? document.elementFromPoint(parentX, parentY) : null;
        const hitMatches = Boolean(hit && (hit === el || el.contains(hit)));
        return { x: parentX, y: parentY, inBounds, hitMatches };
      }, { x, y });
      if (!projected.inBounds || !projected.hitMatches) {
        throw new Error(ELEMENT_OBSCURED_ERROR);
      }
      x = projected.x;
      y = projected.y;
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  }

  await page.mouse.click(Math.round(x), Math.round(y));
}

export async function scrollPlaywrightFrame(
  page: Page,
  input: { frame?: string; ref?: string; selector?: string; deltaY?: number },
): Promise<void> {
  const parsed = parseElementRef(input.ref);
  if (!input.frame && !parsed?.frameId && !input.ref && !input.selector) {
    await page.mouse.wheel(0, input.deltaY ?? 720);
    return;
  }
  const resolved = await resolvePlaywrightFrameTarget(page, {
    ...(input.frame ? { frame: input.frame } : {}),
    ...(input.ref ? { ref: input.ref } : {}),
    ...(input.selector ? { selector: input.selector } : {}),
  });
  const intoView = Boolean(resolved.locator) && input.deltaY === undefined;
  if (intoView && resolved.locator) {
    if (resolved.frame !== page.mainFrame()) {
      await scrollAncestorFramesIntoView(collectAncestorFrames(page, resolved.frame));
    }
    await resolved.locator.scrollIntoViewIfNeeded();
    return;
  }
  await resolved.frame.evaluate(({ ref, selector, deltaY }) => {
    const overflowScroll = (value: string) => value === "auto" || value === "scroll" || value === "overlay";
    const canScroll = (element: Element | null): element is HTMLElement => {
      if (!element || element.nodeType !== 1) return false;
      const style = getComputedStyle(element);
      const vertical = overflowScroll(style.overflowY) && element.scrollHeight > element.clientHeight + 1;
      const horizontal = overflowScroll(style.overflowX) && element.scrollWidth > element.clientWidth + 1;
      return vertical || horizontal;
    };
    let start: Element | null = null;
    if (ref) start = document.querySelector(`[data-piora-ref="${ref}"]`);
    else if (selector) start = document.querySelector(selector);
    let current = start;
    let scroller: Element | null = null;
    while (current && current !== document.documentElement && current !== document.body) {
      if (canScroll(current)) {
        scroller = current;
        break;
      }
      current = current.parentElement;
    }
    if (!scroller) {
      if (canScroll(document.body)) scroller = document.body;
      else if (canScroll(document.documentElement)) scroller = document.documentElement;
      else scroller = document.scrollingElement || document.documentElement;
    }
    scroller?.scrollBy({ left: 0, top: deltaY, behavior: "instant" });
  }, {
    ref: resolved.localRef ?? null,
    selector: input.selector ?? null,
    deltaY: input.deltaY ?? 720,
  });
}
