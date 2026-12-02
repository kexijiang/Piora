import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const logic = await jiti.import("../desktop/src/browser-agent-logic.ts");
const frameLogic = await jiti.import("../desktop/src/browser/frame-logic.ts");
const { createBrowserAgentControl } = await jiti.import("../desktop/src/browser-agent-control.ts");

const {
  EVALUATE_PAGE_CHANGED_ERROR,
  PASSWORD_FOCUS_UNCONFIRMED_ERROR,
  PASSWORD_HINT,
  SENSITIVE_PAGE_HINT,
  formatNavigationToken,
  formatSnapshot,
  navigationTokenTabId,
} = logic;

const {
  FRAME_DETACHED_ERROR,
  FRAME_REF_CONFLICT_ERROR,
  buildElementCenterScript,
  buildFrameUploadTargetScript,
  buildSnapshotCollectScript,
  deriveFrameOrigin,
  formatFrameList,
  formatFrameNavigationToken,
  formatFrameRef,
  formatMultiFrameSnapshot,
  isCrossOriginFrame,
  parseElementRef,
  parseFrameNavigationToken,
  resolveFrameTarget,
  safeBrowserRef,
} = frameLogic;

function requestId(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

test("frame ref parsing and formatting accept main and frame-prefixed refs and reject malformed input", () => {
  assert.equal(safeBrowserRef("e12"), "e12");
  assert.equal(safeBrowserRef("f1:e3"), "f1:e3");
  assert.equal(safeBrowserRef("f0:btn_ok-1"), "f0:btn_ok-1");
  assert.equal(safeBrowserRef(undefined), undefined);

  assert.deepEqual(parseElementRef("e5"), { localRef: "e5" });
  assert.deepEqual(parseElementRef("f2:e9"), { frameId: "f2", localRef: "e9" });
  assert.equal(parseElementRef(undefined), null);

  assert.equal(formatFrameRef("f0", "e1"), "e1");
  assert.equal(formatFrameRef("f1", "e1"), "f1:e1");

  for (const invalid of ["   ", "f1:", ":e1", "f1:e1:e2", "e1\" onclick=1", "f99999:e1", "bad ref"]) {
    assert.throws(() => safeBrowserRef(invalid), /Invalid element ref/);
  }
});

test("resolveFrameTarget resolves id, name, URL substring, rejects conflicts and ambiguity", () => {
  const frames = [
    { id: "f0", cdpFrameId: "MAIN", depth: 0, name: "", url: "https://portal.example.test/home", origin: "https://portal.example.test", crossOrigin: false, visible: true },
    { id: "f1", cdpFrameId: "OPS", parentId: "f0", depth: 1, name: "ops-console", url: "https://logs.internal.test/search", origin: "https://logs.internal.test", crossOrigin: true, visible: true },
    { id: "f2", cdpFrameId: "DETAIL", parentId: "f1", depth: 2, name: "detail", url: "https://logs.internal.test/detail/1", origin: "https://logs.internal.test", crossOrigin: true, visible: true },
    { id: "f3", cdpFrameId: "DUP1", parentId: "f0", depth: 1, name: "widget", url: "https://cdn.example.test/a", origin: "https://cdn.example.test", crossOrigin: true, visible: true },
    { id: "f4", cdpFrameId: "DUP2", parentId: "f0", depth: 1, name: "widget", url: "https://cdn.example.test/b", origin: "https://cdn.example.test", crossOrigin: true, visible: true },
  ];

  assert.equal(resolveFrameTarget(frames, {}).frame.id, "f0");
  assert.equal(resolveFrameTarget(frames, { frame: "main" }).frame.id, "f0");
  assert.equal(resolveFrameTarget(frames, { frame: "top" }).frame.id, "f0");
  assert.equal(resolveFrameTarget(frames, { frame: "f1" }).frame.id, "f1");
  assert.equal(resolveFrameTarget(frames, { frame: "ops-console" }).frame.id, "f1");
  assert.equal(resolveFrameTarget(frames, { frame: "OPS-CONSOLE" }).frame.id, "f1");
  assert.equal(resolveFrameTarget(frames, { frame: "/detail/1" }).frame.id, "f2");

  assert.deepEqual(resolveFrameTarget(frames, { ref: "f2:e4" }), { frame: frames[2], localRef: "e4" });
  assert.deepEqual(resolveFrameTarget(frames, { frame: "ops-console", ref: "f1:e2" }), { frame: frames[1], localRef: "e2" });
  assert.deepEqual(resolveFrameTarget(frames, { frame: "f1", ref: "e2" }), { frame: frames[1], localRef: "e2" });

  assert.throws(() => resolveFrameTarget(frames, { frame: "f2", ref: "f1:e2" }), new RegExp(FRAME_REF_CONFLICT_ERROR.replace(".", "\\.")));
  assert.throws(() => resolveFrameTarget(frames, { frame: "widget" }), /matched multiple frames \(f3, f4\)/);
  assert.throws(() => resolveFrameTarget(frames, { frame: "cdn.example.test" }), /matched multiple frames \(f3, f4\)/);
  assert.throws(() => resolveFrameTarget(frames, { frame: "f9" }), /Frame "f9" was not found/);
});

test("frame navigation token stays identical for f0 and binds child frame id + URL while preserving tab id", () => {
  const base = formatNavigationToken("tab-7", 3, "https://portal.example.test/#app");
  const mainFrame = { id: "f0", cdpFrameId: "MAIN", url: "https://portal.example.test/#app" };
  const childFrame = { id: "f1", cdpFrameId: "CHILD/1", url: "https://ops.internal.test/log?q=a#top" };

  assert.equal(formatFrameNavigationToken(base, mainFrame), base);
  assert.deepEqual(parseFrameNavigationToken(base), { baseToken: base });

  const childToken = formatFrameNavigationToken(base, childFrame);
  assert.equal(navigationTokenTabId(childToken), "tab-7");
  assert.deepEqual(parseFrameNavigationToken(childToken), {
    baseToken: base,
    cdpFrameId: "CHILD/1",
    frameUrl: "https://ops.internal.test/log?q=a#top",
  });
});

test("frame navigation token embeds and parses optional loaderId for child frames while keeping f0 unchanged", () => {
  const base = formatNavigationToken("tab-7", 3, "https://portal.example.test/#app");
  const mainWithLoader = { id: "f0", cdpFrameId: "MAIN", loaderId: "LOADER/MAIN", url: "https://portal.example.test/#app" };
  const childWithoutLoader = { id: "f1", cdpFrameId: "CHILD/1", url: "https://ops.internal.test/log?q=a#top" };
  const childWithLoader = { id: "f1", cdpFrameId: "CHILD/1", loaderId: "LOADER/1%20A", url: "https://ops.internal.test/log?q=a#top" };

  assert.equal(formatFrameNavigationToken(base, mainWithLoader), base);
  assert.deepEqual(parseFrameNavigationToken(base), { baseToken: base });

  const tokenWithoutLoader = formatFrameNavigationToken(base, childWithoutLoader);
  assert.deepEqual(parseFrameNavigationToken(tokenWithoutLoader), {
    baseToken: base,
    cdpFrameId: "CHILD/1",
    frameUrl: "https://ops.internal.test/log?q=a#top",
  });

  const tokenWithLoader = formatFrameNavigationToken(base, childWithLoader);
  assert.notEqual(tokenWithLoader, tokenWithoutLoader);
  assert.equal(navigationTokenTabId(tokenWithLoader), "tab-7");
  assert.deepEqual(parseFrameNavigationToken(tokenWithLoader), {
    baseToken: base,
    cdpFrameId: "CHILD/1",
    loaderId: "LOADER/1%20A",
    frameUrl: "https://ops.internal.test/log?q=a#top",
  });
});

test("deriveFrameOrigin and isCrossOriginFrame classify same-origin, cross-origin, inherited srcdoc, and opaque sandbox origins", () => {
  const mainOrigin = deriveFrameOrigin("https://portal.example.test/app");
  assert.equal(mainOrigin, "https://portal.example.test");
  assert.equal(isCrossOriginFrame(mainOrigin, deriveFrameOrigin("https://portal.example.test/sub")), false);
  assert.equal(isCrossOriginFrame(mainOrigin, deriveFrameOrigin("about:srcdoc", undefined, mainOrigin)), false);
  assert.equal(isCrossOriginFrame(mainOrigin, deriveFrameOrigin("https://ops.internal.test/")), true);
  assert.equal(isCrossOriginFrame(mainOrigin, deriveFrameOrigin("about:srcdoc", "null", mainOrigin)), true);
});

test("formatMultiFrameSnapshot matches formatSnapshot on single-frame pages and formats nested, hidden, and inaccessible frames", () => {
  const main = { id: "f0", cdpFrameId: "MAIN", depth: 0, name: "", url: "https://example.test/", origin: "https://example.test", crossOrigin: false, visible: true };
  const nodes = [{ ref: "e1", tag: "button", role: "", name: "Continue" }];

  const single = formatMultiFrameSnapshot({
    title: "Home",
    url: main.url,
    frames: [main],
    sections: [{ frame: main, title: "Home", url: main.url, nodes, truncated: false, passwordField: false, visibleText: "Home" }],
  });
  assert.equal(single, formatSnapshot({ title: "Home", url: main.url, nodes, truncated: false, passwordField: false }));

  const child1 = { id: "f1", cdpFrameId: "F1", parentId: "f0", depth: 1, name: "ops", url: "https://ops.test/q", origin: "https://ops.test", crossOrigin: true, visible: true };
  const child2 = { id: "f2", cdpFrameId: "F2", parentId: "f1", depth: 2, name: "sandboxed", url: "https://pay.test/card", origin: "null", crossOrigin: true, visible: true, inaccessibleReason: "sandboxed" };
  const child3 = { id: "f3", cdpFrameId: "F3", parentId: "f0", depth: 1, name: "pixel", url: "https://track.test/", origin: "https://track.test", crossOrigin: true, visible: false };

  const treeText = formatFrameList([main, child1, child2, child3]);
  assert.match(treeText, /^- f0 \(main\): https:\/\/example\.test\//m);
  assert.match(treeText, /^  - f1 \(iframe name="ops", cross-origin\): https:\/\/ops\.test\/q/m);
  assert.match(treeText, /^    - f2 \(iframe name="sandboxed", cross-origin, inaccessible: sandboxed\): https:\/\/pay\.test\/card/m);
  assert.match(treeText, /^  - f3 \(iframe name="pixel", cross-origin, hidden\): https:\/\/track\.test\//m);

  const multi = formatMultiFrameSnapshot({
    title: "Portal",
    url: main.url,
    frames: [main, child1, child2, child3],
    sections: [
      { frame: main, title: "Portal", url: main.url, nodes, truncated: false, passwordField: false, visibleText: "Portal" },
      { frame: child1, title: "Ops", url: child1.url, nodes: [{ ref: "f1:e1", tag: "input", role: "", type: "password", password: true, name: "" }], truncated: false, passwordField: true, visibleText: "Ops" },
      { frame: child2, title: "", url: child2.url, nodes: [], truncated: false, passwordField: false, visibleText: "", inaccessibleReason: "sandboxed" },
    ],
    framesTruncated: true,
    sensitiveNotice: SENSITIVE_PAGE_HINT,
  });
  assert.match(multi, /Frames:/);
  assert.match(multi, /Interactive elements \[f0 main\]:/);
  assert.match(multi, /\[e1\] button — Continue/);
  assert.match(multi, /Interactive elements \[f1 name="ops" https:\/\/ops\.test\/q\]:/);
  assert.match(multi, /\[f1:e1\] input type=password — password field/);
  assert.match(multi, /Interactive elements \[f2 name="sandboxed" https:\/\/pay\.test\/card — inaccessible: sandboxed\]:/);
  assert.match(multi, /wait_for_user \(purpose: confirmation\)/);
  assert.match(multi, /additional frames omitted/);
  assert.match(multi, new RegExp(PASSWORD_HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(multi, new RegExp(SENSITIVE_PAGE_HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("isolated-world frame scripts never write data-piora-ref into page DOM", () => {
  assert.doesNotMatch(buildSnapshotCollectScript({ maxNodes: 50, refPrefix: "f1:" }), /data-piora-ref/);
  assert.doesNotMatch(buildElementCenterScript({ ref: "e1" }), /data-piora-ref/);
  assert.doesNotMatch(buildFrameUploadTargetScript({ ref: "e1", frameUrl: "https://ops.test/" }), /data-piora-ref/);
});

class FakeOopifHost {
  constructor() {
    this.nowMs = 1_000_000;
    this.platform = "win32";
    this.mainWebContentsId = 7;
    this.scale = 1.5;
    this.tabs = [];
    this.commands = [];
    this.listeners = new Map();
    this.attachedDebugger = new Set();
    this.nextId = 1;
    this.nextContextId = 10;
    this.nextObjectId = 1;
    this.resolvedObjects = new Map();
    this.failWorldForFrames = new Set();
    this.detachedFrames = new Set();
    this.frameUrls = {
      MAIN: "https://portal.example.test/ops",
      F1: "https://logs.internal.test/search",
      F2: "https://drawer.other.test/detail",
      F3: "https://tracker.internal.test/pixel",
    };
    this.frameLoaders = {
      MAIN: "L-MAIN-1",
      F1: "L-F1-1",
      F2: "L-F2-1",
      F3: "L-F3-1",
    };
    this.childFocusState = {
      F1: { focused: true, password: false },
      F2: { focused: false },
    };
    this.mainActiveElement = { password: null, reason: "inaccessible-frame" };
    this.fileChooserBackendNodeId = 909;
    this.evalMainCalls = [];
    this.log = { info() {}, warn() {} };
  }

  now() { return this.nowMs; }
  listTabs() { return this.tabs.filter((t) => !t.closed).map((t) => ({ ...t })); }
  async ensureReady() {}
  createTab(sessionId, url) {
    const tab = {
      id: `tab-${this.nextId++}`,
      sessionId,
      webContentsId: 100 + this.nextId,
      closed: false,
      url,
      title: "Ops Portal",
      unloaded: false,
    };
    this.tabs.push(tab);
    return { ...tab };
  }
  closeTab(tabId) {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (tab) tab.closed = true;
  }
  async loadURL(tabId, url) {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (tab) tab.url = url;
    this.frameUrls.MAIN = url;
  }
  goBack() {}
  goForward() {}
  reload() {}
  discardTab() {}
  async restoreTab() {}
  isShowing() { return false; }
  panelBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
  deviceInputScale() { return this.scale; }
  setBounds() {}
  attach() {}
  detach() {}
  setBackgroundThrottling() {}
  async capturePage() { return { byteLength: 16, base64: "YQ==" }; }
  navigationToken(tabId) {
    const tab = this.tabs.find((t) => t.id === tabId);
    return formatNavigationToken(tabId, 0, tab?.url ?? "");
  }
  debuggerAttach(tabId) { this.attachedDebugger.add(tabId); }
  debuggerDetach(tabId) { this.attachedDebugger.delete(tabId); }
  debuggerIsAttached(tabId) { return this.attachedDebugger.has(tabId); }
  pushActivity() {}

  emit(tabId, event, payload) {
    const bucket = this.listeners.get(`${tabId}:${event}`);
    if (!bucket) return;
    for (const fn of [...bucket]) fn(payload);
  }

  onTabEvent(tabId, event, handler) {
    const key = `${tabId}:${event}`;
    let bucket = this.listeners.get(key);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(key, bucket);
    }
    bucket.add(handler);
    return () => { bucket.delete(handler); };
  }

  async executeIsolated(tabId, _worldId, code) {
    if (code === "document.visibilityState") return "visible";
    if (code === "innerWidth") return 1280;
    if (code.includes("target.focus")) return { ok: true, x: 8, y: 9, width: 4, height: 4 };
    if (code.includes("isPasswordInput")) return this.mainActiveElement;
    if (code.includes("maxNodes")) {
      return {
        title: "Ops Portal",
        url: this.frameUrls.MAIN,
        nodes: [{ ref: "e1", tag: "button", role: "", name: "Portal Menu" }],
        truncated: false,
        passwordField: false,
        visibleText: "Ops Portal Shell",
        visibleFrame: true,
      };
    }
    return { ok: true };
  }

  async executeMain(_tabId, code) {
    return `main:${code}`;
  }

  async debuggerSend(tabId, method, params = {}, sessionId) {
    this.commands.push({ tabId, method, params, sessionId });

    if (method === "Target.setAutoAttach") {
      if (!sessionId) {
        this.emit(tabId, "cdp-event", {
          method: "Target.attachedToTarget",
          params: { sessionId: "S-F1", targetInfo: { targetId: "F1", type: "iframe", url: this.frameUrls.F1 } },
        });
        this.emit(tabId, "cdp-event", {
          method: "Target.attachedToTarget",
          params: { sessionId: "S-F3", targetInfo: { targetId: "F3", type: "iframe", url: this.frameUrls.F3 } },
        });
      } else if (sessionId === "S-F1") {
        this.emit(tabId, "cdp-event", {
          method: "Target.attachedToTarget",
          sessionId: "S-F1",
          params: { sessionId: "S-F2", targetInfo: { targetId: "F2", type: "iframe", url: this.frameUrls.F2 } },
        });
      }
      return {};
    }

    if (method === "Page.getFrameTree") {
      if (!sessionId) {
        return {
          frameTree: {
            frame: { id: "MAIN", loaderId: this.frameLoaders.MAIN, url: this.frameUrls.MAIN, name: "", securityOrigin: "https://portal.example.test" },
          },
        };
      }
      if (sessionId === "S-F1") {
        if (this.detachedFrames.has("F1")) throw new Error("Session with given id not found");
        return {
          frameTree: {
            frame: { id: "F1", parentId: "MAIN", loaderId: this.frameLoaders.F1, url: this.frameUrls.F1, name: "ops-console", securityOrigin: "https://logs.internal.test" },
          },
        };
      }
      if (sessionId === "S-F2") {
        if (this.detachedFrames.has("F2")) throw new Error("Session with given id not found");
        return {
          frameTree: {
            frame: { id: "F2", parentId: "F1", loaderId: this.frameLoaders.F2, url: this.frameUrls.F2, name: "detail-drawer", securityOrigin: "https://drawer.other.test" },
          },
        };
      }
      if (sessionId === "S-F3") {
        return {
          frameTree: {
            frame: { id: "F3", parentId: "MAIN", loaderId: this.frameLoaders.F3, url: this.frameUrls.F3, name: "hidden-pixel", securityOrigin: "https://tracker.internal.test" },
          },
        };
      }
      return {};
    }

    if (method === "DOM.getFrameOwner") {
      if (this.detachedFrames.has(params.frameId)) throw new Error("No frame for given id found");
      if (!sessionId && params.frameId === "F1") return { backendNodeId: 101 };
      if (!sessionId && params.frameId === "F3") return { backendNodeId: 103 };
      if (sessionId === "S-F1" && params.frameId === "F2") return { backendNodeId: 202 };
      throw new Error(`Unexpected DOM.getFrameOwner(${params.frameId}, ${sessionId})`);
    }

    if (method === "DOM.getBoxModel") {
      // F1 content-box starts at (100, 200) inside MAIN (already accounts for scroll + border + padding)
      if (!sessionId && params.backendNodeId === 101) {
        return { model: { content: [100, 200, 900, 200, 900, 700, 100, 700], width: 800, height: 500 } };
      }
      // F3 is a 0x0 hidden tracking iframe
      if (!sessionId && params.backendNodeId === 103) {
        return { model: { content: [0, 0, 0, 0, 0, 0, 0, 0], width: 0, height: 0 } };
      }
      // F2 content-box starts at (40, 60) inside F1
      if (sessionId === "S-F1" && params.backendNodeId === 202) {
        return { model: { content: [40, 60, 440, 60, 440, 360, 40, 360], width: 400, height: 300 } };
      }
      throw new Error("Could not compute box model.");
    }

    if (method === "DOM.resolveNode") {
      const ctx = this[`ctx_${params.executionContextId}`];
      if (!ctx || ctx.sessionId !== sessionId || this.detachedFrames.has(ctx.frameId)) {
        throw new Error("Cannot find context with specified id");
      }
      let ownerRect = null;
      if (!sessionId && params.backendNodeId === 101) {
        ownerRect = { frameId: "F1", left: 100, top: 200, width: 800, height: 500 };
      } else if (!sessionId && params.backendNodeId === 103) {
        ownerRect = { frameId: "F3", left: 0, top: 0, width: 0, height: 0 };
      } else if (sessionId === "S-F1" && params.backendNodeId === 202) {
        ownerRect = { frameId: "F2", left: 40, top: 60, width: 400, height: 300 };
      }
      if (!ownerRect || this.detachedFrames.has(ownerRect.frameId)) {
        throw new Error("No node with given id found");
      }
      const objectId = `obj-${this.nextObjectId++}`;
      this.resolvedObjects.set(objectId, { sessionId, ...ownerRect });
      return { object: { objectId } };
    }

    if (method === "Runtime.callFunctionOn") {
      const resolved = this.resolvedObjects.get(params.objectId);
      if (!resolved || resolved.sessionId !== sessionId || this.detachedFrames.has(resolved.frameId)) {
        throw new Error("Cannot find object with specified id");
      }
      const localX = params.arguments?.[0]?.value;
      const localY = params.arguments?.[1]?.value;
      if (!(resolved.width > 0) || !(resolved.height > 0)) {
        return { result: { type: "object", value: { ok: false, reason: "not-visible" } } };
      }
      if (
        typeof localX !== "number"
        || typeof localY !== "number"
        || localX < 0
        || localY < 0
        || localX > resolved.width
        || localY > resolved.height
      ) {
        return { result: { type: "object", value: { ok: false, reason: "clipped" } } };
      }
      return {
        result: {
          type: "object",
          value: { ok: true, x: resolved.left + localX, y: resolved.top + localY },
        },
      };
    }

    if (method === "Runtime.releaseObject") {
      if (params.objectId) this.resolvedObjects.delete(params.objectId);
      return {};
    }

    if (method === "Page.createIsolatedWorld") {
      if (this.detachedFrames.has(params.frameId)) throw new Error("No frame for given id found");
      if (this.failWorldForFrames.has(params.frameId)) throw new Error("Isolated world blocked by sandbox policy");
      const id = this.nextContextId++;
      this[`ctx_${id}`] = { frameId: params.frameId, sessionId, isDefault: false };
      return { executionContextId: id };
    }

    if (method === "Runtime.enable") {
      const frameId = sessionId === "S-F1" ? "F1" : sessionId === "S-F2" ? "F2" : "MAIN";
      const id = this.nextContextId++;
      this[`ctx_${id}`] = { frameId, sessionId, isDefault: true };
      this.emit(tabId, "cdp-event", {
        method: "Runtime.executionContextCreated",
        ...(sessionId ? { sessionId } : {}),
        params: { context: { id, auxData: { frameId, isDefault: true, type: "default" } } },
      });
      return {};
    }

    if (method === "Runtime.evaluate") {
      const info = this[`ctx_${params.contextId}`];
      if (!info || this.detachedFrames.has(info.frameId)) throw new Error("Cannot find context with specified id");
      const expr = String(params.expression || "");

      if (info.isDefault) {
        this.evalMainCalls.push({ frameId: info.frameId, sessionId, expr });
        return { result: { type: "object", value: { frame: info.frameId, ok: true } } };
      }
      if (expr === "String(location.href || '')") {
        return { result: { type: "string", value: this.frameUrls[info.frameId] } };
      }
      if (expr.includes("document.hasFocus")) {
        return { result: { type: "object", value: this.childFocusState[info.frameId] ?? { focused: false } } };
      }
      if (expr.includes("showPicker")) {
        queueMicrotask(() => {
          this.emit(tabId, "file-chooser-opened", {
            backendNodeId: this.fileChooserBackendNodeId,
            mode: "selectSingle",
            ...(sessionId ? { sessionId } : {}),
          });
        });
        return { result: { type: "object", value: { click: false } } };
      }
      if (expr.includes("function pioraScroll")) {
        return { result: { type: "object", value: { ok: true, mode: "scrollBy", tag: "div" } } };
      }
      if (expr.includes("target.focus")) {
        return { result: { type: "object", value: { ok: true, x: 50, y: 30, width: 120, height: 24, type: "text", password: false, tag: "textarea" } } };
      }
      if (expr.includes("scrollIntoView")) {
        // Local center: F1 -> (50, 30), F2 -> (20, 10)
        const point = info.frameId === "F2" ? { x: 20, y: 10 } : { x: 50, y: 30 };
        return { result: { type: "object", value: { ok: true, ...point, width: 80, height: 24, type: "button", password: false, tag: "button" } } };
      }
      if (expr.includes("maxNodes")) {
        if (info.frameId === "F1") {
          return {
            result: {
              type: "object",
              value: {
                title: "Ops Console",
                url: this.frameUrls.F1,
                nodes: [
                  { ref: "f1:e1", tag: "button", role: "", name: "Run SPL" },
                  { ref: "f1:e2", tag: "textarea", role: "", name: "Query Editor" },
                  { ref: "f1:e3", tag: "input", role: "", type: "file", name: "Upload Log" },
                ],
                truncated: false,
                passwordField: false,
                visibleText: "SPL Query Console",
                visibleFrame: true,
              },
            },
          };
        }
        if (info.frameId === "F2") {
          return {
            result: {
              type: "object",
              value: {
                title: "Detail Drawer",
                url: this.frameUrls.F2,
                nodes: [{ ref: "f2:e1", tag: "button", role: "", name: "Export CSV" }],
                truncated: false,
                passwordField: false,
                visibleText: "Export Details",
                visibleFrame: false,
              },
            },
          };
        }
      }
      return { result: { type: "object", value: { ok: true } } };
    }

    return {};
  }
}

test("Desktop BrowserAgentControl discovers nested OOPIFs, projects nested coordinates with device scale, types, scrolls, evaluates, and uploads across sessions", async (t) => {
  const host = new FakeOopifHost();
  const control = createBrowserAgentControl(host);
  t.after(() => control.destroy());

  let seq = 1;
  const call = (action, extra = {}) => control.handleRequest({
    type: "pi-desktop:browser-agent-request",
    requestId: requestId(seq++),
    sessionId: "sess-oopif",
    action,
    ...extra,
  });

  const opened = await call("open", { url: "https://portal.example.test/ops" });
  assert.equal(opened.ok, true);

  // 1. frames action lists f0 -> f1 (OOPIF) -> f2 (nested OOPIF) and hidden f3
  const listed = await call("frames");
  assert.equal(listed.ok, true);
  assert.equal(listed.value.count, 4);
  assert.deepEqual(listed.value.frames.map((f) => [f.id, f.parentId ?? null, f.depth, f.visible, f.crossOrigin]), [
    ["f0", null, 0, true, false],
    ["f1", "f0", 1, true, true],
    ["f2", "f1", 2, true, true],
    ["f3", "f0", 1, false, true],
  ]);

  // 2. unified snapshot inspects f0 + f1 + f2, skips hidden f3
  const snap = await call("snapshot");
  assert.equal(snap.ok, true);
  assert.match(snap.value.text, /\[e1\] button — Portal Menu/);
  assert.match(snap.value.text, /\[f1:e1\] button — Run SPL/);
  assert.match(snap.value.text, /\[f1:e2\] textarea — Query Editor/);
  assert.match(snap.value.text, /\[f1:e3\] input type=file — Upload Log/);
  assert.match(snap.value.text, /\[f2:e1\] button — Export CSV/);
  assert.match(snap.value.text, /- f3 \(iframe name="hidden-pixel", cross-origin, hidden\)/);

  // 3. click f2:e1 scrolls ancestors, verifies root/parent projection (20,10 -> 60,70 -> 160,270), and dispatches local (20,10) * scale 1.5 = (30,15) to S-F2
  host.commands.length = 0;
  const clicked = await call("click", { ref: "f2:e1" });
  assert.equal(clicked.ok, true);
  const scrollOwners = host.commands.filter((c) => c.method === "DOM.scrollIntoViewIfNeeded");
  assert.deepEqual(scrollOwners.map((c) => [c.params.backendNodeId, c.sessionId ?? null]), [
    [101, null],
    [202, "S-F1"],
  ]);
  const resolvedOwners = host.commands.filter((c) => c.method === "DOM.resolveNode");
  assert.deepEqual(resolvedOwners.map((c) => [c.params.backendNodeId, c.sessionId ?? null]), [
    [202, "S-F1"],
    [101, null],
  ]);
  const projectionCalls = host.commands.filter((c) => c.method === "Runtime.callFunctionOn");
  assert.deepEqual(
    projectionCalls.map((c) => [c.sessionId ?? null, c.params.arguments?.[0]?.value, c.params.arguments?.[1]?.value]),
    [
      ["S-F1", 20, 10],
      [null, 60, 70],
    ],
  );
  const mouseClicks = host.commands.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
  assert.equal(mouseClicks.length, 1);
  assert.equal(mouseClicks[0].sessionId, "S-F2");
  assert.deepEqual({ x: mouseClicks[0].params.x, y: mouseClicks[0].params.y }, { x: 30, y: 15 });

  // 4. type into f1:e2 verifies root projection (50,30), clicks local (50,30)*1.5=(75,45) in S-F1, then inserts text + Enter in S-F1
  host.commands.length = 0;
  const typed = await call("type", { ref: "f1:e2", text: "status>=500 | stats count", submit: true });
  assert.equal(typed.ok, true);
  const typeResolvedOwners = host.commands.filter((c) => c.method === "DOM.resolveNode");
  assert.deepEqual(typeResolvedOwners.map((c) => [c.params.backendNodeId, c.sessionId ?? null]), [
    [101, null],
  ]);
  const typeProjectionCalls = host.commands.filter((c) => c.method === "Runtime.callFunctionOn");
  assert.deepEqual(
    typeProjectionCalls.map((c) => [c.sessionId ?? null, c.params.arguments?.[0]?.value, c.params.arguments?.[1]?.value]),
    [
      [null, 50, 30],
    ],
  );
  const typeClick = host.commands.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
  assert.equal(typeClick.sessionId, "S-F1");
  assert.deepEqual({ x: typeClick.params.x, y: typeClick.params.y }, { x: 75, y: 45 });
  assert.equal(
    host.commands.some((c) => c.method === "Input.insertText" && c.sessionId === "S-F1" && c.params.text === "status>=500 | stats count"),
    true,
  );
  assert.equal(
    host.commands.some((c) => c.method === "Input.dispatchKeyEvent" && c.sessionId === "S-F1" && c.params.key === "Enter"),
    true,
  );

  // 5. unreferenced type probes focused child frame via hasFocus() and succeeds; fails closed when none confirmed
  host.commands.length = 0;
  const unrefOk = await call("type", { text: "more" });
  assert.equal(unrefOk.ok, true);
  assert.equal(host.commands.some((c) => c.method === "Input.insertText" && c.params.text === "more"), true);

  host.childFocusState.F1 = { focused: false };
  host.commands.length = 0;
  const unrefBlocked = await call("type", { text: "blocked" });
  assert.equal(unrefBlocked.ok, false);
  assert.equal(unrefBlocked.error, PASSWORD_FOCUS_UNCONFIRMED_ERROR);
  assert.equal(host.commands.some((c) => c.method === "Input.insertText"), false);

  // 6. scroll inside child frame runs in f1's isolated world without dispatching root mouse events
  host.commands.length = 0;
  const scrolled = await call("scroll", { frame: "f1", deltaY: 320 });
  assert.equal(scrolled.ok, true);
  assert.equal(host.commands.some((c) => c.method === "Runtime.evaluate" && c.sessionId === "S-F1" && String(c.params.expression).includes("pioraScroll")), true);

  // 7. evaluate_check + evaluate in child frame f1 binds to frame URL and rejects navigated/mismatched tokens
  const evalCheck = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(evalCheck.ok, true);
  assert.equal(evalCheck.value.frameId, "f1");
  assert.equal(evalCheck.value.url, host.frameUrls.F1);

  const evalOk = await call("evaluate", {
    frame: "ops-console",
    confirmed: true,
    navigationToken: evalCheck.value.navigationToken,
    text: "({ ok: true })",
  });
  assert.equal(evalOk.ok, true);
  assert.equal(host.evalMainCalls.length, 1);
  assert.equal(host.evalMainCalls[0].frameId, "F1");
  assert.equal(host.evalMainCalls[0].sessionId, "S-F1");

  // Reusing main-frame token for child frame must be rejected
  const mainCheck = await call("evaluate_check");
  const evalMismatch = await call("evaluate", {
    frame: "f1",
    confirmed: true,
    navigationToken: mainCheck.value.navigationToken,
    text: "1 + 1",
  });
  assert.equal(evalMismatch.ok, false);
  assert.equal(evalMismatch.error, EVALUATE_PAGE_CHANGED_ERROR);

  // Navigating child frame after evaluate_check invalidates token
  host.frameUrls.F1 = "https://logs.internal.test/other";
  const evalStale = await call("evaluate", {
    frame: "f1",
    confirmed: true,
    navigationToken: evalCheck.value.navigationToken,
    text: "1 + 1",
  });
  assert.equal(evalStale.ok, false);
  assert.equal(evalStale.error, EVALUATE_PAGE_CHANGED_ERROR);
  host.frameUrls.F1 = "https://logs.internal.test/search";

  // Same-URL reload of child frame changes loaderId and invalidates prior token; re-checking recovers
  const preReloadCheck = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(preReloadCheck.ok, true);
  host.frameLoaders.F1 = "L-F1-2";
  const evalAfterSameUrlReload = await call("evaluate", {
    frame: "f1",
    confirmed: true,
    navigationToken: preReloadCheck.value.navigationToken,
    text: "1 + 1",
  });
  assert.equal(evalAfterSameUrlReload.ok, false);
  assert.equal(evalAfterSameUrlReload.error, EVALUATE_PAGE_CHANGED_ERROR);

  const postReloadCheck = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(postReloadCheck.ok, true);
  assert.notEqual(postReloadCheck.value.navigationToken, preReloadCheck.value.navigationToken);
  const evalRecovered = await call("evaluate", {
    frame: "f1",
    confirmed: true,
    navigationToken: postReloadCheck.value.navigationToken,
    text: "({ recovered: true })",
  });
  assert.equal(evalRecovered.ok, true);

  // 8. upload into OOPIF f1:e3 enables interception on root + S-F1, binds files on S-F1, and disables both
  await call("snapshot");
  host.commands.length = 0;
  const uploaded = await call("upload", {
    url: host.frameUrls.MAIN,
    ref: "f1:e3",
    files: [process.platform === "win32" ? "C:\\tmp\\report.csv" : "/tmp/report.csv"],
  });
  assert.equal(uploaded.ok, true);
  assert.equal(
    host.commands.some((c) => c.method === "DOM.setFileInputFiles" && c.sessionId === "S-F1" && c.params.backendNodeId === 909),
    true,
  );
  assert.equal(
    host.commands.some((c) => c.method === "Page.setInterceptFileChooserDialog" && c.sessionId === "S-F1" && c.params.enabled === false),
    true,
  );
  assert.equal(
    host.commands.some((c) => c.method === "Page.setInterceptFileChooserDialog" && !c.sessionId && c.params.enabled === false),
    true,
  );

  // 9. inaccessible frame (after navigating into a sandboxed document) surfaces explicit wait_for_user guidance
  host.emit(opened.value.tabId, "cdp-event", { method: "Page.frameNavigated", sessionId: "S-F2", params: { frame: { id: "F2" } } });
  host.failWorldForFrames.add("F2");
  const partialSnap = await call("snapshot");
  assert.equal(partialSnap.ok, true);
  assert.match(partialSnap.value.text, /\[f1:e1\] button — Run SPL/);
  assert.match(partialSnap.value.text, /Interactive elements \[f2 name="detail-drawer" .* — inaccessible: Isolated world blocked by sandbox policy\]:/);
  assert.match(partialSnap.value.text, /wait_for_user \(purpose: confirmation\)/);
  host.failWorldForFrames.delete("F2");

  // 10. detached frame during interaction returns clear FRAME_DETACHED_ERROR
  host.detachedFrames.add("F2");
  const detachedClick = await call("click", { ref: "f2:e1" });
  assert.equal(detachedClick.ok, false);
  assert.equal(detachedClick.error, FRAME_DETACHED_ERROR);
});
