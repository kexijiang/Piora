/**
 * Desktop CDP multi-frame & OOPIF manager.
 * Uses flat CDP sessions (`Target.setAutoAttach` + per-session `sendCommand`) and
 * per-frame isolated V8 worlds (`Page.createIsolatedWorld`) so page JS cannot see
 * or forge element refs.
 */

import {
  FRAME_DETACHED_ERROR,
  MAX_FRAME_DEPTH,
  deriveFrameOrigin,
  isCrossOriginFrame,
  type FrameDescriptor,
} from "./frame-logic.js";

export interface CdpEventPayload {
  method: string;
  params?: unknown;
  sessionId?: string;
}

export interface FrameCdpBridge {
  send(tabId: string, method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  onCdpEvent?(tabId: string, handler: (event: CdpEventPayload) => void): () => void;
  log?: { warn(message: string, details?: unknown): void };
}

interface RawCdpFrame {
  id: string;
  parentId?: string;
  loaderId?: string;
  name: string;
  url: string;
  securityOrigin?: string;
  cdpSessionId?: string;
}

interface CdpFrameTreeNode {
  frame?: {
    id?: unknown;
    parentId?: unknown;
    loaderId?: unknown;
    name?: unknown;
    url?: unknown;
    securityOrigin?: unknown;
  };
  childFrames?: unknown;
}

interface WorldHandle {
  contextId: number;
  uniqueId?: string;
  sessionId?: string;
}

interface TabFrameState {
  watched: boolean;
  unsubscribe?: () => void;
  autoAttachSessions: Set<string>;
  pageEnabledSessions: Set<string>;
  domEnabledSessions: Set<string>;
  runtimeEnabledSessions: Set<string>;
  oopifSessions: Map<string, { sessionId: string; targetId: string; url: string }>;
  isolatedWorlds: Map<string, WorldHandle>;
  mainWorlds: Map<string, WorldHandle>;
  frames: FrameDescriptor[];
  shortIdsByCdpId: Map<string, string>;
  nextChildShortId: number;
}

const ROOT_SESSION_KEY = "";
const ISOLATED_WORLD_NAME = "piora-agent";
const SANDBOX_NO_SCRIPTS_REASON = "sandboxed iframe without allow-scripts";

interface InheritedSandbox {
  blocksScripts: boolean;
  opaqueOrigin: boolean;
}

function parseSandboxRestrictions(sandboxAttr: string | null | undefined): InheritedSandbox {
  if (sandboxAttr === null || sandboxAttr === undefined) {
    return { blocksScripts: false, opaqueOrigin: false };
  }
  const tokens = new Set(
    sandboxAttr
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean),
  );
  return {
    blocksScripts: !tokens.has("allow-scripts"),
    opaqueOrigin: !tokens.has("allow-same-origin"),
  };
}

const CHILD_ACTIVE_ELEMENT_PASSWORD_SCRIPT = `(() => {
  if (!document.hasFocus || !document.hasFocus()) return { focused: false };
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
    } catch {
      return { ok: false };
    }
  };
  let current = document.activeElement || null;
  if (!current) return { focused: true, password: null, reason: "no-focus" };
  for (let depth = 0; current && depth < 8; depth += 1) {
    const shadow = current.shadowRoot;
    if (shadow && shadow.activeElement && shadow.activeElement !== current) {
      current = shadow.activeElement;
      continue;
    }
    const tag = String(current.tagName || "").toLowerCase();
    if (tag === "iframe" || tag === "frame") {
      const nested = frameFocus(current);
      if (!nested.ok) return { focused: true, password: null, reason: "inaccessible-frame" };
      if (nested.child && nested.child !== current) {
        current = nested.child;
        continue;
      }
      return { focused: true, password: null, reason: "no-focus" };
    }
    break;
  }
  if (!current || current.nodeType !== 1) return { focused: true, password: null, reason: "unconfirmed" };
  if (!isEditableTextTarget(current)) return { focused: true, password: null, reason: "non-editable" };
  return { focused: true, password: isPasswordInput(current) };
})()`;

function sessionKey(sessionId?: string): string {
  return sessionId ?? ROOT_SESSION_KEY;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

function isContextDestroyedError(error: unknown): boolean {
  return /cannot find context|execution context was destroyed/i.test(errorMessage(error));
}

function isFrameDetachedError(error: unknown): boolean {
  return /no frame|frame.*not found|session with given id|target closed|inspected target navigated|detached/i.test(errorMessage(error));
}

function isBoxModelUnavailableError(error: unknown): boolean {
  return /could not compute box model|node is not rendered|no node with given id|could not find node/i.test(errorMessage(error));
}

function quadBounds(quad: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!Array.isArray(quad) || quad.length < 8) return null;
  const nums = quad.slice(0, 8).map((v) => Number(v));
  if (nums.some((v) => !Number.isFinite(v))) return null;
  const xs = [nums[0]!, nums[2]!, nums[4]!, nums[6]!];
  const ys = [nums[1]!, nums[3]!, nums[5]!, nums[7]!];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function collectFrameTreeNodes(
  node: unknown,
  cdpSessionId: string | undefined,
  sink: Map<string, RawCdpFrame>,
  order: string[],
): void {
  if (!node || typeof node !== "object") return;
  const candidate = node as CdpFrameTreeNode;
  const frame = candidate.frame;
  if (!frame || typeof frame !== "object" || typeof frame.id !== "string" || !frame.id) return;
  const entry: RawCdpFrame = {
    id: frame.id,
    ...(typeof frame.parentId === "string" && frame.parentId ? { parentId: frame.parentId } : {}),
    ...(typeof frame.loaderId === "string" && frame.loaderId ? { loaderId: frame.loaderId } : {}),
    name: typeof frame.name === "string" ? frame.name : "",
    url: typeof frame.url === "string" ? frame.url : "",
    ...(typeof frame.securityOrigin === "string" ? { securityOrigin: frame.securityOrigin } : {}),
    ...(cdpSessionId ? { cdpSessionId } : {}),
  };
  if (!sink.has(frame.id)) order.push(frame.id);
  // Prefer the OOPIF session owning this frame when both parent and child report the id.
  if (!sink.has(frame.id) || cdpSessionId) {
    sink.set(frame.id, entry);
  }
  if (Array.isArray(candidate.childFrames)) {
    for (const child of candidate.childFrames) {
      collectFrameTreeNodes(child, cdpSessionId, sink, order);
    }
  }
}

export class BrowserFrameRegistry {
  private readonly bridge: FrameCdpBridge;
  private readonly tabs = new Map<string, TabFrameState>();

  constructor(bridge: FrameCdpBridge) {
    this.bridge = bridge;
  }

  private stateOf(tabId: string): TabFrameState {
    const existing = this.tabs.get(tabId);
    if (existing) return existing;
    const created: TabFrameState = {
      watched: false,
      autoAttachSessions: new Set(),
      pageEnabledSessions: new Set(),
      domEnabledSessions: new Set(),
      runtimeEnabledSessions: new Set(),
      oopifSessions: new Map(),
      isolatedWorlds: new Map(),
      mainWorlds: new Map(),
      frames: [],
      shortIdsByCdpId: new Map(),
      nextChildShortId: 1,
    };
    this.tabs.set(tabId, created);
    return created;
  }

  watchTab(tabId: string): void {
    const state = this.stateOf(tabId);
    if (state.watched || !this.bridge.onCdpEvent) return;
    state.watched = true;
    state.unsubscribe = this.bridge.onCdpEvent(tabId, (event) => this.handleCdpEvent(tabId, event));
  }

  /** Invalidates cached snapshot descriptors and world handles while keeping CDP listeners attached. */
  invalidateSnapshot(tabId: string): void {
    const state = this.tabs.get(tabId);
    if (!state) return;
    state.frames = [];
    state.isolatedWorlds.clear();
    state.mainWorlds.clear();
  }

  /** Clears all per-tab CDP frame state (on detach, crash, discard, or tab close). */
  clearTab(tabId: string): void {
    const state = this.tabs.get(tabId);
    if (!state) return;
    state.unsubscribe?.();
    this.tabs.delete(tabId);
  }

  clearAll(): void {
    for (const tabId of [...this.tabs.keys()]) this.clearTab(tabId);
  }

  cachedFrames(tabId: string): readonly FrameDescriptor[] {
    return this.tabs.get(tabId)?.frames ?? [];
  }

  private handleCdpEvent(tabId: string, event: CdpEventPayload): void {
    const state = this.tabs.get(tabId);
    if (!state) return;
    const eventSessionId = event.sessionId || undefined;
    const params = (event.params && typeof event.params === "object")
      ? event.params as Record<string, unknown>
      : undefined;
    if (!params) return;

    if (event.method === "Target.attachedToTarget") {
      const attachedSessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const targetInfo = (params.targetInfo && typeof params.targetInfo === "object")
        ? params.targetInfo as Record<string, unknown>
        : undefined;
      const targetType = typeof targetInfo?.type === "string" ? targetInfo.type : "";
      const targetId = typeof targetInfo?.targetId === "string" ? targetInfo.targetId : "";
      const url = typeof targetInfo?.url === "string" ? targetInfo.url : "";
      if (attachedSessionId && targetId && targetType === "iframe") {
        state.oopifSessions.set(attachedSessionId, { sessionId: attachedSessionId, targetId, url });
      }
      return;
    }

    if (event.method === "Target.detachedFromTarget") {
      const detachedSessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      if (!detachedSessionId) return;
      state.oopifSessions.delete(detachedSessionId);
      state.autoAttachSessions.delete(detachedSessionId);
      state.pageEnabledSessions.delete(detachedSessionId);
      state.domEnabledSessions.delete(detachedSessionId);
      state.runtimeEnabledSessions.delete(detachedSessionId);
      for (const [frameId, handle] of state.isolatedWorlds) {
        if (handle.sessionId === detachedSessionId) state.isolatedWorlds.delete(frameId);
      }
      for (const [frameId, handle] of state.mainWorlds) {
        if (handle.sessionId === detachedSessionId) state.mainWorlds.delete(frameId);
      }
      return;
    }

    if (event.method === "Runtime.executionContextCreated") {
      const context = (params.context && typeof params.context === "object")
        ? params.context as Record<string, unknown>
        : undefined;
      const contextId = typeof context?.id === "number" ? context.id : undefined;
      const uniqueId = typeof context?.uniqueId === "string" && context.uniqueId ? context.uniqueId : undefined;
      const auxData = (context?.auxData && typeof context.auxData === "object")
        ? context.auxData as Record<string, unknown>
        : undefined;
      const frameId = typeof auxData?.frameId === "string" ? auxData.frameId : "";
      const isDefault = auxData?.isDefault === true;
      if (contextId !== undefined && frameId && isDefault) {
        state.mainWorlds.set(frameId, {
          contextId,
          ...(uniqueId ? { uniqueId } : {}),
          ...(eventSessionId ? { sessionId: eventSessionId } : {}),
        });
      }
      return;
    }

    if (event.method === "Runtime.executionContextDestroyed") {
      const contextId = typeof params.executionContextId === "number" ? params.executionContextId : undefined;
      if (contextId === undefined) return;
      for (const [frameId, handle] of state.isolatedWorlds) {
        if (handle.contextId === contextId && handle.sessionId === eventSessionId) {
          state.isolatedWorlds.delete(frameId);
        }
      }
      for (const [frameId, handle] of state.mainWorlds) {
        if (handle.contextId === contextId && handle.sessionId === eventSessionId) {
          state.mainWorlds.delete(frameId);
        }
      }
      return;
    }

    if (event.method === "Runtime.executionContextsCleared") {
      for (const [frameId, handle] of state.isolatedWorlds) {
        if (handle.sessionId === eventSessionId) state.isolatedWorlds.delete(frameId);
      }
      for (const [frameId, handle] of state.mainWorlds) {
        if (handle.sessionId === eventSessionId) state.mainWorlds.delete(frameId);
      }
      return;
    }

    if (event.method === "Page.frameNavigated") {
      const frame = (params.frame && typeof params.frame === "object")
        ? params.frame as Record<string, unknown>
        : undefined;
      const frameId = typeof frame?.id === "string" ? frame.id : "";
      if (frameId) {
        state.isolatedWorlds.delete(frameId);
        state.mainWorlds.delete(frameId);
      }
      return;
    }

    if (event.method === "Page.frameDetached") {
      const frameId = typeof params.frameId === "string" ? params.frameId : "";
      if (frameId) {
        state.isolatedWorlds.delete(frameId);
        state.mainWorlds.delete(frameId);
      }
    }
  }

  private async ensureAutoAttach(tabId: string, cdpSessionId?: string): Promise<void> {
    const state = this.stateOf(tabId);
    const key = sessionKey(cdpSessionId);
    if (state.autoAttachSessions.has(key)) return;
    try {
      await this.bridge.send(
        tabId,
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        cdpSessionId,
      );
      state.autoAttachSessions.add(key);
    } catch {
      // Hosts without flat target auto-attach still support same-process Page.getFrameTree.
    }
  }

  private async ensurePageEnabled(tabId: string, cdpSessionId?: string): Promise<void> {
    const state = this.stateOf(tabId);
    const key = sessionKey(cdpSessionId);
    if (state.pageEnabledSessions.has(key)) return;
    try {
      await this.bridge.send(tabId, "Page.enable", {}, cdpSessionId);
      state.pageEnabledSessions.add(key);
    } catch {
      // Optional on mock hosts.
    }
  }

  private async ensureDomEnabled(tabId: string, cdpSessionId?: string): Promise<void> {
    const state = this.stateOf(tabId);
    const key = sessionKey(cdpSessionId);
    if (state.domEnabledSessions.has(key)) return;
    try {
      await this.bridge.send(tabId, "DOM.enable", {}, cdpSessionId);
      state.domEnabledSessions.add(key);
    } catch {
      // Optional on mock hosts.
    }
  }

  private async ensureRuntimeEnabled(tabId: string, cdpSessionId?: string): Promise<void> {
    const state = this.stateOf(tabId);
    const key = sessionKey(cdpSessionId);
    if (state.runtimeEnabledSessions.has(key)) return;
    await this.bridge.send(tabId, "Runtime.enable", {}, cdpSessionId);
    state.runtimeEnabledSessions.add(key);
  }

  /**
   * Discovers the full same-process + cross-origin OOPIF frame tree for `tabId`.
   * Returns `null` if the host does not implement `Page.getFrameTree` (e.g. unit-test FakeHost).
   */
  async discoverFrames(tabId: string): Promise<FrameDescriptor[] | null> {
    this.watchTab(tabId);
    const state = this.stateOf(tabId);
    await this.ensureAutoAttach(tabId, undefined);

    // Recursively auto-attach nested OOPIFs (A -> B -> C).
    for (let pass = 0; pass < MAX_FRAME_DEPTH + 2; pass += 1) {
      const pending = [...state.oopifSessions.keys()].filter((sid) => !state.autoAttachSessions.has(sid));
      if (!pending.length) break;
      for (const sid of pending) {
        await this.ensureAutoAttach(tabId, sid);
      }
    }

    await this.ensurePageEnabled(tabId, undefined);
    const rootTreeRaw = await this.bridge.send(tabId, "Page.getFrameTree", {}, undefined).catch(() => null);
    const rootTree = (rootTreeRaw && typeof rootTreeRaw === "object")
      ? (rootTreeRaw as { frameTree?: unknown }).frameTree
      : undefined;
    if (!rootTree || typeof rootTree !== "object" || !(rootTree as CdpFrameTreeNode).frame?.id) {
      return null;
    }

    const rawById = new Map<string, RawCdpFrame>();
    const discoveryOrder: string[] = [];
    collectFrameTreeNodes(rootTree, undefined, rawById, discoveryOrder);

    const rootCdpId = (rootTree as CdpFrameTreeNode).frame!.id as string;
    const staleSessions: string[] = [];
    for (const sid of [...state.oopifSessions.keys()]) {
      await this.ensurePageEnabled(tabId, sid);
      try {
        const subRaw = await this.bridge.send(tabId, "Page.getFrameTree", {}, sid);
        const subTree = (subRaw && typeof subRaw === "object")
          ? (subRaw as { frameTree?: unknown }).frameTree
          : undefined;
        if (subTree) collectFrameTreeNodes(subTree, sid, rawById, discoveryOrder);
      } catch (error) {
        if (isFrameDetachedError(error)) staleSessions.push(sid);
      }
    }
    for (const sid of staleSessions) {
      state.oopifSessions.delete(sid);
      state.autoAttachSessions.delete(sid);
      state.pageEnabledSessions.delete(sid);
      state.domEnabledSessions.delete(sid);
      state.runtimeEnabledSessions.delete(sid);
    }

    // Group children by parentId in discovery order.
    const childrenByParent = new Map<string, string[]>();
    for (const id of discoveryOrder) {
      if (id === rootCdpId) continue;
      const raw = rawById.get(id);
      if (!raw) continue;
      const parentCdpId = raw.parentId && rawById.has(raw.parentId) ? raw.parentId : rootCdpId;
      let bucket = childrenByParent.get(parentCdpId);
      if (!bucket) {
        bucket = [];
        childrenByParent.set(parentCdpId, bucket);
      }
      if (!bucket.includes(id)) bucket.push(id);
    }

    const rootRaw = rawById.get(rootCdpId)!;
    const mainOrigin = deriveFrameOrigin(rootRaw.url, rootRaw.securityOrigin);
    const descriptors: FrameDescriptor[] = [];
    const visited = new Set<string>();

    const walk = async (
      cdpId: string,
      parentDescriptor: FrameDescriptor | undefined,
      depth: number,
      precomputedOwner?: { visible: boolean; sandbox?: string },
      parentSandbox: InheritedSandbox = { blocksScripts: false, opaqueOrigin: false },
    ): Promise<void> => {
      if (visited.has(cdpId) || depth > MAX_FRAME_DEPTH) return;
      visited.add(cdpId);
      const raw = rawById.get(cdpId);
      if (!raw) return;

      let shortId: string;
      if (depth === 0) {
        shortId = "f0";
      } else {
        const existingShortId = state.shortIdsByCdpId.get(raw.id);
        if (existingShortId) {
          shortId = existingShortId;
        } else {
          shortId = `f${state.nextChildShortId}`;
          state.nextChildShortId += 1;
          state.shortIdsByCdpId.set(raw.id, shortId);
        }
      }

      let visible = true;
      let sandboxAttr: string | undefined;
      if (parentDescriptor) {
        if (!parentDescriptor.visible) {
          visible = false;
        } else if (precomputedOwner !== undefined) {
          visible = precomputedOwner.visible;
          sandboxAttr = precomputedOwner.sandbox;
        } else {
          const ownerInfo = await this.inspectChildFrameOwner(tabId, parentDescriptor.cdpSessionId, raw.id);
          visible = ownerInfo.visible;
          sandboxAttr = ownerInfo.sandbox;
        }
      }

      const ownSandbox = parseSandboxRestrictions(sandboxAttr);
      const effectiveSandbox: InheritedSandbox = depth === 0
        ? { blocksScripts: false, opaqueOrigin: false }
        : {
            blocksScripts: parentSandbox.blocksScripts || ownSandbox.blocksScripts,
            opaqueOrigin: parentSandbox.opaqueOrigin || ownSandbox.opaqueOrigin,
          };

      const origin = depth === 0
        ? mainOrigin
        : effectiveSandbox.opaqueOrigin
          ? "null"
          : deriveFrameOrigin(raw.url, raw.securityOrigin, parentDescriptor?.origin);
      const crossOrigin = depth === 0 ? false : isCrossOriginFrame(mainOrigin, origin);
      const inaccessibleReason = depth > 0 && effectiveSandbox.blocksScripts
        ? SANDBOX_NO_SCRIPTS_REASON
        : undefined;

      const descriptor: FrameDescriptor = {
        id: shortId,
        cdpFrameId: raw.id,
        ...(raw.loaderId ? { loaderId: raw.loaderId } : {}),
        ...(parentDescriptor ? { parentId: parentDescriptor.id } : {}),
        depth,
        name: raw.name,
        url: raw.url,
        origin,
        crossOrigin,
        ...(raw.cdpSessionId ? { cdpSessionId: raw.cdpSessionId } : {}),
        visible,
        ...(inaccessibleReason ? { inaccessibleReason } : {}),
      };
      descriptors.push(descriptor);

      const children = childrenByParent.get(cdpId) ?? [];
      if (children.length > 0) {
        if (depth >= MAX_FRAME_DEPTH) {
          if (children.some((childId) => !visited.has(childId))) {
            descriptor.depthTruncated = true;
          }
          return;
        }
        const inspected = await Promise.all(children.map(async (childId, orderIndex) => {
          const info = descriptor.visible
            ? await this.inspectChildFrameOwner(tabId, descriptor.cdpSessionId, childId)
            : { visible: false };
          return { childId, orderIndex, ...info };
        }));
        // Order visible sibling frames ahead of hidden ones, then by visual
        // top-to-bottom / left-to-right position so async OOPIF attach order
        // never shuffles f1/f2 numbering.
        inspected.sort((a, b) => {
          const visDiff = Number(b.visible) - Number(a.visible);
          if (visDiff !== 0) return visDiff;
          if (a.y !== undefined && b.y !== undefined && Math.abs(a.y - b.y) > 1) return a.y - b.y;
          if (a.x !== undefined && b.x !== undefined && Math.abs(a.x - b.x) > 1) return a.x - b.x;
          return a.orderIndex - b.orderIndex;
        });
        for (const child of inspected) {
          await walk(
            child.childId,
            descriptor,
            depth + 1,
            { visible: child.visible, ...(child.sandbox !== undefined ? { sandbox: child.sandbox } : {}) },
            effectiveSandbox,
          );
        }
      }
    };

    await walk(rootCdpId, undefined, 0);
    state.frames = descriptors;
    return descriptors;
  }

  private async inspectChildFrameOwner(
    tabId: string,
    parentSessionId: string | undefined,
    childCdpFrameId: string,
  ): Promise<{ visible: boolean; x?: number; y?: number; sandbox?: string }> {
    await this.ensureDomEnabled(tabId, parentSessionId);
    let backendNodeId: number | undefined;
    try {
      const owner = await this.bridge.send(
        tabId,
        "DOM.getFrameOwner",
        { frameId: childCdpFrameId },
        parentSessionId,
      ) as { backendNodeId?: unknown } | null;
      if (typeof owner?.backendNodeId === "number" && owner.backendNodeId > 0) {
        backendNodeId = owner.backendNodeId;
      }
    } catch (error) {
      if (isBoxModelUnavailableError(error) || isFrameDetachedError(error)) return { visible: false };
      return { visible: true };
    }
    if (!backendNodeId) return { visible: true };

    let x: number | undefined;
    let y: number | undefined;
    try {
      const box = await this.bridge.send(
        tabId,
        "DOM.getBoxModel",
        { backendNodeId },
        parentSessionId,
      ) as { model?: { content?: unknown } } | null;
      const bounds = quadBounds(box?.model?.content);
      if (bounds) {
        if (bounds.width <= 0 || bounds.height <= 0) return { visible: false };
        x = bounds.x;
        y = bounds.y;
      }
    } catch (error) {
      if (isBoxModelUnavailableError(error) || isFrameDetachedError(error)) return { visible: false };
    }

    let sandbox: string | undefined;
    try {
      const resolved = await this.bridge.send(
        tabId,
        "DOM.resolveNode",
        { backendNodeId },
        parentSessionId,
      ) as { object?: { objectId?: unknown } } | null;
      const objectId = typeof resolved?.object?.objectId === "string" ? resolved.object.objectId : "";
      if (objectId) {
        try {
          const vis = await this.bridge.send(
            tabId,
            "Runtime.callFunctionOn",
            {
              objectId,
              functionDeclaration: "function() { const s = getComputedStyle(this); const visible = s.display !== 'none' && s.visibility !== 'hidden' && s.visibility !== 'collapse'; const hasSandbox = typeof this.hasAttribute === 'function' ? this.hasAttribute('sandbox') : false; const sandbox = hasSandbox && typeof this.getAttribute === 'function' ? String(this.getAttribute('sandbox') || '') : null; return { visible, sandbox }; }",
              returnByValue: true,
            },
            parentSessionId,
          ) as { result?: { value?: unknown } } | null;
          const val = vis?.result?.value;
          if (val === false) return { visible: false };
          if (val && typeof val === "object") {
            const record = val as { visible?: unknown; sandbox?: unknown };
            if (typeof record.sandbox === "string") {
              sandbox = record.sandbox;
            }
            if (record.visible === false) {
              return { visible: false, ...(sandbox !== undefined ? { sandbox } : {}) };
            }
          }
        } finally {
          await this.bridge.send(tabId, "Runtime.releaseObject", { objectId }, parentSessionId).catch(() => undefined);
        }
      }
    } catch {
      // Optional check; fall back to box model result.
    }
    return {
      visible: true,
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      ...(sandbox !== undefined ? { sandbox } : {}),
    };
  }

  private async ensureIsolatedWorld(
    tabId: string,
    frame: FrameDescriptor,
    forceCreate = false,
  ): Promise<WorldHandle> {
    this.watchTab(tabId);
    const state = this.stateOf(tabId);
    let handle = forceCreate ? undefined : state.isolatedWorlds.get(frame.cdpFrameId);
    if (!handle || handle.sessionId !== frame.cdpSessionId) {
      const created = await this.bridge.send(
        tabId,
        "Page.createIsolatedWorld",
        { frameId: frame.cdpFrameId, worldName: ISOLATED_WORLD_NAME },
        frame.cdpSessionId,
      ) as { executionContextId?: unknown } | null;
      if (typeof created?.executionContextId !== "number") {
        throw new Error(FRAME_DETACHED_ERROR);
      }
      handle = {
        contextId: created.executionContextId,
        ...(frame.cdpSessionId ? { sessionId: frame.cdpSessionId } : {}),
      };
      state.isolatedWorlds.set(frame.cdpFrameId, handle);
    }
    return handle;
  }

  /**
   * Executes JS inside the isolated world of a specific frame (`Page.createIsolatedWorld`).
   * The page's main world cannot observe `globalThis.__pioraRefs`.
   */
  async executeIsolated(tabId: string, frame: FrameDescriptor, code: string, userGesture?: boolean): Promise<unknown> {
    if (frame.inaccessibleReason) {
      throw new Error(`Frame "${frame.id}" is inaccessible: ${frame.inaccessibleReason}.`);
    }
    this.watchTab(tabId);
    const state = this.stateOf(tabId);

    const runOnce = async (forceCreate: boolean): Promise<unknown> => {
      const handle = await this.ensureIsolatedWorld(tabId, frame, forceCreate);

      const evaluated = await this.bridge.send(
        tabId,
        "Runtime.evaluate",
        {
          contextId: handle.contextId,
          expression: code,
          returnByValue: true,
          ...(userGesture ? { userGesture: true } : {}),
        },
        frame.cdpSessionId,
      ) as {
        result?: { type?: string; value?: unknown; unserializableValue?: string; description?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      } | null;

      if (evaluated?.exceptionDetails) {
        throw new Error(
          evaluated.exceptionDetails.exception?.description
          || evaluated.exceptionDetails.text
          || "Frame script failed.",
        );
      }
      return evaluated?.result?.value;
    };

    try {
      return await runOnce(false);
    } catch (error) {
      if (isContextDestroyedError(error)) {
        state.isolatedWorlds.delete(frame.cdpFrameId);
        try {
          return await runOnce(true);
        } catch (retryError) {
          if (isFrameDetachedError(retryError)) throw new Error(FRAME_DETACHED_ERROR);
          throw retryError;
        }
      }
      if (isFrameDetachedError(error)) {
        state.isolatedWorlds.delete(frame.cdpFrameId);
        throw new Error(FRAME_DETACHED_ERROR);
      }
      throw error;
    }
  }

  /**
   * Executes a user-confirmed JavaScript expression in the target frame's main world (`evaluate`).
   */
  async executeMain(tabId: string, frame: FrameDescriptor, expression: string): Promise<unknown> {
    if (frame.inaccessibleReason) {
      throw new Error(`Frame "${frame.id}" is inaccessible: ${frame.inaccessibleReason}.`);
    }
    this.watchTab(tabId);
    const state = this.stateOf(tabId);
    await this.ensureRuntimeEnabled(tabId, frame.cdpSessionId);

    let handle = state.mainWorlds.get(frame.cdpFrameId);
    if (!handle || handle.sessionId !== frame.cdpSessionId) {
      // Force Runtime to re-emit executionContextCreated events for existing frames.
      await this.bridge.send(tabId, "Runtime.disable", {}, frame.cdpSessionId).catch(() => undefined);
      state.runtimeEnabledSessions.delete(sessionKey(frame.cdpSessionId));
      await this.ensureRuntimeEnabled(tabId, frame.cdpSessionId);
      handle = state.mainWorlds.get(frame.cdpFrameId);
    }
    if (!handle || handle.sessionId !== frame.cdpSessionId) throw new Error(FRAME_DETACHED_ERROR);

    if (frame.loaderId) {
      let treeRaw: unknown;
      try {
        treeRaw = await this.bridge.send(tabId, "Page.getFrameTree", {}, frame.cdpSessionId);
      } catch (error) {
        if (isFrameDetachedError(error)) {
          state.mainWorlds.delete(frame.cdpFrameId);
          throw new Error(FRAME_DETACHED_ERROR);
        }
        throw error;
      }
      const frameTree = (treeRaw && typeof treeRaw === "object")
        ? (treeRaw as { frameTree?: unknown }).frameTree
        : undefined;
      if (frameTree && typeof frameTree === "object") {
        const liveFrames = new Map<string, RawCdpFrame>();
        collectFrameTreeNodes(frameTree, frame.cdpSessionId, liveFrames, []);
        const liveFrame = liveFrames.get(frame.cdpFrameId);
        if (!liveFrame || (liveFrame.loaderId && liveFrame.loaderId !== frame.loaderId)) {
          state.mainWorlds.delete(frame.cdpFrameId);
          throw new Error(FRAME_DETACHED_ERROR);
        }
      }
      if (state.mainWorlds.get(frame.cdpFrameId) !== handle) {
        throw new Error(FRAME_DETACHED_ERROR);
      }
    }

    let evaluated: {
      result?: { type?: string; value?: unknown; unserializableValue?: string; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    } | null;
    try {
      evaluated = await this.bridge.send(
        tabId,
        "Runtime.evaluate",
        {
          ...(handle.uniqueId
            ? { uniqueContextId: handle.uniqueId }
            : { contextId: handle.contextId }),
          expression: `globalThis.eval(${JSON.stringify(expression)})`,
          returnByValue: true,
          awaitPromise: true,
        },
        frame.cdpSessionId,
      ) as {
        result?: { type?: string; value?: unknown; unserializableValue?: string; description?: string };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      } | null;
    } catch (error) {
      if (isContextDestroyedError(error) || isFrameDetachedError(error)) {
        state.mainWorlds.delete(frame.cdpFrameId);
        throw new Error(FRAME_DETACHED_ERROR);
      }
      throw error;
    }

    if (evaluated?.exceptionDetails) {
      throw new Error(
        evaluated.exceptionDetails.exception?.description
        || evaluated.exceptionDetails.text
        || "Frame evaluate failed.",
      );
    }
    const result = evaluated?.result;
    if (!result || result.type === "undefined") return undefined;
    if ("value" in result) return result.value;
    if (result.unserializableValue !== undefined) return result.unserializableValue;
    return result.description;
  }

  private ancestorChain(tabId: string, target: FrameDescriptor, frames?: readonly FrameDescriptor[]): FrameDescriptor[] {
    const list = frames ?? this.cachedFrames(tabId);
    const byId = new Map(list.map((f) => [f.id, f]));
    const chain: FrameDescriptor[] = [];
    let current: FrameDescriptor | undefined = target;
    let guard = 0;
    while (current && guard <= MAX_FRAME_DEPTH + 1) {
      chain.unshift(current);
      current = current.parentId ? byId.get(current.parentId) : undefined;
      guard += 1;
    }
    return chain;
  }

  /**
   * Scrolls each ancestor iframe owner element into view top-down so that
   * subsequent `DOM.getBoxModel` coordinates are inside the viewport.
   */
  async scrollAncestorsIntoView(tabId: string, target: FrameDescriptor, frames?: readonly FrameDescriptor[]): Promise<void> {
    if (target.id === "f0") return;
    const chain = this.ancestorChain(tabId, target, frames);
    for (let index = 1; index < chain.length; index += 1) {
      const parent = chain[index - 1]!;
      const child = chain[index]!;
      await this.ensureDomEnabled(tabId, parent.cdpSessionId);
      try {
        const owner = await this.bridge.send(
          tabId,
          "DOM.getFrameOwner",
          { frameId: child.cdpFrameId },
          parent.cdpSessionId,
        ) as { backendNodeId?: unknown } | null;
        if (typeof owner?.backendNodeId === "number" && owner.backendNodeId > 0) {
          await this.bridge.send(
            tabId,
            "DOM.scrollIntoViewIfNeeded",
            { backendNodeId: owner.backendNodeId },
            parent.cdpSessionId,
          ).catch(() => undefined);
        }
      } catch (error) {
        if (isFrameDetachedError(error)) throw new Error(FRAME_DETACHED_ERROR);
      }
    }
  }

  /**
   * Projects CSS viewport coordinates inside `target` frame up through every ancestor
   * iframe owner's content rect in its real parent document to top-level viewport CSS pixels,
   * rejecting clipped, hidden, obstructed, or unconfirmed ancestor frames.
   */
  async projectPointToViewport(
    tabId: string,
    target: FrameDescriptor,
    localPoint: { x: number; y: number },
    frames?: readonly FrameDescriptor[],
  ): Promise<{ x: number; y: number; sessionPoint?: { sessionId: string; x: number; y: number } }> {
    if (target.id === "f0") return { x: localPoint.x, y: localPoint.y };
    const chain = this.ancestorChain(tabId, target, frames);
    if (chain.length < 2 || chain[0]?.id !== "f0") {
      throw new Error(FRAME_DETACHED_ERROR);
    }
    const state = this.stateOf(tabId);
    const targetSessionId = target.cdpSessionId;
    let sessionPoint: { sessionId: string; x: number; y: number } | undefined;
    let x = localPoint.x;
    let y = localPoint.y;
    for (let index = chain.length - 1; index >= 1; index -= 1) {
      const child = chain[index]!;
      const parent = chain[index - 1]!;
      if (targetSessionId && !sessionPoint && parent.cdpSessionId !== targetSessionId) {
        sessionPoint = { sessionId: targetSessionId, x, y };
      }
      await this.ensureDomEnabled(tabId, parent.cdpSessionId);
      let owner: { backendNodeId?: unknown } | null;
      try {
        owner = await this.bridge.send(
          tabId,
          "DOM.getFrameOwner",
          { frameId: child.cdpFrameId },
          parent.cdpSessionId,
        ) as { backendNodeId?: unknown } | null;
      } catch (error) {
        if (isFrameDetachedError(error)) throw new Error(FRAME_DETACHED_ERROR);
        throw error;
      }
      const backendNodeId = typeof owner?.backendNodeId === "number" ? owner.backendNodeId : 0;
      if (backendNodeId <= 0) throw new Error(FRAME_DETACHED_ERROR);

      const projectOnce = async (forceCreate: boolean): Promise<{ ok: boolean; x?: number; y?: number; reason?: string }> => {
        const handle = await this.ensureIsolatedWorld(tabId, parent, forceCreate);
        const resolved = await this.bridge.send(
          tabId,
          "DOM.resolveNode",
          { backendNodeId, executionContextId: handle.contextId },
          parent.cdpSessionId,
        ) as { object?: { objectId?: unknown } } | null;
        const objectId = typeof resolved?.object?.objectId === "string" ? resolved.object.objectId : "";
        if (!objectId) {
          throw new Error("Target frame visibility could not be confirmed.");
        }
        try {
          const evaluated = await this.bridge.send(
            tabId,
            "Runtime.callFunctionOn",
            {
              objectId,
              functionDeclaration: `function(localX, localY) {
                const doc = this && this.ownerDocument;
                const win = doc && doc.defaultView;
                if (!doc || !win) return { ok: false, reason: "detached" };
                const style = win.getComputedStyle(this);
                if (!style || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
                  return { ok: false, reason: "not-visible" };
                }
                const rect = this.getBoundingClientRect();
                const parsePx = (value) => {
                  const n = Number.parseFloat(value);
                  return Number.isFinite(n) ? n : 0;
                };
                const borderLeft = parsePx(style.borderLeftWidth);
                const borderTop = parsePx(style.borderTopWidth);
                const borderRight = parsePx(style.borderRightWidth);
                const borderBottom = parsePx(style.borderBottomWidth);
                const paddingLeft = parsePx(style.paddingLeft);
                const paddingTop = parsePx(style.paddingTop);
                const paddingRight = parsePx(style.paddingRight);
                const paddingBottom = parsePx(style.paddingBottom);
                const contentLeft = rect.left + borderLeft + paddingLeft;
                const contentTop = rect.top + borderTop + paddingTop;
                const contentWidth = rect.width - borderLeft - borderRight - paddingLeft - paddingRight;
                const contentHeight = rect.height - borderTop - borderBottom - paddingTop - paddingBottom;
                if (!(contentWidth > 0) || !(contentHeight > 0)) {
                  return { ok: false, reason: "not-visible" };
                }
                if (localX < 0 || localY < 0 || localX > contentWidth || localY > contentHeight) {
                  return { ok: false, reason: "clipped" };
                }
                const parentX = contentLeft + localX;
                const parentY = contentTop + localY;
                if (typeof doc.elementFromPoint !== "function") {
                  return { ok: false, reason: "unconfirmed" };
                }
                const root = typeof this.getRootNode === "function" ? this.getRootNode() : doc;
                if (root && root !== doc) {
                  if (typeof root.elementFromPoint !== "function" || root.elementFromPoint(parentX, parentY) !== this) {
                    return { ok: false, reason: "obstructed" };
                  }
                  const host = root.host;
                  const docHit = doc.elementFromPoint(parentX, parentY);
                  if (!host || !docHit || (docHit !== host && !(host.contains && host.contains(docHit)))) {
                    return { ok: false, reason: "obstructed" };
                  }
                } else {
                  const hit = doc.elementFromPoint(parentX, parentY);
                  if (hit !== this) {
                    return { ok: false, reason: "obstructed" };
                  }
                }
                return { ok: true, x: parentX, y: parentY };
              }`,
              arguments: [{ value: x }, { value: y }],
              returnByValue: true,
            },
            parent.cdpSessionId,
          ) as {
            result?: { value?: unknown };
            exceptionDetails?: { text?: string; exception?: { description?: string } };
          } | null;
          if (evaluated?.exceptionDetails) {
            throw new Error(
              evaluated.exceptionDetails.exception?.description
              || evaluated.exceptionDetails.text
              || "Target frame visibility could not be confirmed.",
            );
          }
          const val = evaluated?.result?.value;
          if (!val || typeof val !== "object") {
            return { ok: false, reason: "unconfirmed" };
          }
          return val as { ok: boolean; x?: number; y?: number; reason?: string };
        } finally {
          await this.bridge.send(tabId, "Runtime.releaseObject", { objectId }, parent.cdpSessionId).catch(() => undefined);
        }
      };

      let step: { ok: boolean; x?: number; y?: number; reason?: string };
      try {
        step = await projectOnce(false);
      } catch (error) {
        if (isContextDestroyedError(error)) {
          state.isolatedWorlds.delete(parent.cdpFrameId);
          try {
            step = await projectOnce(true);
          } catch (retryError) {
            if (isBoxModelUnavailableError(retryError)) throw new Error("Target frame is not visible.");
            if (isFrameDetachedError(retryError)) throw new Error(FRAME_DETACHED_ERROR);
            throw retryError;
          }
        } else if (isBoxModelUnavailableError(error)) {
          throw new Error("Target frame is not visible.");
        } else if (isFrameDetachedError(error)) {
          state.isolatedWorlds.delete(parent.cdpFrameId);
          throw new Error(FRAME_DETACHED_ERROR);
        } else {
          throw error;
        }
      }

      if (!step.ok || typeof step.x !== "number" || typeof step.y !== "number") {
        if (step.reason === "detached") throw new Error(FRAME_DETACHED_ERROR);
        if (step.reason === "not-visible") throw new Error("Target frame is not visible.");
        if (step.reason === "clipped") throw new Error("Target frame is clipped or not visible.");
        if (step.reason === "obstructed") throw new Error("Target frame is obstructed.");
        throw new Error("Target frame visibility could not be confirmed.");
      }
      x = step.x;
      y = step.y;
    }
    return sessionPoint ? { x, y, sessionPoint } : { x, y };
  }

  /**
   * Probes child frames when main-frame `document.activeElement` is a cross-origin iframe,
   * returning `{ password: true | false }` only when a focused descendant positively confirms it.
   */
  async probeFocusedChildFrame(
    tabId: string,
    frames: readonly FrameDescriptor[],
    parentId = "f0",
    depth = 0,
  ): Promise<{ password: boolean | null; reason?: string }> {
    if (depth >= MAX_FRAME_DEPTH) return { password: null, reason: "inaccessible-frame" };
    const children = frames.filter((candidate) => candidate.parentId === parentId && candidate.visible);
    for (const child of children) {
      let raw: unknown;
      try {
        raw = await this.executeIsolated(tabId, child, CHILD_ACTIVE_ELEMENT_PASSWORD_SCRIPT);
      } catch {
        continue;
      }
      if (!raw || typeof raw !== "object") continue;
      const probe = raw as { focused?: unknown; password?: unknown; reason?: unknown };
      if (probe.focused !== true) continue;
      if (typeof probe.password === "boolean") return { password: probe.password };
      if (probe.reason === "inaccessible-frame") {
        return this.probeFocusedChildFrame(tabId, frames, child.id, depth + 1);
      }
      return { password: null, reason: typeof probe.reason === "string" ? probe.reason : "unconfirmed" };
    }
    return { password: null, reason: "inaccessible-frame" };
  }
}
