import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const logic = await jiti.import("../desktop/src/browser-agent-logic.ts");
const { DEFAULT_TAB_POLICY } = await jiti.import("../desktop/src/browser/tab-policy.ts");
const IDLE_UNLOAD_MS = DEFAULT_TAB_POLICY.idleMinutes * 60_000;
const { createBrowserAgentControl } = await jiti.import("../desktop/src/browser-agent-control.ts");

const {
  ACTIVE_ELEMENT_PASSWORD_SCRIPT,
  AGENT_OFFSCREEN_BOUNDS,
  AUTO_IDLE_MS,
  ISOLATED_WORLD_ID,
  EVALUATE_PAGE_CHANGED_ERROR,
  PASSWORD_FOCUS_UNCONFIRMED_ERROR,
  PASSWORD_HINT,
  SENSITIVE_PAGE_HINT,
  REF_LOOKUP_SOURCE,
  REF_NOT_FOUND_ERROR,
  REFS_INVALID_ERROR,
  SNAPSHOT_COLLECT_SCRIPT,
  SCROLL_FUNCTION_SOURCE,
  createPendingRequestTable,
  focusInvocation,
  formatNavigationToken,
  formatSnapshot,
  navigationTokenTabId,
  isNonFatalNavigationError,
  resolveOwnedTab,
} = logic;

function requestId(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

test("a new tab waits for its initial document before sending viewport commands", async (t) => {
  const { host, call } = setup(t);
  let ready;
  host.ensureReady = () => new Promise((resolve) => { ready = resolve; });
  const pending = call("open", { url: "https://example.test/" });
  await new Promise(setImmediate);
  assert.equal(host.commands.length, 0);
  assert.equal(host.ops.some(([kind]) => kind === "load"), false);
  ready();
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(host.commands.some(({ method }) => method === "Emulation.setDeviceMetricsOverride"), true);
});

class FakeHost {
  constructor() {
    this.nowMs = 1_000_000;
    this.platform = "linux";
    this.logs = [];
    this.tabs = [];
    this.mainWebContentsId = 7;
    this.shownId = null;
    this.bounds = { x: 12, y: 24, width: 640, height: 480 };
    this.innerWidth = 640;
    this.ops = [];
    this.commands = [];
    this.isolated = [];
    this.captures = [];
    this.listeners = new Map();
    this.throttling = new Map();
    this.attachedDebugger = new Set();
    this.nextId = 1;
    this.hangInput = false;
    this.hangIsolated = false;
    this.emitInputOnSend = false;
    this.snapshot = { title: "Page", url: "https://example.test/", nodes: [], truncated: false, passwordField: false };
    this.capture = { byteLength: 32, base64: "aGk=" };
    this.loadGate = null;
    this.historyGate = null;
    this.loadFailure = null;
    this.focusResult = null;
    this.mainResult = 2;
    this.activePassword = false;
    this.passwordProbe = null;
    this.navigationEpoch = new Map();
  }

  now() { return this.nowMs; }
  log = {
    info: (message, details) => this.logs.push({ level: "info", message, details }),
    warn: (message, details) => this.logs.push({ level: "warn", message, details }),
  };

  listTabs() { return this.tabs.filter((tab) => !tab.removed).map((tab) => ({ ...tab })); }
  async ensureReady() {}
  createTab(sessionId, url) {
    const tab = {
      id: `tab-${this.nextId++}`,
      sessionId,
      webContentsId: 100 + this.nextId,
      closed: false,
      url,
      title: "Loaded",
      unloaded: false,
      removed: false,
    };
    this.tabs.push(tab);
    this.ops.push(["create", tab.id, url]);
    return { ...tab };
  }
  closeTab(tabId) {
    const tab = this.tabs.find((candidate) => candidate.id === tabId);
    if (tab) tab.removed = true;
    this.ops.push(["close", tabId]);
  }
  loadURL(tabId, url) {
    this.ops.push(["load", tabId, url]);
    const apply = () => {
      const tab = this.tabs.find((candidate) => candidate.id === tabId);
      if (tab) tab.url = url;
    };
    if (this.loadFailure) {
      const error = new Error(this.loadFailure.message || "net::ERR_FAILED");
      if (this.loadFailure.errorCode !== undefined) error.errorCode = this.loadFailure.errorCode;
      if (this.loadFailure.code !== undefined) error.code = this.loadFailure.code;
      if (this.loadFailure.commit) apply();
      return Promise.reject(error);
    }
    apply();
    if (this.loadGate) return this.loadGate;
    return Promise.resolve();
  }
  goBack(tabId) {
    this.ops.push(["back", tabId]);
    if (this.historyGate) return this.historyGate;
    return Promise.resolve();
  }
  goForward(tabId) {
    this.ops.push(["forward", tabId]);
    if (this.historyGate) return this.historyGate;
    return Promise.resolve();
  }
  reload(tabId) {
    this.ops.push(["reload", tabId]);
    if (this.historyGate) return this.historyGate;
    return Promise.resolve();
  }
  discardTab(tabId) {
    const tab = this.tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    tab.unloaded = true;
    tab.savedUrl = tab.url;
    this.ops.push(["discard", tabId]);
  }
  async restoreTab(tabId) {
    const tab = this.tabs.find((candidate) => candidate.id === tabId);
    if (tab) {
      tab.unloaded = false;
      tab.url = tab.savedUrl || tab.url;
    }
    this.ops.push(["restore", tabId]);
  }
  isShowing(tabId) { return this.shownId === tabId; }
  panelBounds() { return this.bounds ? { ...this.bounds } : null; }
  setBounds(tabId, bounds) { this.ops.push(["bounds", tabId, { ...bounds }]); }
  attach(tabId) { this.ops.push(["attach", tabId]); }
  detach(tabId) { this.ops.push(["detach", tabId]); }
  setBackgroundThrottling(tabId, allowed) {
    this.throttling.set(tabId, allowed);
    this.ops.push(["throttle", tabId, allowed]);
  }
  async capturePage(tabId, options) {
    this.captures.push({ tabId, options });
    this.ops.push(["capture", tabId, { ...options }]);
    return this.capture;
  }
  async executeIsolated(tabId, worldId, code) {
    this.isolated.push({ tabId, worldId, code });
    if (this.hangIsolated) return new Promise(() => {});
    if (code === "document.visibilityState") return "visible";
    if (code === "innerWidth") return this.innerWidth;
    if (code.includes("function pioraScroll")) return { ok: true, mode: "scrollBy", tag: "div" };
    if (code.includes("target.focus")) return this.focusResult ?? { ok: true, x: 8, y: 9, width: 4, height: 4 };
    if (code.includes("isPasswordInput")) {
      if (this.passwordProbe?.reject) {
        const error = this.passwordProbe.reject;
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      if (this.passwordProbe && Object.prototype.hasOwnProperty.call(this.passwordProbe, "value")) return this.passwordProbe.value;
      return { password: this.activePassword === true };
    }
    if (code.includes("maxNodes")) return this.snapshot;
    return { ok: true };
  }
  debuggerAttach(tabId, version) {
    if (this.attachedDebugger.has(tabId)) throw new Error("Debugger is already attached");
    this.attachedDebugger.add(tabId);
    this.ops.push(["attach-debugger", tabId, version]);
  }
  debuggerDetach(tabId) {
    this.attachedDebugger.delete(tabId);
    this.ops.push(["detach-debugger", tabId]);
  }
  debuggerIsAttached(tabId) { return this.attachedDebugger.has(tabId); }
  holdNextInput() {
    this.hangInput = true;
    return new Promise(resolve => { this.inputStarted = resolve; });
  }
  debuggerSend(tabId, method, params) {
    this.commands.push({ tabId, method, params });
    if (this.emitInputOnSend && String(method).startsWith("Input.")) this.emit(tabId, "input-event", { type: "mouseDown" });
    if (this.hangInput && String(method).startsWith("Input.")) {
      this.inputStarted?.();
      this.inputStarted = undefined;
      return new Promise(() => {});
    }
    return Promise.resolve({});
  }
  onTabEvent(tabId, event, handler) {
    const key = `${tabId}:${event}`;
    const list = this.listeners.get(key) ?? [];
    list.push(handler);
    this.listeners.set(key, list);
    return () => {
      const current = this.listeners.get(key) ?? [];
      this.listeners.set(key, current.filter((item) => item !== handler));
    };
  }
  emit(tabId, event, payload) {
    for (const handler of this.listeners.get(`${tabId}:${event}`) ?? []) handler(payload);
  }
  async executeMain(tabId, code) {
    this.ops.push(["eval", tabId, code]);
    return this.mainResult;
  }
  navigationToken(tabId) {
    const tab = this.tabs.find((candidate) => candidate.id === tabId);
    return formatNavigationToken(tabId, this.navigationEpoch.get(tabId) ?? 0, tab?.url ?? "");
  }
  bumpNavigation(tabId) {
    this.navigationEpoch.set(tabId, (this.navigationEpoch.get(tabId) ?? 0) + 1);
  }
  activateSessionTab(sessionId, tabId) {
    this.ops.push(["activate", sessionId, tabId]);
  }
  pushActivity(activity) { this.ops.push(["activity", activity]); }
}

function setup(t, options = {}) {
  const host = new FakeHost();
  const control = createBrowserAgentControl(host, { cdpTimeoutMs: 40, requestTimeoutMs: 200, ...options });
  t.after(() => control.destroy());
  let n = 0;
  const call = (action, extra = {}, sessionId = "session-a") => {
    n += 1;
    return control.handleRequest({
      type: "pi-desktop:browser-agent-request",
      requestId: requestId(n),
      sessionId,
      action,
      ...extra,
    });
  };
  return { host, control, call };
}

async function previewSetup(t) {
  const { host, control, call } = setup(t, { requestTimeoutMs: 2000, cdpTimeoutMs: 1000 });
  const previewId = "run-a";
  const preview = (action, args = {}, sessionId) => call("preview_" + action, { previewId, ...args }, sessionId);
  host.previewReady = () => true;
  host.capturePreview = async (tabId, size) => tabId + "/" + size;
  const execute = host.executeIsolated.bind(host);
  host.executeIsolated = (tabId, world, script) => script.includes("const login = ") ? true : execute(tabId, world, script);
  assert.equal((await preview("state")).value, null);
  assert.equal(host.tabs.length, 0);
  const opened = await call("open", { url: "https://news.test/path?private=value#fragment" });
  const state = (await preview("state")).value;
  assert.equal(state.tabId, opened.value.tabId);
  assert.equal(state.canTakeOver, true);
  assert.equal(state.host, "news.test");
  assert.doesNotMatch(JSON.stringify(state), /path|private|value|fragment/);
  return { host, control, call, preview, tab: host.tabs[0], target: { tabId: state.tabId, pageToken: state.pageToken } };
}

test("preview reads one existing agent tab without touching native visibility, idle timer, or active session", async t => {
  const { host, control, call, preview, target } = await previewSetup(t);
  const other = host.createTab("session-a", "https://manual.example/");
  host.shownId = other.id;
  const before = host.ops.length;
  assert.equal((await preview("state", { tabId: other.id })).value, null);
  assert.equal((await preview("frame", target, "session-b")).value, null);
  assert.equal((await preview("frame", {})).value, null);
  assert.equal((await preview("frame", { ...target, previewId: "stale" })).value, null);
  assert.deepEqual((await preview("frame", target)).value, { base64: target.tabId + "/card" });
  assert.deepEqual((await preview("frame", { ...target, size: "expanded" })).value, { base64: target.tabId + "/expanded" });
  assert.equal(host.ops.length, before, "preview should never call prepare or activate");
  assert.equal((await call("preview_frame", target)).ok, false, "previewId is required");
  assert.deepEqual(await control.sweepAutoIdle(host.nowMs + AUTO_IDLE_MS + 1), ["session-a"]);
  control.sweepIdle(host.nowMs + IDLE_UNLOAD_MS + 1);
  assert.equal((await preview("state")).value, null);
});

test("preview discards unsafe captures on challenge, private status, same-URL navigation, tab or owner changes", async t => {
  const { host, call, preview, tab, target } = await previewSetup(t);
  for (const change of ["private", "challenge", "navigation", "cancel"]) {
    const state = (await preview("state")).value;
    let resolve, started;
    const begin = new Promise(done => { started = done; });
    host.capturePreview = () => new Promise(done => { resolve = done; started(); });
    const frame = preview("frame", { ...target, pageToken: state.pageToken });
    await begin;
    assert.equal((await preview("frame", { ...target, pageToken: state.pageToken })).value, null);
    const execute = host.executeIsolated;
    if (change === "private") tab.vaultProtected = true;
    if (change === "challenge") host.executeIsolated = async () => false;
    if (change === "navigation") host.bumpNavigation(tab.id);
    if (change === "cancel") await preview("cancel");
    resolve("unsafe-image");
    assert.equal((await frame).value, null, change);
    if (change === "private" || change === "challenge") {
      const current = (await preview("state")).value;
      assert.equal(current.protected, true);
      assert.equal(current.host, undefined);
      assert.equal(current.canTakeOver, false);
      assert.equal((await preview("take", target)).ok, false);
    }
    tab.vaultProtected = false;
    host.executeIsolated = execute;
  }
  assert.equal((await preview("state")).value, null);
  const next = (await preview("state", { previewId: "run-b" })).value;
  await call("new_tab", { url: tab.url });
  await call("switch_tab", { tabId: tab.id });
  assert.equal((await preview("take", { previewId: "run-b", pageToken: next.pageToken })).ok, false);
});

test("exclusive preview lease drains pending work, survives human navigation, and invalidates old refs", async t => {
  const { host, control, call, preview, tab, target } = await previewSetup(t);
  let finish;
  host.historyGate = new Promise(done => { finish = done; });
  const pending = call("reload");
  await new Promise(setImmediate);
  const take = preview("take", target);
  assert.equal(control.preview.transitioning("session-a", tab.id), true);
  assert.equal((await preview("take", target)).ok, false);
  assert.equal((await call("snapshot")).ok, false);
  assert.equal(host.ops.some(([op]) => op === "activate"), false);
  finish();
  assert.equal((await pending).ok, true);
  const { leaseId } = (await take).value;
  assert.ok(leaseId);
  assert.equal(control.preview.transitioning("session-a", tab.id), false);
  assert.ok(host.ops.some(([op, sessionId, tabId]) => op === "activate" && sessionId === "session-a" && tabId === tab.id));
  const human = (await preview("state")).value;
  assert.equal(human.leaseId, leaseId);
  assert.equal(human.protected, true);
  assert.equal(human.controlled, true);
  assert.equal((await preview("state", { previewId: "different" })).value, null);
  assert.equal((await preview("frame", { pageToken: human.pageToken })).value, null);
  for (const action of ["screenshot", "snapshot", "evaluate", "type", "press", "click", "open", "recover_login", "wait_begin", "new_tab", "close_tab"]) {
    assert.match((await call(action)).error, /manual control/, action);
  }
  assert.equal((await call("open", { url: "https://second.test/" }, "session-b")).ok, true);
  await preview("cancel", { previewId: "wrong" });
  assert.equal((await preview("return", { leaseId: "stale" })).ok, false);
  assert.equal((await preview("return", { leaseId, tabId: "other-tab" })).ok, false);
  tab.url = "https://portal.test/checkout";
  host.bumpNavigation(tab.id);
  assert.equal((await preview("return", { leaseId })).ok, false);
  assert.equal(control.preview.owns("session-a"), true);
  tab.url = "https://news.test/other";
  host.bumpNavigation(tab.id);
  assert.deepEqual((await preview("return", { leaseId })).value, { ok: true });
  assert.equal((await preview("return", { leaseId })).ok, false);
  assert.equal((await preview("frame", target)).value, null);
  assert.equal((await call("click", { ref: "e1" })).error, REFS_INVALID_ERROR);
  assert.equal((await call("snapshot")).ok, true);
});

test("cancel by previewId withdraws a draining takeover without orphaning a lease", async t => {
  const { host, control, call, preview, target } = await previewSetup(t);
  let finish;
  host.historyGate = new Promise(done => { finish = done; });
  const pending = call("reload");
  await new Promise(setImmediate);
  const take = preview("take", target);
  await preview("cancel");
  finish();
  await pending;
  assert.equal((await take).ok, false);
  assert.equal(control.preview.owns("session-a"), false);
  assert.equal((await preview("state")).value, null);
  assert.equal(host.ops.some(([op]) => op === "activate"), false);
});

test("preview refuses replaced and closed contents and does not expose a different tab on return", async t => {
  const { tab, preview, target, control } = await previewSetup(t);
  const { leaseId } = (await preview("take", target)).value;
  tab.webContentsId++;
  assert.equal((await preview("return", { leaseId })).ok, false);
  tab.removed = true;
  assert.equal((await preview("state")).value, null);
  assert.equal((await preview("return", { leaseId })).ok, false);
  control.failAll("Server exited");
  assert.equal(control.preview.owns("session-a"), false);
});

test("preview lets a terminating run release a deferred idle without reviving a tool action", async t => {
  const { host, call, preview, target, control } = await previewSetup(t);
  const { leaseId } = (await preview("take", target)).value;
  assert.equal((await call("idle")).value.deferred, true);
  assert.equal(control.status("session-a").operating, true);
  await preview("cancel", { previewId: "stale-run" });
  assert.equal(control.status("session-a").operating, true);
  await preview("cancel");
  assert.equal(control.status("session-a").operating, false);
  assert.equal(host.throttling.get(target.tabId), true);
  assert.equal((await preview("return", { leaseId })).ok, false);
  assert.equal((await preview("frame", target)).value, null);
});

test("preview requires a new full snapshot of the original tab, even after a manual tab switch", async t => {
  const { host, call, preview, target, control } = await previewSetup(t);
  const { leaseId } = (await preview("take", target)).value;
  const other = host.createTab("session-a", "https://unrelated.test/");
  host.shownId = other.id;
  assert.equal((await preview("return", { leaseId })).ok, true);
  assert.equal(control.preview.transitioning("session-a", target.tabId), true);
  assert.equal((await call("snapshot", { tabId: other.id })).ok, false);
  assert.equal((await call("snapshot", { frame: "f0" })).ok, false);
  assert.equal((await call("press", { key: "Enter" })).ok, false);
  assert.equal((await call("open", { url: "https://unrelated.test/" })).ok, false);
  assert.equal((await call("snapshot")).value.tabId, target.tabId);
  assert.equal(control.preview.owns("session-a"), false);
  assert.equal((await call("press", { key: "Enter" })).ok, true);
});

test("preview drops a snapshot that raced navigation after handback", async t => {
  const { host, call, preview, target } = await previewSetup(t);
  const { leaseId } = (await preview("take", target)).value;
  assert.equal((await preview("return", { leaseId })).ok, true);
  const execute = host.executeIsolated;
  host.executeIsolated = (id, world, script) => {
    if (script.includes("maxNodes")) host.bumpNavigation(id);
    return execute(id, world, script);
  };
  const result = await call("snapshot", { tabId: target.tabId });
  assert.equal(result.ok, false);
  assert.equal(result.value, undefined);
  assert.equal((await call("press", { key: "Enter" })).ok, false);
  await preview("cancel");
});

test("a cancelled preview return cannot commit or interrupt a later return on the same lease", async t => {
  const { host, control, preview, target } = await previewSetup(t);
  const { leaseId } = (await preview("take", target)).value;
  const checks = [];
  host.executeIsolated = () => new Promise(done => checks.push(done));
  const first = preview("return", { leaseId, requestId: requestId(601) });
  control.cancel(requestId(601));
  const second = preview("return", { leaseId, requestId: requestId(602) });
  assert.equal(checks.length, 2);
  checks[0](true);
  assert.equal((await first).ok, false);
  assert.equal(control.preview.transitioning("session-a", target.tabId), true);
  checks[1](true);
  assert.equal((await second).ok, true);
});

test("upload rejects the wrong destination and cancels interception before returning files to a changed document", async t => {
  const { host, call, control } = setup(t);
  const url = "https://example.test/upload";
  const opened = await call("open", { url });
  const tabId = opened.value.tabId;
  const args = { url, ref: "e1", files: [resolve("fixture.txt")] };
  const original = host.executeIsolated.bind(host);
  let openPicker = () => {
    host.bumpNavigation(tabId);
    host.emit(tabId, "file-chooser-opened", { backendNodeId: 42, mode: "selectSingle" });
  };
  host.executeIsolated = async (id, world, code, userGesture) => {
    if (!code.includes("target.showPicker()")) return original(id, world, code);
    assert.equal(userGesture, true);
    openPicker();
    return { click: false };
  };

  const wrongUrl = await call("upload", { ...args, url: url + "?other" });
  assert.match(wrongUrl.error, /upload page changed/i);
  assert.equal(host.commands.some(command => command.method === "Page.setInterceptFileChooserDialog"), false);

  const replaced = await call("upload", args);
  assert.match(replaced.error, /upload page changed/i);
  const intercepts = () => host.commands.filter(command => command.method === "Page.setInterceptFileChooserDialog").map(command => command.params.enabled);
  assert.deepEqual(intercepts(), [true, false]);

  let pickerStarted;
  const waiting = new Promise(resolve => { pickerStarted = resolve; });
  openPicker = pickerStarted;
  const pending = call("upload", { ...args, requestId: requestId(99) });
  await waiting;
  control.cancel(requestId(99));
  assert.match((await pending).error, /aborted/i);
  await new Promise(setImmediate);
  assert.deepEqual(intercepts(), [true, false, true, false]);
  assert.equal(host.listeners.get(tabId + ":file-chooser-opened").length, 0);
  assert.equal(host.commands.some(command => command.method === "DOM.setFileInputFiles"), false);
});

test("desktop upload binds files to the chooser's node and enforces single-file controls", async t => {
  const { host, call } = setup(t);
  const url = "https://example.test/upload";
  const opened = await call("open", { url });
  const tabId = opened.value.tabId;
  const files = [resolve("fixture first.txt"), resolve("第二份.txt")];
  const original = host.executeIsolated.bind(host);
  const send = host.debuggerSend.bind(host);
  let mode = "selectSingle";
  let backendNodeId = 42;
  let failCleanup = false;
  host.executeIsolated = async (id, world, code) => {
    if (code.includes("target.showPicker()")) return { click: true };
    return original(id, world, code);
  };
  host.debuggerSend = (id, method, params) => {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") {
      host.emit(id, "file-chooser-opened", { mode, backendNodeId });
    }
    if (failCleanup && method === "Page.setInterceptFileChooserDialog" && !params.enabled) {
      return Promise.reject(new Error("CDP cleanup failed"));
    }
    return send(id, method, params);
  };
  const assign = () => host.commands.filter(command => command.method === "DOM.setFileInputFiles").map(command => command.params);
  const otherSession = await call("open", { url }, "session-b");
  assert.match((await call("upload", { url, ref: "e1", files, tabId: otherSession.value.tabId })).error, /another session/);
  assert.match((await call("upload", { url, ref: "e1", files: ["relative.txt"] })).error, /absolute local file paths/);
  assert.match((await call("upload", { url, ref: "e1", files })).error, /one file at a time/);
  assert.deepEqual(assign(), []);

  const single = await call("upload", { url, ref: "e1", files: files.slice(0, 1) });
  assert.equal(single.ok, true);
  assert.match(single.value.text, /Selected 1 file for upload/);
  mode = "selectMultiple";
  backendNodeId = 43;
  failCleanup = true;
  const multi = await call("upload", { url, ref: "e2", files });
  assert.equal(multi.ok, true);
  assert.match(multi.value.text, /Selected 2 files for upload/);
  assert.deepEqual(assign(), [{ backendNodeId: 42, files: files.slice(0, 1) }, { backendNodeId: 43, files }]);
  assert.equal(host.listeners.get(tabId + ":file-chooser-opened").length, 0);
  assert.equal(host.debuggerIsAttached(tabId), false);
});

test("explicit idle cleanup releases owned slots and preserves active, visible, borrowed and protected pages", async t => {
  const { host, control, call } = setup(t);
  await call("open", { url: "https://example.test/idle" }, "idle-session");
  await call("idle", {}, "idle-session");
  const idle = host.tabs.find(tab => tab.sessionId === "idle-session");
  idle.unloaded = true;
  await call("open", { url: "https://example.test/active" }, "active-session");
  await call("open", { url: "https://example.test/protected" }, "protected-session");
  await call("idle", {}, "protected-session");
  host.tabs.find(tab => tab.sessionId === "protected-session").vaultProtected = true;
  await call("open", { url: "https://example.test/waiting" }, "waiting-session");
  control.waiting.set("waiting-session", "Please finish login");
  control.sessionActive.set("waiting-session", false);
  await call("open", { url: "https://example.test/visible" }, "visible-session");
  await call("idle", {}, "visible-session");
  const visible = host.tabs.find(tab => tab.sessionId === "visible-session");
  host.isShowing = id => id === visible.id;
  const manual = host.createTab("__piora_browser_manual__", "https://example.test/manual");
  const borrowed = host.createTab("borrowed-session", "https://example.test/borrowed");
  assert.deepEqual([...control.idleTabIds()], [idle.id]);
  control.closeIdleTabs("idle-session");
  assert.equal(host.listTabs().some(tab => tab.id === idle.id), false);
  assert.equal(control.agentTabId("idle-session"), null);
  for (const id of [manual.id, borrowed.id, visible.id]) assert.ok(host.listTabs().some(tab => tab.id === id));
  assert.equal(host.listTabs().length, 6);
});

test("resident pressure sleeps least recently used live tabs without ever deleting one", async t => {
  const { host, control, call } = setup(t);
  const ids = [];
  for (const name of ["old-live", "old-unloaded", "new-unloaded", "new-live"]) {
    assert.equal((await call("open", { url: `https://example.test/${name}` }, name)).ok, true);
    await call("idle", {}, name);
    const tab = host.tabs.find(tab => tab.sessionId === name);
    tab.unloaded = name.includes("unloaded");
    ids.push(tab.id);
    host.nowMs += 1000;
  }
  control.noteUsed(ids[0]); // Recent use outranks creation order.
  host.tabPolicy = () => ({ ...DEFAULT_TAB_POLICY, residentLimit: 1 });
  assert.deepEqual(control.sweepIdle(), [ids[3]]);
  assert.deepEqual(control.sweepIdle(), []);
  assert.deepEqual(host.listTabs().map(tab => tab.id), ids);
  assert.deepEqual(host.listTabs().map(tab => tab.unloaded), [false, true, true, true]);
  assert.deepEqual(host.ops.filter(([op]) => op === "close"), []);
  assert.deepEqual(control.sweepIdle(host.nowMs + IDLE_UNLOAD_MS), [ids[0]]);
  assert.equal(host.listTabs().length, 4);
});

test("automatic reclamation preserves every protected category including pending requests", async t => {
  const { host, control, call } = setup(t);
  for (const name of ["active", "visible", "waiting", "protected", "pending"]) {
    await call("open", { url: `https://example.test/${name}` }, name);
    if (name !== "active") await call("idle", {}, name);
  }
  host.isShowing = id => host.tabs.find(tab => tab.id === id)?.sessionId === "visible";
  control.waiting.set("waiting", "user input");
  host.tabs.find(tab => tab.sessionId === "protected").vaultProtected = true;
  control.requestDepth.set("pending", 1);
  host.createTab("__piora_browser_manual__", "https://example.test/manual");
  host.createTab("borrowed", "https://example.test/borrowed");
  const before = host.listTabs().map(tab => tab.id);
  assert.deepEqual([...control.idleTabIds()], []);
  host.tabPolicy = () => ({ ...DEFAULT_TAB_POLICY, residentLimit: 1 });
  assert.deepEqual(control.sweepIdle(host.nowMs + IDLE_UNLOAD_MS), []);
  assert.deepEqual(host.listTabs().map(tab => tab.id), before);
});

test("pending requests time out, cancel, and fail together when the server exits", () => {
  const timers = new Map();
  let next = 1;
  const table = createPendingRequestTable({
    timeoutMs: 25,
    setTimer: (fn) => {
      const id = next;
      next += 1;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
  });
  const timed = new AbortController();
  table.track("a", timed);
  timers.get(1)();
  assert.equal(timed.signal.aborted, true);
  assert.match(String(timed.signal.reason), /timed out/);
  assert.equal(table.has("a"), false);

  const cancelled = new AbortController();
  table.track("b", cancelled);
  assert.equal(table.cancel("b"), true);
  assert.match(String(cancelled.signal.reason), /aborted/);
  assert.equal(table.cancel("missing"), false);

  const alive = new AbortController();
  table.track("c", alive);
  table.failAll(new Error("Web server process exited"));
  assert.match(String(alive.signal.reason), /Web server process exited/);
  assert.equal(table.size(), 0);
});

test("user mouse, keyboard and scroll input never locks subsequent browser actions", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  for (const type of ["mouseDown", "rawKeyDown", "keyDown", "char", "mouseWheel", "gestureScrollBegin"]) {
    host.emit(opened.value.tabId, "input-event", { type });
    const next = await call("press", { key: "ArrowDown" });
    assert.equal(next.ok, true, `${type}: ${next.error ?? "the next agent action completes"}`);
    assert.equal(control.status("session-a").operating, true);
  }
});

test("tab ownership rejects the main window, other sessions, the manual browser, and closed tabs", () => {
  const tabs = [
    { id: "own", sessionId: "session-a", webContentsId: 4, closed: false },
    { id: "other", sessionId: "session-b", webContentsId: 5, closed: false },
    { id: "manual", sessionId: "__piora_browser_manual__", webContentsId: 6, closed: false },
    { id: "main", sessionId: "session-a", webContentsId: 7, closed: false },
    { id: "gone", sessionId: "session-a", webContentsId: 8, closed: true },
  ];
  assert.equal(resolveOwnedTab({ sessionId: "session-a", agentTabId: "own", tabs, mainWebContentsId: 7 }).tab.id, "own");
  assert.match(resolveOwnedTab({ sessionId: "session-a", requestedTabId: "other", tabs, mainWebContentsId: 7 }).error, /another session/);
  assert.match(resolveOwnedTab({ sessionId: "session-a", requestedTabId: "main", tabs, mainWebContentsId: 7 }).error, /main window/);
  assert.match(resolveOwnedTab({ sessionId: "session-a", requestedTabId: "manual", tabs, mainWebContentsId: 7 }).error, /manual browser/);
  assert.match(resolveOwnedTab({ sessionId: "__piora_browser_manual__", tabs, mainWebContentsId: 7 }).error, /manual browser/);
  assert.match(resolveOwnedTab({ sessionId: "session-a", requestedTabId: "gone", tabs, mainWebContentsId: 7 }).error, /closed/);
  assert.match(resolveOwnedTab({ sessionId: "session-a", tabs, mainWebContentsId: 7 }).error, /Open a page first/);
});

test("password values never appear in a snapshot and a hint is appended", () => {
  const secret = "p@ss-should-not-leak";
  const text = formatSnapshot({
    title: "Login",
    url: "https://example.test/login",
    nodes: [
      { ref: "e1", tag: "input", type: "password", password: true, name: secret, value: secret },
      { ref: "e2", tag: "button", role: "button", name: "Sign in" },
    ],
    passwordField: true,
  });
  assert.equal(text.includes(secret), false);
  assert.match(text, /\[e1\] .*type=password — password field/);
  assert.match(text, /\[e2\] button — Sign in/);
  assert.match(text, new RegExp(PASSWORD_HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const password = { tagName: "INPUT", attrs: { type: "password" }, value: secret, text: "" };
  const button = { tagName: "BUTTON", attrs: {}, value: "", text: "Sign in" };
  for (const element of [password, button]) {
    element.getAttribute = (name) => element.attrs[name] || "";
    element.setAttribute = (name, value) => { element.attrs[name] = value; };
    element.getBoundingClientRect = () => ({ width: 40, height: 20, top: 0, left: 0, bottom: 20, right: 40 });
    Object.defineProperty(element, "innerText", { get: () => element.text });
  }
  const sandbox = {
    document: { title: "Login", querySelectorAll: () => [password, button] },
    window: { innerWidth: 1280, innerHeight: 800 },
    location: { href: "https://example.test/login" },
    getComputedStyle: () => ({ display: "block", visibility: "visible" }),
  };
  const collected = vm.runInNewContext(SNAPSHOT_COLLECT_SCRIPT, sandbox);
  assert.equal(JSON.stringify(collected).includes(secret), false);
  assert.equal(collected.passwordField, true);
  assert.equal(collected.nodes[0].password, true);
  assert.equal(password.attrs["data-piora-ref"], undefined);
  assert.doesNotMatch(SNAPSHOT_COLLECT_SCRIPT, /data-piora-ref/);
  assert.match(SNAPSHOT_COLLECT_SCRIPT, /__pioraRefs/);
  const held = sandbox.__pioraRefs.get("e1");
  assert.equal(typeof held.deref === "function" ? held.deref() : held, password);
  password.attrs["data-piora-ref"] = "e1";
  const replaced = vm.runInNewContext(SNAPSHOT_COLLECT_SCRIPT, sandbox);
  assert.equal(replaced.nodes[0].ref, "e1");
  assert.equal(sandbox.__pioraRefs.get("e9"), undefined);
});

test("desktop snapshot warns about visible embedded frames without traversing them", async (t) => {
  const { host, call } = setup(t);
  const frame = {
    tagName: "IFRAME",
    get contentDocument() { throw new Error("frame contents must not be read"); },
    getBoundingClientRect: () => ({ width: 350, height: 140, top: 0, left: 0, bottom: 140, right: 350 }),
  };
  const frames = [frame];
  const sandbox = {
    document: { querySelectorAll: (selector) => selector === "iframe, frame" ? frames : [] },
    window: { innerWidth: 1280, innerHeight: 800 },
    location: { href: "https://example.test/" },
    getComputedStyle: (node) => ({ display: node.hidden ? "none" : "block", visibility: "visible" }),
  };
  host.snapshot = vm.runInNewContext(SNAPSHOT_COLLECT_SCRIPT, sandbox);
  await call("open", { url: sandbox.location.href });
  const result = await call("snapshot");
  assert.equal(result.ok, true);
  assert.match(result.value.text, /embedded frame controls are not available/i);
  assert.match(result.value.text, /wait_for_user/);
  assert.equal(sandbox.__pioraRefs.size, 0);

  frame.hidden = true;
  host.snapshot = vm.runInNewContext(SNAPSHOT_COLLECT_SCRIPT, sandbox);
  const hidden = await call("snapshot");
  assert.equal(hidden.ok, true);
  assert.doesNotMatch(hidden.value.text, /embedded frame controls are not available/i);
});

test("scroll script moves the nearest scrollable ancestor instead of the document", () => {
  const make = (tag, style, parent) => {
    const element = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      parentElement: parent,
      style,
      scrollHeight: style.scrollHeight ?? 0,
      clientHeight: style.clientHeight ?? 0,
      scrollWidth: 0,
      clientWidth: 0,
      scrolled: null,
      intoView: false,
      scrollBy(amount) { this.scrolled = amount; },
      scrollIntoView() { this.intoView = true; },
    };
    return element;
  };
  const root = make("html", {}, null);
  const body = make("body", {}, root);
  const scroller = make("div", { overflowY: "auto", scrollHeight: 800, clientHeight: 100 }, body);
  const target = make("button", {}, scroller);
  target.attrs = { "data-piora-ref": "forged" };
  target.isConnected = true;
  const decoy = make("a", {}, body);
  decoy.attrs = { "data-piora-ref": "e4" };
  const document = {
    documentElement: root,
    body,
    scrollingElement: root,
    elementFromPoint: () => target,
    querySelector: (selector) => (selector.includes("e4") ? decoy : null),
  };
  const refs = new Map([["e4", { deref: () => target }]]);
  const context = { document, getComputedStyle: (element) => element.style, __pioraRefs: refs, result: null };
  const source = `${REF_LOOKUP_SOURCE}\n${SCROLL_FUNCTION_SOURCE}`;
  vm.runInNewContext(`${source}\nresult = pioraScroll({ x: 4, y: 4, deltaX: 0, deltaY: 50 });`, context);
  assert.equal(context.result.mode, "scrollBy");
  assert.equal(context.result.tag, "div");
  assert.equal(scroller.scrolled.left, 0);
  assert.equal(scroller.scrolled.top, 50);
  assert.equal(scroller.scrolled.behavior, "instant");
  assert.equal(root.scrolled, null);
  vm.runInNewContext(`${source}\nresult = pioraScroll({ ref: "e4", intoView: true });`, context);
  assert.equal(context.result.mode, "intoView");
  assert.equal(target.intoView, true);
  assert.equal(decoy.intoView, false);
  target.isConnected = false;
  vm.runInNewContext(`${source}\nresult = pioraScroll({ ref: "e4", intoView: true });`, context);
  assert.equal(context.result.ok, false);
  assert.equal(context.result.error, REF_NOT_FOUND_ERROR);
  assert.doesNotMatch(source, /data-piora-ref/);
});

test("answer-link tabs remain readable by their owning desktop Agent without exposing other sessions", async (t) => {
  const { host, call } = setup(t);
  const original = host.createTab("session-a", "https://example.test/original");
  const linked = host.createTab("session-a", "https://example.test/answer-link");
  const other = host.createTab("session-b", "https://example.test/other");
  host.createTab("__piora_browser_manual__", "https://example.test/private-manual");
  const listed = await call("tabs");
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.value.tabs.map(tab => tab.tabId), [original.id, linked.id]);
  const snapshot = await call("snapshot", { tabId: linked.id });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.value.tabId, linked.id);
  assert.equal(snapshot.value.url, "https://example.test/answer-link");
  assert.equal(host.tabs.find(tab => tab.id === original.id).url, "https://example.test/original");
  const denied = await call("snapshot", { tabId: other.id });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /another session/);
});

test("the hidden agent tab stays attached offscreen and only that tab skips throttling", async (t) => {
  const { host, control, call } = setup(t);
  host.createTab("session-a", "https://user.test/");
  const userTab = host.tabs[0].id;
  const opened = await call("open", { url: "https://example.test/start" });
  assert.equal(opened.ok, true);
  const agentTab = opened.value.tabId;
  assert.notEqual(agentTab, userTab);
  assert.equal(control.agentTabId("session-a"), agentTab);
  assert.deepEqual(host.ops.filter((op) => op[0] === "bounds").at(-1)[2], { ...AGENT_OFFSCREEN_BOUNDS });
  assert.equal(host.ops.some((op) => op[0] === "attach" && op[1] === agentTab), true);
  assert.equal(host.throttling.get(agentTab), false);
  assert.equal(host.throttling.has(userTab), false);
  assert.equal(host.commands.some((command) => command.method === "Emulation.setDeviceMetricsOverride" && command.tabId === agentTab && command.params.width === 1280 && command.params.height === 800 && command.params.deviceScaleFactor === 1 && command.params.mobile === false), true);
  assert.equal(host.commands.some((command) => command.tabId === userTab), false);
  const selfCheck = host.logs.filter((entry) => String(entry.message).includes("[browser-agent] offscreen-selfcheck"));
  assert.equal(selfCheck.length, 1);
  assert.match(selfCheck[0].message, /platform=linux/);
  assert.match(selfCheck[0].message, /visibilityState=visible/);
  assert.match(selfCheck[0].message, /image=32/);
  assert.equal(host.captures.every((capture) => capture.options.stayHidden === true && capture.options.stayAwake === true), true);
  await call("snapshot");
  assert.equal(host.logs.filter((entry) => String(entry.message).includes("offscreen-selfcheck")).length, 1, "self-check runs once per tab");
  assert.equal(host.throttling.get(userTab) === false, false);
});

test("showing the agent tab clears the device override and verifies innerWidth", async (t) => {
  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/start" });
  const agentTab = opened.value.tabId;
  host.ops.length = 0;
  host.commands.length = 0;
  host.shownId = agentTab;
  host.innerWidth = 639;
  await call("snapshot");
  const bounds = host.ops.filter((op) => op[0] === "bounds").map((op) => op[2]);
  assert.deepEqual(bounds[0], host.bounds);
  assert.equal(bounds.some((rect) => rect.width === host.bounds.width + 1), true);
  assert.deepEqual(bounds.at(-1), host.bounds);
  assert.equal(host.commands.some((command) => command.method === "Emulation.clearDeviceMetricsOverride"), true);
  assert.equal(host.isolated.some((callInfo) => callInfo.code === "innerWidth" && callInfo.worldId === ISOLATED_WORLD_ID), true);
  assert.equal(host.throttling.get(agentTab), true);
  host.ops.length = 0;
  host.commands.length = 0;
  host.innerWidth = 640;
  await call("press", { key: "Enter" });
  assert.equal(host.commands.some((command) => command.method === "Emulation.clearDeviceMetricsOverride"), false);
  host.shownId = null;
  await call("press", { key: "Tab" });
  assert.deepEqual(host.ops.filter((op) => op[0] === "bounds").at(-1)[2], { ...AGENT_OFFSCREEN_BOUNDS });
  assert.equal(host.throttling.get(agentTab), false);
  assert.equal(host.commands.some((command) => command.method === "Emulation.setDeviceMetricsOverride"), true);
});

test("switching tabs or ending the turn restores throttling on the previous agent tab", async (t) => {
  const { host, control, call } = setup(t);
  const first = await call("open", { url: "https://example.test/one" });
  const firstId = first.value.tabId;
  const second = await call("new_tab", { url: "https://example.test/two" });
  assert.equal(control.agentTabId("session-a"), second.value.tabId);
  assert.notEqual(second.value.tabId, firstId);
  assert.equal(host.throttling.get(firstId), true);
  assert.equal(host.ops.some((op) => op[0] === "detach" && op[1] === firstId), true);
  assert.equal(host.commands.some((command) => command.tabId === firstId && command.method === "Emulation.clearDeviceMetricsOverride"), true);
  assert.equal(host.throttling.get(second.value.tabId), false);
  await call("idle");
  assert.equal(host.throttling.get(second.value.tabId), true);
  assert.equal(control.status("session-a").operating, false);
  assert.deepEqual(control.heldTabs(), []);
});

test("the agent tab stays independent of the tab the user is looking at", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  const userTab = host.createTab("session-a", "https://user.test/").id;
  host.shownId = userTab;
  const shot = await call("snapshot");
  assert.equal(shot.value.tabId, agentTab);
  assert.equal(host.isolated.at(-1).tabId, agentTab);
  assert.equal(control.agentTabId("session-a"), agentTab);
  const routed = await call("snapshot", { tabId: userTab });
  assert.equal(routed.value.tabId, userTab);
  assert.equal(control.agentTabId("session-a"), agentTab);
  const hidden = host.createTab("session-a", "https://hidden.test/");
  const extra = await call("snapshot", { tabId: hidden.id });
  assert.equal(extra.value.tabId, hidden.id);
  assert.equal(control.agentTabId("session-a"), agentTab);
  assert.equal(host.throttling.get(agentTab), false);
  assert.equal(host.throttling.get(hidden.id), true);
  assert.equal(control.heldTabs().some((entry) => entry.id === hidden.id), false);
  const switched = await call("switch_tab", { tabId: userTab });
  assert.equal(switched.ok, true);
  assert.equal(control.agentTabId("session-a"), userTab);
});

test("closed tabs, foreign tabs, and the manual session are refused", async (t) => {
  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  host.createTab("session-b", "https://other.test/");
  const foreign = host.tabs.find((tab) => tab.sessionId === "session-b");
  const other = await call("click", { tabId: foreign.id, ref: "e1" });
  assert.equal(other.ok, false);
  assert.match(other.error, /another session/);
  host.tabs.push({ id: "main-tab", sessionId: "session-a", webContentsId: host.mainWebContentsId, closed: false, url: "https://app.test/", title: "App", unloaded: false, removed: false });
  const mainWindow = await call("click", { tabId: "main-tab", ref: "e1" });
  assert.match(mainWindow.error, /main window/);
  const manual = await call("open", { url: "https://example.test/" }, "__piora_browser_manual__");
  assert.match(manual.error, /manual browser/);
  host.closeTab(agentTab);
  const closed = await call("snapshot", { tabId: agentTab });
  assert.match(closed.error, /closed/);
});

test("evaluate still requires inspection while user input leaves normal actions available", async (t) => {
  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const evaluate = await call("evaluate", { text: "1+1" });
  assert.match(evaluate.error, /requires a matching inspected document token/);
  host.emit(opened.value.tabId, "input-event", { type: "mouseDown" });
  const clicked = await call("click", { ref: "e1" });
  assert.equal(clicked.ok, true, clicked.error);
  const reading = await call("snapshot");
  assert.equal(reading.ok, true);
  const pressed = await call("press", { key: "Enter" });
  assert.equal(pressed.ok, true, pressed.error);
});

test("screenshots use capturePage and scroll uses the isolated-world script", async (t) => {
  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/agent" });
  host.commands.length = 0;
  host.isolated.length = 0;
  const image = await call("screenshot");
  assert.equal(image.ok, true);
  assert.equal(image.value.imageBase64, "aGk=");
  assert.equal(host.captures.at(-1).options.stayHidden, true);
  assert.equal(host.captures.at(-1).options.stayAwake, true);
  assert.equal(host.commands.some((command) => command.method === "Page.captureScreenshot"), false);
  const scrolled = await call("scroll", { ref: "e2", deltaY: 180 });
  assert.equal(scrolled.ok, true);
  const script = host.isolated.at(-1);
  assert.equal(script.worldId, ISOLATED_WORLD_ID);
  assert.match(script.code, /function pioraScroll/);
  assert.match(script.code, /overflowY/);
  assert.match(script.code, /elementFromPoint/);
  assert.match(script.code, /__pioraRefs/);
  assert.doesNotMatch(script.code, /data-piora-ref/);
  assert.equal(host.commands.some((command) => /mouseWheel|dispatchMouseEvent/i.test(command.method)), false);
  const clicked = await call("click", { x: 3, y: 4 });
  const mouse = host.commands.filter((command) => command.method === "Input.dispatchMouseEvent").map((command) => command.params.type);
  assert.deepEqual(mouse.slice(-3), ["mouseMoved", "mousePressed", "mouseReleased"]);
  assert.equal(clicked.ok, true);
});

test("agent input and later user clicks both leave the browser ready for the next step", async (t) => {
  const { host, control, call } = setup(t);
  host.emitInputOnSend = true;
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  const clicked = await call("click", { ref: "e1" });
  assert.equal(clicked.ok, true);
  assert.equal(control.status("session-a").operating, true);
  assert.equal(control.inFlight(agentTab), 0);
  host.emit(agentTab, "input-event", { type: "mouseMove" });
  assert.equal((await call("press", { key: "ArrowDown" })).ok, true);
  host.emit(agentTab, "input-event", { type: "mouseDown" });
  assert.equal((await call("click", { x: 20, y: 30 })).ok, true);
});

test("a crashed or timed-out command clears in-flight state and later user input does not block recovery", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  const started = host.holdNextInput();
  const crashed = call("click", { ref: "e1" });
  await Promise.race([started, crashed.then(() => assert.fail("click finished before its input was held"))]);
  assert.equal(control.inFlight(agentTab) > 0, true);
  host.emit(agentTab, "render-process-gone");
  const crashedResult = await crashed;
  assert.match(crashedResult.error, /crashed/);
  assert.equal(control.inFlight(agentTab), 0);
  host.hangInput = false;
  host.emit(agentTab, "input-event", { type: "mouseDown" });
  assert.equal((await call("press", { key: "Enter" })).ok, true);

  const second = setup(t);
  const openedAgain = await second.call("open", { url: "https://example.test/agent" });
  second.host.hangInput = true;
  const timed = await second.call("type", { text: "hi" });
  assert.match(timed.error, /timed out/);
  assert.equal(second.control.inFlight(openedAgain.value.tabId), 0);
  second.host.hangInput = false;
  second.host.emit(openedAgain.value.tabId, "input-event", { type: "keyDown" });
  assert.equal((await second.call("press", { key: "Enter" })).ok, true);
});

test("a busy browser session bounds pending work without blocking tab management", async t => {
  const { host, call } = setup(t, { requestTimeoutMs: 2000 });
  assert.equal((await call("open", { url: "https://example.test/" })).ok, true);
  let release;
  host.ensureReady = () => new Promise(resolve => { release = resolve; });
  const pending = Array.from({ length: 4 }, () => call("screenshot"));
  await new Promise(setImmediate);
  assert.match((await call("screenshot")).error, /Browser is busy/);
  assert.equal((await call("tabs")).ok, true);
  release();
  for (const result of await Promise.all(pending)) assert.equal(result.ok, true);
});

test("visibility storms back off per tab and reattach without replaying input or navigating", async t => {
  const { host, control, call } = setup(t, { cdpTimeoutMs: 25, recoveryDelayMs: 60 });
  const tabId = (await call("open", { url: "https://example.test/form" })).value.tabId;
  host.shownId = tabId;
  assert.equal((await call("snapshot")).ok, true);
  host.shownId = null;
  const send = host.debuggerSend.bind(host);
  let attempts = 0, probes = 0;
  host.debuggerSend = (id, method, params) => {
    if (id === tabId && method === "Emulation.setDeviceMetricsOverride" && ++attempts <= 2) return new Promise(() => {});
    if (method === "Runtime.getHeapUsage" && ++probes === 1) return Promise.reject(new Error("busy"));
    return send(id, method, params);
  };
  const until = async condition => {
    for (let i = 0; i < 300 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(condition());
  };
  const burst = () => { for (let i = 0; i < 40; i++) control.afterVisibilityChange(); };
  const warnings = () => host.logs.filter(entry => entry.message.includes("visibility sync failed"));
  burst();
  await until(() => warnings().length > 0);
  assert.equal(attempts, 1);
  assert.equal(warnings().length, 1);
  burst();
  await until(() => control.status("session-a").recovering);
  burst();
  assert.match((await call("snapshot")).error, /Recovery in progress/);
  assert.equal(attempts, 2);
  assert.equal((await call("open", { url: "https://other.test/" }, "other")).ok, true);
  await until(() => attempts === 3 && !control.status("session-a").recovering);
  assert.equal(probes, 2);
  assert.equal(warnings().length, 1);
  assert.equal(host.ops.filter(op => op[0] === "load" && op[1] === tabId).length, 1);
  assert.equal((await call("snapshot")).ok, true);
});

test("destroying a tab drops its outstanding visibility sync without a warning", async t => {
  const { host, control, call } = setup(t);
  const tabId = (await call("open", { url: "https://example.test/" })).value.tabId;
  host.shownId = tabId;
  host.debuggerSend = () => new Promise(() => {});
  for (let i = 0; i < 30; i++) control.afterVisibilityChange();
  await new Promise(setImmediate);
  host.closeTab(tabId);
  host.emit(tabId, "destroyed");
  await new Promise(setImmediate);
  assert.equal(host.logs.some(entry => entry.message.includes("visibility sync failed")), false);
  assert.equal(control.status("session-a").recovering, undefined);
});

test("detach reports a closed tab and a session close detaches every tab", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/one" });
  await call("new_tab", { url: "https://example.test/two" });
  host.hangInput = true;
  const pending = call("press", { key: "a" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  host.emit(opened.value.tabId, "debugger-detach");
  const detached = await pending;
  assert.match(detached.error, /closed|timed out|Unsupported/);
  const closed = await call("session_closed");
  assert.equal(closed.ok, true);
  assert.equal(control.agentTabId("session-a"), null);
  assert.equal(host.tabs.filter((tab) => tab.sessionId === "session-a" && !tab.removed).length, 0);
  assert.equal(host.ops.filter((op) => op[0] === "detach-debugger").length >= 1, true);
});

test("agent quotas are live, scoped by conversation and independent of manual tabs", async (t) => {
  const { call, host } = setup(t);
  host.createTab("session-a", "https://example.test/manual");
  for (let index = 0; index < 20; index += 1) {
    const opened = await call("new_tab", { url: `https://example.test/${index}` });
    assert.equal(opened.ok, true, opened.error);
  }
  const blocked = await call("new_tab", { url: "https://example.test/extra" });
  assert.match(blocked.error, /20 agent browser tabs.*close unused tabs/);
  assert.equal((await call("new_tab", {}, "other")).ok, true);
  host.tabPolicy = () => ({ ...DEFAULT_TAB_POLICY, agentLimit: 21 });
  assert.equal((await call("new_tab")).ok, true);
  assert.match((await call("new_tab")).error, /21 agent browser tabs/);
  assert.equal(host.listTabs().filter(tab => tab.sessionId === "session-a").length, 22);
});

test("only a completed task tidies its eligible intermediate tabs and preserves results, pins and manual work", async t => {
  const { host, call } = setup(t);
  const add = async url => (await call("new_tab", url ? { url } : {})).value.tabId;
  const aborted = await add();
  await call("idle");
  assert.equal(host.listTabs().length, 1);
  host.tabPolicy = () => ({ ...DEFAULT_TAB_POLICY, tidyOnFinish: false });
  const previous = await add();
  const another = await add();
  await call("idle", { taskFinished: true });
  assert.equal(host.listTabs().length, 3);
  host.tabPolicy = () => DEFAULT_TAB_POLICY;
  const search = await add("https://www.google.com/search?q=fixture");
  const blank = await add();
  const duplicate = await add("https://example.test/result");
  const pinned = await add();
  const edited = await add();
  const kept = await add("https://example.test/notes");
  const result = await add("https://example.test/result");
  host.tabs.find(tab => tab.id === pinned).pinned = true;
  host.tabs.find(tab => tab.id === edited).sleepProtected = true;
  const manual = host.createTab("session-a", "about:blank");
  const other = host.createTab("session-b", "about:blank");
  assert.match((await call("close_tab", { tabId: pinned })).error, /pinned/);
  assert.equal(host.listTabs().length, 12);
  assert.equal((await call("idle", { taskFinished: true })).ok, true);
  assert.deepEqual(host.listTabs().map(tab => tab.id), [aborted, previous, another, pinned, edited, kept, result, manual.id, other.id]);
  assert.deepEqual(host.ops.filter(([op]) => op === "close").map(([, id]) => id).sort(), [search, blank, duplicate].sort());
});

test("an idle tab is discarded and the next interaction asks for a new snapshot", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/keep" });
  await call("idle");
  const unloaded = control.sweepIdle(host.nowMs + IDLE_UNLOAD_MS + 5);
  assert.deepEqual(unloaded, [opened.value.tabId]);
  const clicked = await call("click", { ref: "e1" });
  assert.equal(clicked.ok, false);
  assert.equal(clicked.error, REFS_INVALID_ERROR);
  host.snapshot = {
    title: "Reloaded",
    url: "https://example.test/keep",
    nodes: [{ ref: "e1", tag: "button", role: "button", name: "Go" }],
    truncated: false,
    passwordField: false,
  };
  const snapshot = await call("snapshot");
  assert.match(snapshot.value.text, /reloaded/);
  assert.match(snapshot.value.text, /\[e1\] button — Go/);
  const after = await call("click", { ref: "e1" });
  assert.equal(after.ok, true);
});

test("cancel and server restart fail the in-flight desktop request", async (t) => {
  const { host, control } = setup(t);
  const opened = await control.handleRequest({
    type: "pi-desktop:browser-agent-request",
    requestId: requestId(1),
    sessionId: "session-a",
    action: "open",
    url: "https://example.test/start",
  });
  assert.equal(opened.ok, true);
  let release = () => {};
  host.loadGate = new Promise((resolve) => { release = resolve; });
  const pending = control.handleRequest({
    type: "pi-desktop:browser-agent-request",
    requestId: requestId(2),
    sessionId: "session-a",
    action: "open",
    url: "https://example.test/next",
  });
  control.cancel(requestId(2));
  const cancelled = await pending;
  assert.match(cancelled.error, /aborted/);
  release();
  host.loadGate = new Promise(() => {});
  const restart = control.handleRequest({
    type: "pi-desktop:browser-agent-request",
    requestId: requestId(3),
    sessionId: "session-a",
    action: "open",
    url: "https://example.test/later",
  });
  control.failAll("Web server process exited");
  const failed = await restart;
  assert.match(failed.error, /Web server process exited/);
});

test("a desktop snapshot redacts password fields returned by the page", async (t) => {
  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/login" });
  const secret = "hunter2-secret";
  host.snapshot = {
    title: "Login",
    url: "https://example.test/login",
    nodes: [{ ref: "e1", tag: "input", type: "password", password: true, name: secret, value: secret }],
    truncated: false,
    passwordField: true,
  };
  const snapshot = await call("snapshot");
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.value.text.includes(secret), false);
  assert.match(snapshot.value.text, /password field/);
  assert.match(snapshot.value.text, /wait_for_user/);
  assert.equal(snapshot.value.text.includes(SENSITIVE_PAGE_HINT), false);
});

test("focus script reports a password field and typing into one succeeds without returning its value", async (t) => {
  const input = {
    nodeType: 1,
    isConnected: true,
    attrs: { type: "password" },
    value: "secret-value",
    focused: false,
    selected: false,
    getAttribute(name) { return this.attrs[name] || ""; },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    getBoundingClientRect: () => ({ left: 2, top: 4, width: 10, height: 8 }),
  };
  const sandbox = {
    document: { querySelector: () => null },
    __pioraRefs: new Map([["e1", { deref: () => input }]]),
    result: null,
  };
  vm.runInNewContext(`result = ${focusInvocation({ ref: "e1" })}`, sandbox);
  assert.equal(sandbox.result.password, true);
  assert.equal(sandbox.result.type, "password");
  assert.equal(input.focused, true);
  assert.equal(input.selected, false);
  assert.equal(JSON.stringify(sandbox.result).includes("secret-value"), false);
  assert.doesNotMatch(focusInvocation({ ref: "e1" }), /data-piora-ref/);

  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/login" });
  host.focusResult = { ok: true, x: 1, y: 1, width: 4, height: 4, type: "password", password: true };
  const refused = await call("type", { ref: "e1", text: "secret-value" });
  assert.equal(refused.ok, true, refused.error);
  assert.equal(host.commands.some((command) => command.method === "Input.insertText" && command.params.text === "secret-value"), true);
  assert.equal(JSON.stringify(refused).includes("secret-value"), false);
  host.focusResult = { ok: true, x: 1, y: 1, width: 4, height: 4, type: "text", password: false };
  const typed = await call("type", { ref: "e2", text: "hello" });
  assert.equal(typed.ok, true);
  assert.equal(host.commands.some((command) => command.method === "Input.insertText" && command.params.text === "hello"), true);
});

test("user input leaves idle and active browser turns available without a continue step", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  await call("idle");
  host.emit(agentTab, "input-event", { type: "mouseDown" });
  host.emit(agentTab, "input-event", { type: "keyDown" });
  host.emit(agentTab, "input-event", { type: "mouseWheel" });
  assert.equal(control.status("session-a").operating, false);
  assert.equal((await call("snapshot")).ok, true);
  host.emit(agentTab, "input-event", { type: "mouseMove" });
  assert.equal(control.status("session-a").operating, true);
  host.emit(agentTab, "input-event", { type: "mouseDown" });
  assert.equal((await call("scroll", { deltaY: 100 })).ok, true);
});

test("open, history, and reload wait for navigation and surface real load failures", async (t) => {
  assert.equal(isNonFatalNavigationError({ errorCode: -3 }), true);
  assert.equal(isNonFatalNavigationError({ code: "ERR_ABORTED" }), true);
  assert.equal(isNonFatalNavigationError({ message: "ERR_ABORTED (-3) loading 'https://example.test/'" }), true);
  assert.equal(isNonFatalNavigationError({ errorCode: -105 }), false);

  const created = setup(t);
  let releaseLoad = () => {};
  created.host.loadGate = new Promise((resolve) => { releaseLoad = resolve; });
  let createdDone = false;
  const creating = created.call("new_tab", { url: "https://example.test/fresh" }).then((result) => {
    createdDone = true;
    return result;
  });
  await new Promise(setImmediate);
  assert.equal(createdDone, false);
  const freshId = created.host.tabs.at(-1).id;
  assert.equal(created.host.tabs.find((tab) => tab.id === freshId).url, "https://example.test/fresh");
  releaseLoad();
  const createdResult = await creating;
  assert.equal(createdResult.ok, true);
  assert.equal(createdResult.value.tabId, freshId);

  const existing = setup(t);
  const first = await existing.call("open", { url: "https://example.test/first" });
  let releaseExisting = () => {};
  existing.host.loadGate = new Promise((resolve) => { releaseExisting = resolve; });
  let existingDone = false;
  const reopening = existing.call("open", { url: "https://example.test/second" }).then((result) => {
    existingDone = true;
    return result;
  });
  await new Promise(setImmediate);
  assert.equal(existingDone, false);
  assert.equal(existing.host.ops.filter((op) => op[0] === "load" && op[1] === first.value.tabId).length >= 2, true);
  releaseExisting();
  const reopened = await reopening;
  assert.equal(reopened.ok, true);
  assert.equal(reopened.value.url, "https://example.test/second");

  const aborted = setup(t);
  await aborted.call("open", { url: "https://example.test/start" });
  aborted.host.loadFailure = { message: "ERR_ABORTED (-3) loading 'https://example.test/next'", errorCode: -3, commit: true };
  const redirected = await aborted.call("open", { url: "https://example.test/next" });
  assert.equal(redirected.ok, true, redirected.error);

  const failed = setup(t);
  await failed.call("open", { url: "https://example.test/start" });
  failed.host.loadFailure = { message: "ERR_NAME_NOT_RESOLVED (-105) loading 'https://missing.test/'", errorCode: -105 };
  const missing = await failed.call("open", { url: "https://missing.test/" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Page failed to load/);
  assert.match(missing.error, /-105|ERR_NAME_NOT_RESOLVED/);

  const history = setup(t);
  const opened = await history.call("open", { url: "https://example.test/start" });
  let releaseHistory = () => {};
  history.host.historyGate = new Promise((resolve) => { releaseHistory = resolve; });
  let historyDone = false;
  const goingBack = history.call("back").then((result) => {
    historyDone = true;
    return result;
  });
  await new Promise(setImmediate);
  assert.equal(historyDone, false);
  assert.equal(history.host.ops.some((op) => op[0] === "back" && op[1] === opened.value.tabId), true);
  releaseHistory();
  const backed = await goingBack;
  assert.equal(backed.ok, true);
  history.host.historyGate = Promise.resolve();
  const forwarded = await history.call("forward");
  const reloaded = await history.call("reload");
  assert.equal(forwarded.ok, true);
  assert.equal(reloaded.ok, true);
  assert.match(reloaded.value.text, /reloaded|invalid/i);

  const timed = setup(t, { navigationTimeoutMs: 30, requestTimeoutMs: 500 });
  await timed.call("open", { url: "https://example.test/start" });
  timed.host.loadGate = new Promise(() => {});
  const timeout = await timed.call("open", { url: "https://example.test/slow" });
  assert.equal(timeout.ok, false);
  assert.match(timeout.error, /timed out/);
});

test("a hanging isolated script rejects on renderer crash and recovers after user input", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  const agentTab = opened.value.tabId;
  host.hangIsolated = true;
  const pending = call("snapshot");
  await new Promise((resolve) => setTimeout(resolve, 15));
  host.emit(agentTab, "render-process-gone");
  const crashed = await pending;
  assert.match(crashed.error, /crashed/);
  assert.equal(control.inFlight(agentTab), 0);
  host.hangIsolated = false;
  host.emit(agentTab, "input-event", { type: "mouseDown" });
  assert.equal((await call("snapshot")).ok, true);
});

test("a sensitive page hints at wait_for_user without blocking the snapshot", async (t) => {
  const { host, call } = setup(t);
  await call("open", { url: "https://shop.test/checkout" });
  host.snapshot = {
    title: "Checkout",
    url: "https://shop.test/checkout",
    nodes: [{ ref: "e1", tag: "button", role: "button", name: "Pay" }],
    truncated: false,
    passwordField: false,
    visibleText: "Payment and billing",
  };
  const snapshot = await call("snapshot");
  assert.equal(snapshot.ok, true);
  assert.match(snapshot.value.text, /\[e1\] button — Pay/);
  assert.match(snapshot.value.text, new RegExp(SENSITIVE_PAGE_HINT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("waiting rejects other actions and raw input alone cannot end it", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/login" });
  const began = await call("wait_begin", { reason: "Sign in to the account" });
  assert.equal(began.ok, true);
  assert.equal(host.ops.some((op) => op[0] === "activate" && op[1] === "session-a" && op[2] === opened.value.tabId), true);
  const activity = host.ops.filter((op) => op[0] === "activity").at(-1)[1];
  assert.equal(activity.waiting, true);
  assert.equal(activity.reason, "Sign in to the account");
  const idleDuringWait = await call("idle");
  assert.match(idleDuringWait.error, /waiting for the user/);
  host.nowMs += IDLE_UNLOAD_MS + 5;
  assert.deepEqual(control.sweepIdle(), []);
  assert.equal(host.tabs.find((tab) => tab.id === opened.value.tabId).unloaded, false);
  const blocked = await call("snapshot");
  assert.match(blocked.error, /waiting for the user/);
  const script = await call("evaluate", { text: "1", confirmed: true });
  assert.match(script.error, /waiting for the user/);
  host.emit(opened.value.tabId, "input-event", { type: "mouseDown" });
  host.emit(opened.value.tabId, "input-event", { type: "keyDown" });
  assert.equal(control.status("session-a").waiting, true);
  const ended = await call("wait_end");
  assert.equal(ended.ok, true);
  const stale = await call("click", { ref: "e1" });
  assert.equal(stale.error, REFS_INVALID_ERROR);
  host.emit(opened.value.tabId, "input-event", { type: "mouseDown" });
  assert.equal((await call("snapshot")).ok, true);
  assert.equal((await call("press", { key: "Enter" })).ok, true);
});

test("a wait after the turn ends still keeps the agent tab loaded", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/login" });
  await call("idle");
  const began = await call("wait_begin", { reason: "Sign in" });
  assert.equal(began.ok, true);
  host.nowMs += IDLE_UNLOAD_MS + 5;
  assert.deepEqual(control.sweepIdle(), []);
  assert.equal(host.tabs.find((tab) => tab.id === opened.value.tabId).unloaded, false);
  await call("wait_end");
});

test("desktop evaluate requires its document token and remains available after user input", async (t) => {
  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/app" });
  const denied = await call("evaluate", { text: "1+1" });
  assert.match(denied.error, /requires a matching inspected document token/);
  assert.equal(host.ops.some((op) => op[0] === "eval"), false);
  const check = await call("evaluate_check");
  assert.equal(check.ok, true, check.error);
  assert.equal(check.value.allowed, true);
  const allowed = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: check.value.navigationToken });
  assert.equal(allowed.ok, true, allowed.error);
  assert.equal(allowed.value.text, "2");
  assert.equal(host.ops.some((op) => op[0] === "eval" && op[2] === "1+1"), true);
  host.emit(opened.value.tabId, "input-event", { type: "mouseDown" });
  const next = await call("evaluate", { text: "1", confirmed: true, navigationToken: check.value.navigationToken });
  assert.equal(next.ok, true, next.error);
  const nextCheck = await call("evaluate_check");
  assert.equal(nextCheck.ok, true, nextCheck.error);
});

test("evaluate executes on login, password, payment and security pages without a setting", async t => {
  const { host, call } = setup(t);
  for (const [url, title, visibleText, passwordField] of [
    ["https://example.test/login", "Login", "Sign in", true],
    ["https://example.test/pay", "Checkout", "Payment and billing", false],
    ["https://example.test/security", "账号安全", "验证码", false],
  ]) {
    await call("open", { url });
    host.snapshot = { url, title, visibleText, passwordField, nodes: [], truncated: false };
    const check = await call("evaluate_check");
    assert.equal(check.value.allowed, true);
    assert.equal(check.value.reason, undefined);
    const ran = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: check.value.navigationToken });
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value.text, "2");
  }
  assert.equal(host.ops.filter(op => op[0] === "eval").length, 3);
  const check = await call("evaluate_check");
  host.snapshot.passwordField = true;
  assert.equal((await call("evaluate", { text: "1+1", confirmed: true, navigationToken: check.value.navigationToken })).ok, true, "adding a password field does not invalidate the document");
});

test("evaluate still rejects missing, stale and mismatched document tokens", async t => {
  assert.notEqual(formatNavigationToken("tab-a", 1, "https://example.test/a"), formatNavigationToken("tab-a", 2, "https://example.test/a"));
  assert.notEqual(formatNavigationToken("tab-a", 1, "https://example.test/a"), formatNavigationToken("tab-a", 1, "https://example.test/b"));
  assert.notEqual(formatNavigationToken("tab-a", 1, "https://example.test/a"), formatNavigationToken("tab-b", 1, "https://example.test/a"));
  assert.equal(navigationTokenTabId(formatNavigationToken("tab-a", 1, "https://example.test/a")), "tab-a");
  assert.equal(navigationTokenTabId("1:https://example.test/a"), "");

  const managerSource = readFileSync(new URL("../desktop/src/browser-manager.ts", import.meta.url), "utf8");
  const startNav = managerSource.slice(managerSource.indexOf('contents.on("did-start-navigation"'), managerSource.indexOf("contents.setWindowOpenHandler"));
  assert.match(startNav, /if \(isMainFrame\) this\.noteMainFrameNavigation\(tab\)/);
  const didNavigate = managerSource.slice(managerSource.indexOf('contents.on("did-navigate"'), managerSource.indexOf('contents.on("did-navigate-in-page"'));
  assert.match(didNavigate, /this\.noteMainFrameNavigation\(tab\)/);
  const inPage = managerSource.slice(managerSource.indexOf('contents.on("did-navigate-in-page"'), managerSource.indexOf('contents.on("did-fail-load"'));
  assert.match(inPage, /isMainFrame === true/);
  assert.match(inPage, /noteMainFrameNavigation/);
  assert.match(managerSource.slice(managerSource.indexOf("createAgentHost()")), /navigationToken:/);
  assert.match(managerSource, /formatNavigationToken\(tab\.id, tab\.navigationEpoch \?\? 0, tab\.vaultProtected \? "about:blank" : this\.tabUrl\(tab\)\)/);

  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/app" });
  const tabId = opened.value.tabId;
  const evalCount = () => host.ops.filter((op) => op[0] === "eval").length;

  host.snapshot = {
    title: "Docs",
    url: "https://example.test/docs",
    nodes: [{ ref: "e1", tag: "a", role: "link", name: "Guide" }],
    truncated: false,
    passwordField: false,
    visibleText: "hello",
  };
  const check = await call("evaluate_check");
  assert.equal(check.value.allowed, true);
  assert.equal(check.value.reason, undefined);
  assert.equal(check.value.url, "https://example.test/docs");
  const issued = check.value.navigationToken;
  const pageUrl = host.tabs.find((tab) => tab.id === tabId).url;

  const missing = await call("evaluate", { text: "1+1", confirmed: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, EVALUATE_PAGE_CHANGED_ERROR);
  assert.equal(evalCount(), 0);

  host.snapshot = {
    title: "Docs",
    url: "https://example.test/docs",
    nodes: [],
    truncated: false,
    passwordField: false,
    visibleText: "hello",
  };

  host.bumpNavigation(tabId);
  assert.equal(host.tabs.find((tab) => tab.id === tabId).url, pageUrl);
  const sameUrl = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: issued });
  assert.equal(sameUrl.ok, false);
  assert.equal(sameUrl.error, EVALUATE_PAGE_CHANGED_ERROR);
  assert.equal(evalCount(), 0);

  const afterNavigation = await call("evaluate_check");
  assert.equal(afterNavigation.value.allowed, true);
  assert.notEqual(afterNavigation.value.navigationToken, issued);
  const tab = host.tabs.find((candidate) => candidate.id === tabId);
  tab.url = "https://example.test/after";
  const renamed = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: afterNavigation.value.navigationToken });
  assert.equal(renamed.ok, false);
  assert.equal(renamed.error, EVALUATE_PAGE_CHANGED_ERROR);
  assert.equal(evalCount(), 0);

  tab.url = pageUrl;
  const ready = await call("evaluate_check");
  assert.equal(ready.value.allowed, true);
  const ran = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: ready.value.navigationToken });
  assert.equal(ran.ok, true, ran.error);
  assert.equal(ran.value.text, "2");
  assert.equal(evalCount(), 1);
  assert.equal(host.ops.some((op) => op[0] === "eval" && op[2] === "1+1"), true);
});

test("a confirmed evaluate token from tab A is refused after the agent switches to tab B with the same url and epoch", async (t) => {
  const { host, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/docs" });
  assert.equal(opened.ok, true, opened.error);
  const tabA = opened.value.tabId;
  const created = await call("new_tab", { url: "https://example.test/docs" });
  assert.equal(created.ok, true, created.error);
  const tabB = created.value.tabId;
  assert.notEqual(tabA, tabB);
  const back = await call("switch_tab", { tabId: tabA });
  assert.equal(back.ok, true, back.error);
  const check = await call("evaluate_check");
  assert.equal(check.ok, true, check.error);
  assert.equal(check.value.allowed, true);
  assert.equal(check.value.tabId, tabA);
  const urlA = host.tabs.find((tab) => tab.id === tabA).url;
  const urlB = host.tabs.find((tab) => tab.id === tabB).url;
  assert.equal(urlA, urlB);
  assert.equal(host.navigationEpoch.get(tabA) ?? 0, host.navigationEpoch.get(tabB) ?? 0);
  assert.equal(navigationTokenTabId(check.value.navigationToken), tabA);
  assert.notEqual(host.navigationToken(tabA), host.navigationToken(tabB));
  const switched = await call("switch_tab", { tabId: tabB });
  assert.equal(switched.ok, true, switched.error);
  const rejected = await call("evaluate", { text: "1+1", confirmed: true, navigationToken: check.value.navigationToken });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, EVALUATE_PAGE_CHANGED_ERROR);
  assert.equal(host.ops.some((op) => op[0] === "eval"), false);

  const extension = readFileSync(new URL("../extensions/piora-browser.ts", import.meta.url), "utf8");
  const checkFn = extension.slice(extension.indexOf("async function desktopEvaluateCheck"), extension.indexOf("export async function waitForBrowserUser"));
  assert.match(checkFn, /tabId: typeof record\.tabId === "string" \? record\.tabId\.trim\(\) : ""/);
  const confirmed = extension.slice(
    extension.indexOf('if (params.action === "evaluate" && desktopBackendSelected())'),
    extension.indexOf("} else if (desktopBackendSelected())"),
  );
  assert.match(confirmed, /tabId: pageCheck\.tabId/);
  assert.match(confirmed, /navigationToken: outcome\.navigationToken/);
});

test("agent creation uses its own new tab and never reuses or closes another session to get a slot", () => {
  const source = readFileSync(new URL("../desktop/src/browser-manager.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /MAX_TABS|rejectAgentCreateAtCapacity|reclaimIdleTab/);
  assert.match(source, /deferLoad = false/);
  const agentHost = source.slice(source.indexOf("createAgentHost()"));
  assert.match(source, /this\.agentControl\?\.sweepIdle\(undefined, id\)/);
  assert.match(agentHost, /tabPolicy: \(\) => this\.preferences\.tabPolicy\(\)/);
  assert.match(agentHost, /this\.createTab\(url, false, sessionId, undefined, true\)/);
});

test("type without a ref accepts a focused password field without returning its value", async (t) => {
  const password = { nodeType: 1, tagName: "INPUT", getAttribute: (name) => (name === "type" ? "password" : "") };
  const text = { nodeType: 1, tagName: "INPUT", getAttribute: (name) => (name === "type" ? "text" : "") };
  const shadowHost = { nodeType: 1, tagName: "DIV", shadowRoot: { activeElement: password } };
  const frame = { nodeType: 1, tagName: "IFRAME", contentDocument: { activeElement: password } };
  const crossOrigin = {
    nodeType: 1,
    tagName: "IFRAME",
    get contentDocument() { throw new Error("cross-origin"); },
  };
  const run = (active) => {
    const sandbox = { document: { activeElement: active }, result: null };
    vm.runInNewContext(`result = ${ACTIVE_ELEMENT_PASSWORD_SCRIPT}`, sandbox);
    return sandbox.result;
  };
  assert.equal(run(password).password, true);
  assert.equal(run(text).password, false);
  assert.equal(run(shadowHost).password, true);
  assert.equal(run(frame).password, true);
  assert.equal(run(crossOrigin).password, null);
  assert.equal(run(crossOrigin).reason, "inaccessible-frame");
  const nullDocument = { nodeType: 1, tagName: "FRAME", contentDocument: null };
  assert.equal(run(nullDocument).password, null);
  assert.equal(run(nullDocument).reason, "inaccessible-frame");
  const throwingChild = {
    nodeType: 1,
    tagName: "IFRAME",
    contentDocument: { get activeElement() { throw new Error("cross-origin"); } },
  };
  assert.equal(run(throwingChild).password, null);
  assert.notEqual(run(crossOrigin).password, false);
  assert.equal(run(null).password, null);
  assert.equal(run(null).reason, "no-focus");
  const body = { nodeType: 1, tagName: "BODY" };
  assert.equal(run(body).password, null);
  assert.equal(run(body).reason, "non-editable");
  const button = { nodeType: 1, tagName: "BUTTON" };
  assert.equal(run(button).password, null);
  assert.equal(run(button).reason, "non-editable");
  const disabledInput = { nodeType: 1, tagName: "INPUT", disabled: true, getAttribute: (name) => (name === "type" ? "text" : "") };
  assert.equal(run(disabledInput).password, null);
  assert.equal(run(disabledInput).reason, "non-editable");
  const readOnlyInput = { nodeType: 1, tagName: "INPUT", readOnly: true, getAttribute: (name) => (name === "type" ? "text" : "") };
  assert.equal(run(readOnlyInput).password, null);
  assert.equal(run(readOnlyInput).reason, "non-editable");
  assert.match(ACTIVE_ELEMENT_PASSWORD_SCRIPT, /shadowRoot/);
  assert.match(ACTIVE_ELEMENT_PASSWORD_SCRIPT, /contentDocument/);

  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/login" });
  host.activePassword = true;
  host.commands.length = 0;
  const refused = await call("type", { text: "secret-value" });
  assert.equal(refused.ok, true, refused.error);
  assert.equal(host.commands.some((command) => command.method === "Input.insertText" && command.params.text === "secret-value"), true);
  assert.equal(JSON.stringify(refused).includes("secret-value"), false);
  assert.equal(host.isolated.some((entry) => entry.worldId === ISOLATED_WORLD_ID && entry.code.includes("isPasswordInput")), true);
  host.activePassword = false;
  const typed = await call("type", { text: "hello" });
  assert.equal(typed.ok, true, typed.error);
  assert.equal(host.commands.some((command) => command.method === "Input.insertText" && command.params.text === "hello"), true);
});

test("type without a ref fails closed when focus cannot be inspected", async (t) => {
  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/login" });
  const refuse = async (probe) => {
    host.passwordProbe = probe;
    host.commands.length = 0;
    const result = await call("type", { text: "secret-value" });
    assert.equal(result.ok, false);
    assert.equal(result.error, PASSWORD_FOCUS_UNCONFIRMED_ERROR);
    assert.equal(host.commands.some((command) => command.method === "Input.insertText"), false);
  };
  await refuse({ value: { password: null, reason: "inaccessible-frame" } });
  await refuse({ value: null });
  await refuse({ value: undefined });
  await refuse({ value: "no" });
  await refuse({ reject: new Error("isolated world failed") });
  host.passwordProbe = { value: { password: false } };
  host.commands.length = 0;
  const typed = await call("type", { text: "hello" });
  assert.equal(typed.ok, true, typed.error);
  assert.equal(host.commands.some((command) => command.method === "Input.insertText" && command.params.text === "hello"), true);
});

test("type into an iframe or frame target fails closed and sends no insertText", async (t) => {
  const frameTarget = {
    nodeType: 1,
    isConnected: true,
    tagName: "IFRAME",
    attrs: {},
    getAttribute() { return ""; },
    focus() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 10 }),
  };
  const sandbox = {
    document: { querySelector: () => null },
    __pioraRefs: new Map([["e9", { deref: () => frameTarget }]]),
    result: null,
  };
  vm.runInNewContext(`result = ${focusInvocation({ ref: "e9" })}`, sandbox);
  assert.equal(sandbox.result.tag, "iframe");
  assert.equal(sandbox.result.password, false);

  const { host, call } = setup(t);
  await call("open", { url: "https://example.test/embed" });
  for (const tag of ["iframe", "FRAME"]) {
    host.focusResult = { ok: true, x: 1, y: 1, width: 4, height: 4, type: "", password: false, tag };
    host.commands.length = 0;
    const refused = await call("type", { ref: "e9", text: "hello" });
    assert.equal(refused.ok, false);
    assert.equal(refused.error, PASSWORD_FOCUS_UNCONFIRMED_ERROR);
    assert.equal(host.commands.some((command) => command.method === "Input.insertText"), false);
  }
});

test("idle unload discards agent-opened tabs and keeps user and manual tabs", async (t) => {
  const { host, control, call } = setup(t);
  const opened = await call("open", { url: "https://example.test/agent" });
  host.createTab("session-a", "https://example.test/form");
  host.createTab("__piora_browser_manual__", "https://example.test/manual");
  const userTab = host.tabs.find((tab) => tab.url === "https://example.test/form");
  const manualTab = host.tabs.find((tab) => tab.sessionId === "__piora_browser_manual__");
  const switched = await call("switch_tab", { tabId: userTab.id });
  assert.equal(switched.ok, true, switched.error);
  assert.equal(control.agentTabId("session-a"), userTab.id);
  await call("idle");
  control.noteUsed(opened.value.tabId);
  control.noteUsed(userTab.id);
  control.noteUsed(manualTab.id);
  host.nowMs += IDLE_UNLOAD_MS + 5;
  const unloaded = control.sweepIdle();
  assert.deepEqual(unloaded, [opened.value.tabId]);
  assert.equal(host.tabs.find((tab) => tab.id === opened.value.tabId).unloaded, true);
  assert.equal(userTab.unloaded, false);
  assert.equal(manualTab.unloaded, false);
  assert.equal(host.ops.some((op) => op[0] === "discard" && op[1] === userTab.id), false);
  assert.equal(host.ops.some((op) => op[0] === "discard" && op[1] === manualTab.id), false);
});

test("server exit idles every session and restores offscreen tabs without closing them", async (t) => {
  const { host, control, call } = setup(t);
  const first = await call("open", { url: "https://example.test/one" });
  const second = await call("open", { url: "https://example.test/two" }, "session-b");
  await call("wait_begin", { reason: "Sign in" }, "session-b");
  assert.equal(control.status("session-a").operating, true);
  assert.equal(control.status("session-b").waiting, true);
  assert.equal(host.throttling.get(first.value.tabId), false);
  host.shownId = second.value.tabId;
  control.failAll("Web server process exited");
  const idled = await control.idleAll();
  assert.equal(idled.includes("session-a"), true);
  assert.equal(idled.includes("session-b"), true);
  assert.equal(control.status("session-a").operating, false);
  assert.equal(control.status("session-b").operating, false);
  assert.equal(control.status("session-b").waiting, false);
  assert.equal(host.throttling.get(first.value.tabId), true);
  assert.equal(host.throttling.get(second.value.tabId), true);
  assert.equal(host.commands.some((command) => command.tabId === first.value.tabId && command.method === "Emulation.clearDeviceMetricsOverride"), true);
  assert.equal(host.ops.some((op) => op[0] === "detach" && op[1] === first.value.tabId), true);
  assert.equal(host.ops.some((op) => op[0] === "detach" && op[1] === second.value.tabId), false);
  assert.equal(host.tabs.filter((tab) => !tab.removed).length, 2);
  const activity = host.ops.filter((op) => op[0] === "activity" && op[1].sessionId === "session-a").at(-1)[1];
  assert.equal(activity.operating, false);
  assert.equal(activity.waiting, false);
  const manager = readFileSync(new URL("../desktop/src/browser-manager.ts", import.meta.url), "utf8");
  const main = readFileSync(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
  assert.match(manager, /failAgentRequests\(message: string\): void \{\s*this\.agentControl\?\.failAll\(message\);\s*void this\.agentControl\?\.idleAll\(\)/);
  assert.match(manager, /Browser manager was closed[\s\S]*void this\.agentControl\?\.idleAll\(\)/);
  assert.match(main, /onProcessExit: \(\) => \{\s*desktopBrowserManager\?\.failAgentRequests\("Web server process exited"\);/);
});

test("an active session with no request for 3 minutes auto-idles unless it is waiting or in flight", async (t) => {
  const timers = [];
  const { host, control, call } = setup(t, {
    setIntervalTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return { fn, ms };
    },
    clearIntervalTimer: () => {},
  });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60_000);
  const opened = await call("open", { url: "https://example.test/hold" });
  host.nowMs += AUTO_IDLE_MS - 1;
  assert.deepEqual(await control.sweepAutoIdle(), []);
  assert.equal(control.status("session-a").operating, true);
  host.nowMs += 1;
  const idled = await control.sweepAutoIdle();
  assert.deepEqual(idled, ["session-a"]);
  assert.equal(control.status("session-a").operating, false);
  assert.equal(host.throttling.get(opened.value.tabId), true);
  assert.equal(host.commands.some((command) => command.tabId === opened.value.tabId && command.method === "Emulation.clearDeviceMetricsOverride"), true);
  assert.equal(host.tabs.find((tab) => tab.id === opened.value.tabId).removed, false);
  assert.equal(host.logs.some((entry) => String(entry.message).includes("[browser-agent] auto-idle")), true);

  await call("snapshot");
  const started = host.holdNextInput();
  const pending = call("type", { text: "still-running" });
  await Promise.race([started, pending.then(() => assert.fail("type finished before its input was held"))]);
  host.nowMs += AUTO_IDLE_MS + 5;
  assert.deepEqual(await control.sweepAutoIdle(), []);
  assert.equal(control.status("session-a").operating, true);
  host.hangInput = false;
  host.emit(opened.value.tabId, "render-process-gone");
  const crashed = await pending;
  assert.match(crashed.error, /crashed/);

  await call("snapshot");
  await call("wait_begin", { reason: "Sign in" });
  host.nowMs += AUTO_IDLE_MS + 5;
  assert.deepEqual(await control.sweepAutoIdle(), []);
  assert.equal(control.status("session-a").waiting, true);
  await call("wait_end");
  host.nowMs += AUTO_IDLE_MS + 5;
  timers[0].fn();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(control.status("session-a").operating, false);
  assert.equal(host.logs.filter((entry) => String(entry.message).includes("[browser-agent] auto-idle")).length >= 2, true);
});

for (const hideDuringProbe of [false, true]) {
  test(`surface transition reconciles ${hideDuringProbe ? "visibility" : "bounds"} changed during CDP probe`, async (t) => {
    const { host, control, call } = setup(t);
    const opened = await call("open", { url: "https://example.test/" });
    const tabId = opened.value.tabId;
    host.shownId = tabId;
    const original = host.executeIsolated.bind(host);
    let release;
    host.executeIsolated = (id, world, code) => code === "innerWidth"
      ? new Promise((resolve) => { release = resolve; })
      : original(id, world, code);
    const pending = call("snapshot");
    while (!release) await new Promise(setImmediate);
    host.bounds = { x: 500, y: 40, width: 850, height: 600 };
    if (hideDuringProbe) host.shownId = null;
    control.afterVisibilityChange();
    host.ops.length = 0;
    release(639);
    await pending;
    assert.deepEqual(host.ops.filter(([kind]) => kind === "bounds").at(-1)[2],
      hideDuringProbe ? { ...AGENT_OFFSCREEN_BOUNDS } : host.bounds);
    assert.equal(host.throttling.get(tabId), !hideDuringProbe);
    assert.equal(host.ops.filter(([kind, , rect]) => kind === "bounds" && rect.width === 640).length, 0);
  });
}


test("login observations require stable signed-in state and stale wait cleanup cannot end a new handoff", async t => {
  const { host, control, call } = setup(t);
  const { BROWSER_LOGIN_STATE_SCRIPT } = await jiti.import("../desktop/src/browser-login.ts");
  const original = host.executeIsolated.bind(host);
  let loginState = { ready: true, loginVisible: true, authenticated: false, url: "https://example.test/login" };
  host.executeIsolated = (tabId, world, code) => code === BROWSER_LOGIN_STATE_SCRIPT ? Promise.resolve(loginState) : original(tabId, world, code);
  const opened = await call("open", { url: loginState.url });
  await call("wait_begin", { reason: "Sign in", purpose: "login", waitId: "old" });
  assert.equal(control.status("session-a").purpose, "login");
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, false);
  loginState = { ...loginState, loginVisible: false };
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, false, "closing a form alone is inconclusive");
  loginState = { ...loginState, ready: false };
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, false, "a loading page resets the stable observations");
  loginState = { ...loginState, ready: true, authenticated: true };
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, false);
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, true);
  await call("wait_begin", { reason: "Confirm payment", purpose: "confirmation", waitId: "new" });
  await call("wait_end", { waitId: "old" });
  assert.equal(control.status("session-a").waiting, true);
  assert.equal((await call("wait_check", { waitId: "old" })).value.completed, false);
  await call("wait_end", { waitId: "new" });
  assert.equal(control.status("session-a").waiting, false);
  assert.equal(host.tabs.find(tab => tab.id === opened.value.tabId).closed, false);
});

test("a browser handoff resumes only after input on its visible tab and stable page progress", async t => {
  const { host, control, call } = setup(t);
  const { browserInteractionProbe } = await jiti.import("../desktop/src/browser-interaction-wait.ts");
  const original = host.executeIsolated.bind(host);
  let page = { ready: true, route: "https://example.test/review", dialogs: 1, forms: 1, challenges: 0, notices: 0, marker: false };
  host.executeIsolated = (tabId, world, code) => code === browserInteractionProbe() ? Promise.resolve(page) : original(tabId, world, code);
  const { value: { tabId } } = await call("open", { url: page.route });
  const other = await call("open", { url: "https://example.test/other" }, "session-b");
  const waitId = "review";
  const check = async () => (await call("wait_check", { waitId })).value;
  await call("wait_begin", { waitId, reason: "Review the local form", purpose: "confirmation" });

  host.shownId = other.value.tabId;
  control.noteUserInteraction("session-a", other.value.tabId);
  control.noteUserInteraction("session-a", tabId);
  const before = page;
  page = { ...page, route: "https://example.test/updated", dialogs: 0 };
  assert.equal((await check()).completed, false);
  host.nowMs += 1000;
  assert.equal((await check()).completed, false, "background navigation and input from another tab do not finish the wait");

  page = before;
  host.shownId = tabId;
  control.noteUserInteraction("session-a", tabId);
  assert.equal((await check()).completed, false, "focus and ordinary clicks leave the wait pending");
  assert.match((await call("press", { key: "Enter" })).error, /waiting for the user/);
  page = { ...page, dialogs: 0, notices: 1 };
  assert.equal((await check()).completed, false);
  host.nowMs += 500;
  assert.equal((await check()).completed, false);
  page = { ...page, ready: false };
  assert.equal((await check()).completed, false);
  page = { ...page, ready: true };
  assert.equal((await check()).completed, false, "a transient page cannot provide the stability samples");
  host.nowMs += 750;
  assert.deepEqual(await check(), { completed: true, verificationRequired: true });

  await call("wait_end", { waitId });
  assert.equal(control.status("session-a").waiting, false);
  assert.equal((await call("click", { ref: "e1" })).error, REFS_INVALID_ERROR);
  assert.equal((await call("snapshot")).ok, true);
});

test("an explicit browser completion marker can indicate an out-of-page action", async t => {
  const { host, call } = setup(t);
  const { browserInteractionProbe } = await jiti.import("../desktop/src/browser-interaction-wait.ts");
  const original = host.executeIsolated.bind(host);
  const selector = "#review-confirmed";
  let page = { ready: true, route: "https://example.test/review", dialogs: 0, forms: 0, challenges: 0, notices: 0, marker: false };
  host.executeIsolated = (tabId, world, code) => code === browserInteractionProbe(selector) ? Promise.resolve(page) : original(tabId, world, code);
  await call("open", { url: page.route });
  await call("wait_begin", { waitId: "first", purpose: "confirmation", reason: "Complete external confirmation", selector });
  const check = async waitId => (await call("wait_check", { waitId })).value;
  assert.equal((await check("first")).completed, false);
  page = { ...page, marker: true };
  assert.equal((await check("first")).completed, false);
  host.nowMs += 750;
  assert.deepEqual(await check("first"), { completed: true, verificationRequired: true });
  await call("wait_begin", { waitId: "second", purpose: "confirmation", reason: "Complete another confirmation", selector });
  await call("wait_end", { waitId: "first" });
  host.nowMs += 750;
  assert.equal((await check("first")).completed, false);
  assert.equal((await check("second")).completed, false, "a marker already present before the wait cannot complete it");
  await call("wait_end", { waitId: "second" });
});

test("already signed-in pages and marker-free SPAs resume verification within three seconds", async t => {
  const { host, call } = setup(t);
  const { BROWSER_LOGIN_STATE_SCRIPT } = await jiti.import("../desktop/src/browser-login.ts");
  const original = host.executeIsolated.bind(host);
  let state = { ready: true, loginVisible: false, authenticated: true, url: "https://example.test/home" };
  host.executeIsolated = (id, world, code) => code === BROWSER_LOGIN_STATE_SCRIPT ? Promise.resolve(state) : original(id, world, code);
  await call("open", { url: state.url });
  await call("wait_begin", { reason: "Sign in", purpose: "login", waitId: "already" });
  assert.equal((await call("wait_check", { waitId: "already" })).value.completed, false);
  host.nowMs += 250;
  assert.equal((await call("wait_check", { waitId: "already" })).value.completed, true);
  for (const pathname of ["/home", "/auth"]) {
    state = { ...state, authenticated: false, url: `https://example.test${pathname}` };
    await call("wait_begin", { reason: "登录", purpose: "login", waitId: "spa" });
    const started = host.nowMs;
    let resumedAt;
    for (let elapsed = 0; elapsed <= 2750; elapsed += 250) {
      host.nowMs = started + elapsed;
      state = { ...state, url: `https://example.test${pathname}?heartbeat=${elapsed}` };
      const result = (await call("wait_check", { waitId: "spa" })).value;
      assert.equal(result.verificationRequired, true);
      if (result.completed) { resumedAt = elapsed; break; }
    }
    assert.equal(resumedAt, 1500, "a changing URL or retained /auth must not starve verification");
  }
  state = { ...state, loginVisible: true, authenticated: true };
  await call("wait_begin", { reason: "2FA", purpose: "login", waitId: "otp" });
  host.nowMs += 60_000;
  assert.equal((await call("wait_check", { waitId: "otp" })).value.completed, false, "visible password/OTP steps still belong to the user");
});


test("silent recovery adopts a replacement tab without revealing a user handoff", async t => {
  const { host, call, control } = setup(t);
  const opened = await call("open", { url: "https://example.test/login" });
  let replacement;
  host.recoverLogin = async id => {
    assert.equal(id, opened.value.tabId);
    host.closeTab(id); replacement = host.createTab("session-a", "https://example.test/home");
    return { status: "ready", tabId: replacement.id };
  };
  assert.equal((await call("recover_login")).value.status, "ready");
  assert.equal(control.status("session-a").tabId, replacement.id);
  assert.equal(control.status("session-a").waiting, false);
  assert.equal((await call("snapshot")).value.tabId, replacement.id);
});

test("manual completion replaces protected login documents before returning to the agent", async t => {
  const { host, call, control } = setup(t);
  const { BROWSER_LOGIN_STATE_SCRIPT } = await jiti.import("../desktop/src/browser-login.ts");
  const original = host.executeIsolated.bind(host);
  let state = { ready: true, loginVisible: true, authenticated: false, url: "https://example.test/login" };
  host.executeIsolated = (id, world, code) => code === BROWSER_LOGIN_STATE_SCRIPT ? Promise.resolve(state) : original(id, world, code);
  const opened = await call("open", { url: state.url });
  host.tabs.find(tab => tab.id === opened.value.tabId).vaultProtected = true;
  let replacement;
  host.finishLogin = id => { host.closeTab(id); replacement = host.createTab("session-a", state.url); return replacement.id; };
  await call("wait_begin", { reason: "Sign in", purpose: "login", waitId: "protected" });
  state = { ...state, loginVisible: false, authenticated: true, url: "https://example.test/home" };
  assert.equal((await call("wait_check", { waitId: "protected" })).value.completed, false);
  assert.equal((await call("wait_check", { waitId: "protected" })).value.completed, true);
  await call("wait_end", { waitId: "protected" });
  assert.equal(control.status("session-a").tabId, replacement.id);
  assert.equal((await call("snapshot")).value.tabId, replacement.id);
});
