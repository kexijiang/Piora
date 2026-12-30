import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";

const { createBrowserAgentControl } = await createJiti(import.meta.url).import("../desktop/src/browser-agent-control.ts");
const browserPermissions = await createJiti(import.meta.url).import("../desktop/src/browser-permissions.ts");
const browserLogin = await createJiti(import.meta.url).import("../desktop/src/browser-login.ts");
const credentialSso = await createJiti(import.meta.url).import("../desktop/src/credential-sso.ts");
const browserLoginExecutor = await createJiti(import.meta.url).import("../desktop/src/browser-login-executor.ts");
const browserPreferences = await createJiti(import.meta.url).import("../desktop/src/browser-preferences.ts");
const tabPolicy = await createJiti(import.meta.url).import("../desktop/src/browser/tab-policy.ts");
const browserImportSources = await createJiti(import.meta.url).import("../desktop/src/browser/import-sources.ts");

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../desktop/src/browser-manager.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const logicModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL("../desktop/src/browser-agent-logic.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: logicModule, exports: logicModule.exports, require, process });
const compiledTools = new Map();
function loadWithElectron(electron, entry) {
  const modules = new Map();
  const load = filename => {
    if (modules.has(filename)) return modules.get(filename).exports;
    let code = compiledTools.get(filename);
    if (!code) {
      code = ts.transpileModule(readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      compiledTools.set(filename, code);
    }
    const record = { exports: {} };
    modules.set(filename, record);
    const localRequire = id => id === "electron" ? electron
      : id.startsWith(".") ? load(resolve(dirname(filename), id.replace(/\.js$/, ".ts"))) : require(id);
    const factory = vm.runInThisContext("(function(require,module,exports,__dirname){" + code + "\n})", {filename});
    factory(localRequire, record, record.exports, dirname(filename));
    return record.exports;
  };
  return load(resolve(import.meta.dirname, "../desktop/src/browser", entry));
}
const bounds = { x: 500, y: 100, width: 600, height: 700 };

test("native viewport converts shell zoom and clips every edge to the host content area", async t => {
  const { viewport, views, action } = setup(t);
  await action({ action: "navigate", url: "https://viewport.example/" });
  assert.equal(viewport(true, { x: 100, y: 80, width: 400, height: 200 }), true);
  assert.deepEqual(JSON.parse(JSON.stringify(views[0].bounds)), { x: 125, y: 100, width: 500, height: 250 });
  viewport(true, { x: -20, y: 0, width: 1100, height: 1000 });
  assert.deepEqual(JSON.parse(JSON.stringify(views[0].bounds)), { x: 0, y: 0, width: 1200, height: 900 });
});

test("download settings update the live session, reject untrusted IPC and choose fixed or prompted destinations", async t => {
  const root = mkdtempSync(join(tmpdir(), "piora-browser-native-download-"));
  const { browserSession, views, handlers, api, manager } = setup(t, root);
  try {
    const preferences = input => handlers.get(api.BROWSER_PREFERENCES_CHANNEL)({ trusted: true }, input);
    assert.throws(() => handlers.get(api.BROWSER_PREFERENCES_CHANNEL)({}, { directory: root, askEachTime: false }), /Untrusted/);
    const directory = join(root, "中文 Files");
    preferences({ directory, askEachTime: false });
    assert.equal(browserSession.downloadPath, directory);
    class Item extends EventEmitter {
      getFilename() { return "report.txt"; } getTotalBytes() { return 10; } getReceivedBytes() { return 0; }
      getURL() { return "https://download.example/report.txt"; } isPaused() { return false; } canResume() { return false; }
      getSavePath() { return this.path ?? ""; } setSavePath(value) { this.path = value; }
      setSaveDialogOptions(options) { this.dialog = options; }
    }
    const first = new Item(), second = new Item();
    const event = { preventDefault() { assert.fail("valid downloads must continue"); } };
    browserSession.emit("will-download", event, first, views[0].webContents);
    browserSession.emit("will-download", event, second, views[0].webContents);
    assert.equal(first.path, join(directory, "report.txt"));
    assert.equal(second.path, join(directory, "report (1).txt"), "concurrent downloads cannot overwrite each other");
    first.emit("done", {}, "cancelled"); second.emit("done", {}, "completed");
    preferences({ directory, askEachTime: true });
    const prompt = new Item(); browserSession.emit("will-download", event, prompt, views[0].webContents);
    assert.equal(prompt.path, undefined, "leaving savePath unset lets Electron present its native save dialog");
    assert.equal(prompt.dialog.defaultPath, join(directory, "report.txt"));
    prompt.emit("done", {}, "cancelled");
    assert.equal(new browserPreferences.BrowserPreferences(join(root, "browser-preferences.json")).downloads("").askEachTime, true);
  } finally { manager.destroy(); assert.equal(dirname(root), resolve(tmpdir())); rmSync(root, { recursive: true, force: true }); }
});

test("native browser uses explicit monospace defaults and keyboard/menu zoom stays scoped to the site", async t => {
  const root = mkdtempSync(join(tmpdir(), "piora-browser-native-zoom-"));
  const { action, views, manager } = setup(t, root);
  try {
    await action({ action: "navigate", url: "https://first.example/terminal" });
    assert.equal(views[0].options.webPreferences.defaultFontSize, 16);
    assert.equal(views[0].options.webPreferences.defaultFontFamily.monospace, browserPreferences.browserFontPreferences().defaultFontFamily.monospace);
    const input = key => views[0].webContents.emit("before-input-event", { preventDefault() {} }, { type: "keyDown", key, control: true });
    input("="); assert.equal(views[0].webContents.zoom, 0.5);
    input("-"); assert.equal(views[0].webContents.zoom, 0);
    input("+"); assert.equal(views[0].webContents.zoom, 0.5);
    assert.equal(new browserPreferences.BrowserPreferences(join(root, "browser-preferences.json")).zoomLevel("https://first.example/other"), 0.5);
    await action({ action: "navigate", url: "https://second.example/" }); assert.equal(views[0].webContents.zoom, 0);
    await action({ action: "navigate", url: "https://first.example/back" }); assert.equal(views[0].webContents.zoom, 0.5);
    await action({ action: "zoom_out" }); assert.equal(views[0].webContents.zoom, 0);
    input("+"); input("0"); assert.equal(views[0].webContents.zoom, 0);
  } finally { manager.destroy(); assert.equal(dirname(root), resolve(tmpdir())); rmSync(root, { recursive: true, force: true }); }
});

function setup(t, profileDirectory) {
  const ownProfile = profileDirectory === undefined;
  profileDirectory ??= mkdtempSync(join(tmpdir(), "piora-browser-view-fixture-"));
  const handlers = new Map();
  const views = [];
  const logs = [];
  const menus = [];
  const permissionPrompts = [];
  class Contents extends EventEmitter {
    zoom = 0;
    getZoomFactor() { return Math.pow(1.2, this.zoom); }
    setZoomLevel(level) { this.zoom = level; }
    debugger = { isAttached: () => false };
    url = "about:blank";
    loads = [];
    closeCount = 0;
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, clear() {} };
    setWindowOpenHandler(handler) { this.openWindow = handler; }
    getURL() { return this.url; }
    getTitle() { return "Test login page"; }
    isDestroyed() { return this.closeCount > 0; }
    close() { this.closeCount += 1; }
    async loadURL(url) {
      this.loads.push(url);
      this.url = url;
      this.emit("did-navigate", {}, url, 200, "OK");
    }
  }
  class View {
    webContents = new Contents();
    visible = false;
    constructor(options) { this.options = options; views.push(this); }
    setBackgroundColor() {}
    setBounds(rect) { this.bounds = rect; }
    setVisible(visible) { this.visible = visible; }
  }
  const win = Object.assign(new EventEmitter(), {
    visible: true,
    minimized: false,
    destroyed: false,
    isVisible() { return this.visible; },
    isMinimized() { return this.minimized; },
    isDestroyed() { return this.destroyed; },
    getContentBounds() {
      return { x: 0, y: 0, width: this.minimized ? 0 : 1200, height: this.minimized ? 0 : 900 };
    },
    webContents: { isDestroyed: () => false, getZoomFactor: () => 1.25, send() {} },
    contentView: {
      children: [],
      addChildView(view) {
        assert.equal(this.children.includes(view), false, "do not attach twice");
        this.children.push(view);
      },
      removeChildView(view) {
        assert.equal(this.children.includes(view), true, "only detach attached views");
        this.children.splice(this.children.indexOf(view), 1);
      },
    },
  });
  const makeSession = () => Object.assign(new EventEmitter(), {
    cookies: Object.assign(new EventEmitter(), { flushStore: async () => {} }),
    flushStorageData() {},
    setDownloadPath(value) { this.downloadPath = value; },
    async setProxy(value) { this.proxy = value; },
    allowNTLMCredentialsForDomains(domains) { this.authDomains = domains; },
    setPermissionCheckHandler(handler) { this.checkPermission = handler; },
    setPermissionRequestHandler(handler) { this.requestPermission = handler; },
  });
  const browserSession = makeSession();
  const partitions = new Map([["persist:piora-browser", browserSession]]);
  const electron = {
    dialog: { showMessageBox: async (_window, options) => { permissionPrompts.push(options); return { response: 0, checkboxChecked: false }; } },
    Menu: { buildFromTemplate(template) {
      const menu = { template, popup(options) { this.options = options; } };
      menus.push(menu);
      return menu;
    } },
    app: { getPath: name => name === "downloads" ? join(profileDirectory, "Downloads") : profileDirectory, isPackaged: false },
    WebContentsView: View,
    safeStorage: { isEncryptionAvailable: () => false },
    session: { fromPartition: id => {
      if (!partitions.has(id)) partitions.set(id, makeSession());
      return partitions.get(id);
    } },
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      removeHandler: (channel) => handlers.delete(channel),
    },
  };
  const commonJs = { exports: {} };
  vm.runInNewContext(compiled, {
    module: commonJs,
    exports: commonJs.exports,
    require: (id) => id === "electron"
      ? electron
      : id === "./browser/tools.js" ? loadWithElectron(electron, "tools.ts")
      : id === "./browser/profiles.js" ? loadWithElectron(electron, "profiles.ts")
      : id === "./browser/tab-policy.js" ? tabPolicy
      : id === "./browser/import-sources.js" ? browserImportSources
      : id === "./credential-vault-ipc.js"
        ? { getCredentialVault: () => ({ candidates: () => [] }) }
      : id === "./credential-fill.js"
        ? { credentialFillScript: () => { throw new Error("Visibility fixture has no unlocked credentials"); } }
      : id === "./browser-preferences.js"
        ? browserPreferences
      : id === "./browser-permissions.js"
        ? browserPermissions
      : id === "./browser-login.js"
        ? browserLogin
      : id === "./credential-sso.js"
        ? credentialSso
      : id === "./browser-login-executor.js"
        ? browserLoginExecutor
        : id === "./browser-agent-logic.js"
          ? logicModule.exports
          : require(id),
    process, URL, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, __dirname: "desktop-fixture",
  });
  const api = commonJs.exports;
  const manager = new api.DesktopBrowserManager(win, {
    info: (...args) => logs.push(args), warn() {}, error() {},
  }, (event) => event.trusted === true);
  t.after(() => {
    manager.destroy();
    if (ownProfile) rmSync(profileDirectory, { recursive: true, force: true });
  });
  const invoke = (channel, ...args) => handlers.get(channel)({ trusted: true }, ...args);
  return {
    manager, win, views, logs, handlers, api, menus, browserSession, partitions, permissionPrompts,
    action: (input) => invoke(api.BROWSER_ACTION_CHANNEL, input),
    viewport: (visible, rect = bounds) => invoke(api.BROWSER_VIEWPORT_CHANNEL, rect, visible),
    state: () => invoke(api.BROWSER_GET_STATE_CHANNEL),
    bookmarks: (nodes, point = { x: 500, y: 90 }) => invoke(api.BROWSER_BOOKMARK_MENU_CHANNEL, nodes, point),
  };
}

test("website permissions prompt through the native host only for the visible owned main frame", async t => {
  const { action, viewport, views, browserSession, permissionPrompts } = setup(t);
  await action({ action: "navigate", url: "https://meet.example.com/call" });
  viewport(true);
  const contents = views[0].webContents;
  const details = { isMainFrame: true, requestingUrl: contents.getURL(), mediaTypes: ["audio"] };
  const ask = overrides => new Promise(resolve => browserSession.requestPermission(contents, "media", resolve, { ...details, ...overrides }));
  assert.equal(await ask(), true);
  assert.equal(permissionPrompts.length, 1);
  assert.match(permissionPrompts[0].message, /https:\/\/meet\.example\.com.*麦克风/);
  assert.deepEqual(Array.from(permissionPrompts[0].buttons), ["允许", "拒绝", "暂不决定"]);
  assert.equal(permissionPrompts[0].cancelId, 2);
  assert.equal(browserSession.checkPermission(contents, "media", "https://meet.example.com", { ...details, mediaType: "audio" }), true);
  assert.equal(browserSession.checkPermission(contents, "media", "https://meet.example.com", { ...details, mediaType: "video" }), false);
  assert.equal(await ask({ isMainFrame: false }), false);
  viewport(false);
  assert.equal(await ask({ mediaTypes: ["video"] }), false);
  assert.equal(permissionPrompts.length, 1);
});

test("isolated sessions protect submitted forms without staging or saving credentials in the shared vault", async t => {
  const { action, manager } = setup(t);
  const url = "https://sso.example.com/login";
  const sessionId = "private-profile";
  const writes = [];
  manager.credentialVault = () => ({
    allowedUrl: () => true, candidates: () => [], automaticCredential: () => undefined,
    rememberedStatus: () => ({ enabled: true, entries: writes.map(() => ({ url, enabled: true })) }),
    rememberLogin: () => writes.push(url),
  });
  await action({ action: "set_session", sessionId });
  await action({ action: "set_profile", sessionId, profile: { isolated: true, label: "Testing" } });
  await action({ action: "navigate", sessionId, url });
  const tab = manager.tabs.find(item => item.sessionId === sessionId);
  assert.ok(tab.profile.id);
  const contents = tab.view.webContents;
  const frame = contents.mainFrame = { url };
  const event = { senderFrame: frame, returnValue: null };
  contents.emit("ipc-message-sync", event, "piora:credential-policy", { url });
  contents.executeJavaScriptInIsolatedWorld = async () => ({
    ready: true, loginVisible: false, authenticated: true, url: "https://sso.example.com/home",
  });
  contents.emit("ipc-message", event, "piora:login-username", { url, username: "fixture-user" });
  const staged = Boolean(tab.loginUsername);
  // Even a legacy preload sending an account must not reach the shared store.
  contents.emit("ipc-message", event, "piora:remember-login-candidate", { url, username: "fixture-user", password: "fixture-password" });
  assert.equal(tab.vaultProtected, true);
  await contents.loadURL("https://sso.example.com/home");
  for (let i = 0; tab.vaultProtected && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(writes, []);
  assert.equal(staged, false);
  assert.equal(event.returnValue.allowed, false);
  assert.equal(event.returnValue.isolated, true);
  assert.equal(manager.rememberedCandidates.size, 0);
  assert.equal(tab.vaultProtected, false, "full navigation after a successful private login releases the tab");
  assert.equal(contents.isDestroyed(), false);
});

test("HTTP capture policy checks the actual browser main frame and origin on every request", async t => {
  const { action, views, manager } = setup(t);
  await action({ action: "navigate", url: "http://portal.internal/login" });
  const contents = views[0].webContents;
  contents.mainFrame = { url: "http://portal.internal/login" };
  let allowed = false;
  manager.credentialVault = () => ({ allowedUrl: () => allowed });
  const ask = (frame, url) => {
    const replies = [];
    const event = { senderFrame: frame, set returnValue(value) { replies.push(value); } };
    contents.emit("ipc-message-sync", event, "piora:credential-policy", { url });
    assert.equal(replies.length, 1, "Electron commits the first synchronous IPC reply");
    return replies[0].allowed;
  };
  assert.equal(ask(contents.mainFrame, contents.mainFrame.url), false);
  allowed = true;
  assert.equal(ask(contents.mainFrame, contents.mainFrame.url), true);
  assert.equal(ask({ url: contents.mainFrame.url }, contents.mainFrame.url), false);
  assert.equal(ask(contents.mainFrame, "http://evil.internal/login"), false);
  allowed = false;
  assert.equal(ask(contents.mainFrame, contents.mainFrame.url), false);
});

test("more than 20 tabs keep state reads, links and native page events safe in a new session", async t => {
  const { manager, action, state, views, menus } = setup(t);
  for (let index = 1; index < 20; index++) await action({ action: "new_tab" });
  assert.equal(manager.tabs.length, 20);
  await action({ action: "new_tab" });
  await action({ action: "set_session", sessionId: "without-a-tab" });
  const empty = state();
  assert.equal(empty.tabCount, 21);
  assert.equal(empty.activeTabId, "");
  assert.equal(empty.tabs.length, 0);
  assert.equal(empty.url, "about:blank");
  for (const event of ["page-title-updated", "did-start-loading", "did-stop-loading", "did-navigate", "render-process-gone"]) {
    assert.doesNotThrow(() => views[0].webContents.emit(event, {}, "Title"));
  }
  assert.equal(manager.tabs.length, 21, "state notifications must not create tabs");
  views[0].webContents.emit("context-menu", {}, { linkURL: "https://example.test/link" });
  assert.equal(menus.at(-1).template[0].enabled, true);
  menus.at(-1).template[0].click();
  assert.equal(state().tabCount, 22);
  assert.equal(state().tabs.length, 0, "links stay with their source conversation");
  await action({ action: "set_session" });
  const last = state().tabs.at(-1).id;
  await action({ action: "close_tab", tabId: last });
  await action({ action: "set_session", sessionId: "without-a-tab" });
  assert.equal(state().tabs.length, 0, "free capacity does not make selection create a blank tab");
  await action({ action: "new_tab" });
  assert.equal(state().tabs.length, 1);
  await action({ action: "close_tab", tabId: state().activeTabId });
  assert.equal(state().tabs.length, 0, "closing the last tab releases a slot");
  await action({ action: "navigate", url: "https://example.test/recovered" });
  await new Promise(setImmediate);
  assert.equal(state().url, "https://example.test/recovered");
});

test("closing or destroying isolated tabs releases listeners and keeps only the manual partition", async t => {
  const { manager, action, state } = setup(t);
  for (let i = 0; i < 24; i++) {
    await action({ action: "set_session", sessionId: "session-" + i });
    assert.equal(state().profile.isolated, true);
    await action({ action: "new_tab" });
    const tab = manager.tabs.at(-1);
    const { session, id } = tab.profile;
    assert.equal(session.cookies.listenerCount("changed"), 1);
    if (i % 2) await action({ action: "close_tab", tabId: tab.id });
    else {
      tab.view.webContents.close();
      tab.view.webContents.emit("destroyed");
    }
    assert.equal(manager.profiles.has(id), false);
    assert.equal(manager.profiles.size, 1);
    assert.equal(session.cookies.listenerCount("changed"), 0);
    assert.equal(session.listenerCount("will-download"), 0);
    assert.equal(manager.activeTabIds.has("session-" + i), false);
  }
  await manager.flushStorage();
  assert.equal(manager.closingProfiles.size, 0);
});

test("preview host captures only an attached native view and scales the JPEG without changing its viewport", async t => {
  const { manager, action, state, viewport, views } = setup(t);
  const host = manager.createAgentHost();
  await action({ action: "set_session", sessionId: "preview" });
  await action({ action: "new_tab", url: "https://gallery.test/" });
  await new Promise(setImmediate);
  const id = state().activeTabId;
  const view = views.at(-1);
  const contents = view.webContents;
  const events = [];
  const buildImage = width => ({
    isEmpty: () => false,
    getSize: () => ({ width, height: 800 }),
    resize: size => buildImage(size.width),
    toJPEG: quality => { events.push({ width, quality }); return Buffer.from("synthetic"); },
  });
  contents.capturePage = async (clip, options) => {
    assert.equal(clip, undefined);
    assert.equal(options.stayAwake, false);
    assert.equal(options.stayHidden, true);
    return buildImage(1280);
  };
  assert.equal(await host.capturePreview(id, "card"), null);
  viewport(true);
  const before = { ...view.bounds };
  assert.equal(await host.capturePreview(id, "card"), Buffer.from("synthetic").toString("base64"));
  await host.capturePreview(id, "expanded");
  assert.deepEqual(events, [{ width: 800, quality: 65 }, { width: 1280, quality: 82 }]);
  assert.deepEqual({ ...view.bounds }, before);
  contents.capturePage = async () => {
    manager.tabs.find(tab => tab.id === id).vaultProtected = true;
    return buildImage(1280);
  };
  await assert.rejects(host.capturePreview(id, "card"), /private/);
  assert.equal(events.length, 2, "newly protected pixels never reach JPEG encoding");
});

for (const entry of ["agent", "manual"]) {
  test(`${entry} creation above the budget sleeps the oldest tab without deleting any session's pages`, async t => {
    const { manager, action, state } = setup(t);
    const host = manager.createAgentHost();
    const control = createBrowserAgentControl(host);
    manager.bindAgentControl(control);
    // Seed ownership/idle state; Electron rendering and agent navigation are outside this fixture.
    for (let i = 0; i < 18; i++) await action({ action: "new_tab" });
    const idle = host.createTab("idle-session", "about:blank");
    control.metaOf(idle.id).agentOpened = true;
    control.noteUsed(idle.id);
    assert.equal(state().tabCount, 20);
    await action({ action: "set_session", sessionId: "new-session" });
    assert.equal(state().tabs.length, 0);
    assert.equal(state().tabCount, 20);
    assert.equal(state().idleTabCount, 1);
    if (entry === "agent") host.createTab("new-session", "about:blank");
    else await action({ action: "new_tab" });
    assert.equal(state().tabCount, 21);
    assert.equal(state().tabs.length, 1);
    assert.equal(host.listTabs().some(tab => tab.id === idle.id), true);
    assert.equal(state().idleTabCount, 1);
    assert.equal(state().tabOverview.residentCount, 20);
    assert.equal(host.listTabs().filter(tab => tab.unloaded).length, 1);
    host.createTab("another-session", "about:blank");
    await action({ action: "new_tab" });
    assert.equal(state().tabCount, 23);
    assert.equal(state().tabs.length, 2);
    assert.equal(state().tabOverview.residentCount, 20);
    await action({ action: "close_tab", tabId: state().activeTabId });
    host.createTab("another-session", "about:blank");
    assert.equal(state().tabCount, 23);
    assert.equal(state().tabOverview.residentCount, 20);
  });
}

test("100 tab identities survive budget pressure and session-scoped sleep without a global close", async t => {
  const { manager, action, state } = setup(t);
  const host = manager.createAgentHost();
  manager.bindAgentControl(createBrowserAgentControl(host));
  await action({ action: "set_session", sessionId: "earlier" });
  for (let index = 0; index < 89; index++) await action({ action: "new_tab" });
  await action({ action: "set_session", sessionId: "current" });
  for (let index = 0; index < 10; index++) await action({ action: "new_tab" });
  const before = state();
  assert.equal(before.tabCount, 100);
  assert.equal(before.tabOverview.residentCount, 20);
  assert.equal(host.listTabs().filter(page => page.unloaded).length, 80);
  assert.equal(before.tabOverview.groups.find(group => group.sessionId === "current").sleepable, 9);
  const active = before.activeTabId;
  await action({ action: "sleep_tabs", sessionId: "current" });
  assert.equal(state().tabOverview.residentCount, 11);
  assert.equal(state().tabs.filter(page => page.unloaded).length, 9);
  assert.equal(state().activeTabId, active);
  assert.equal(host.listTabs().filter(page => page.sessionId === "earlier" && !page.unloaded).length, 10);
  await action({ action: "close_idle_tabs", sessionId: "current" });
  assert.equal(state().tabCount, 100, "manual pages never become agent cleanup candidates");
  assert.equal(new Set(host.listTabs().map(page => page.id)).size, 100);
});

test("pin, form input, active media, and credential protection can exceed the target without blocking creation", async t => {
  const { manager, action, state, handlers, api } = setup(t);
  manager.bindAgentControl(createBrowserAgentControl(manager.createAgentHost()));
  const sessionId = state().sessionId;
  const apply = tabs => handlers.get(api.BROWSER_PREFERENCES_CHANNEL)({ trusted: true }, { action: "set_tabs", tabs });
  assert.throws(() => handlers.get(api.BROWSER_PREFERENCES_CHANNEL)({}, { action: "get_tabs" }), /Untrusted/);
  await action({ action: "pin_tab", sessionId, tabId: state().activeTabId, pinned: true });
  await action({ action: "new_tab" });
  manager.tabs[1].view.webContents.emit("ipc-message", {}, "piora:tab-edited");
  await action({ action: "new_tab" });
  manager.tabs[2].view.webContents.isCurrentlyAudible = () => true;
  await action({ action: "new_tab" });
  manager.tabs[3].vaultProtected = true;
  apply({ ...tabPolicy.DEFAULT_TAB_POLICY, residentLimit: 1 });
  await action({ action: "new_tab" });
  assert.equal(state().tabOverview.residentCount, 5);
  assert.equal(state().tabOverview.groups[0].sleepable, 0);
  await action({ action: "new_tab" });
  assert.equal(state().tabs.length, 6);
  assert.deepEqual([...state().tabs].filter(tab => tab.unloaded).map(tab => tab.id), ["tab-5"]);
  await action({ action: "pin_tab", sessionId, tabId: "tab-1", pinned: false });
  assert.equal(state().tabs[0].unloaded, true);
  await action({ action: "switch_tab", tabId: "tab-1" });
  assert.equal(state().activeTabId, "tab-1");
  assert.equal(state().tabs[0].unloaded, undefined);
  assert.equal(state().tabs[5].unloaded, true);
  assert.equal(state().tabs[1].unloaded, undefined);
  assert.equal(state().tabs[2].unloaded, undefined);
  assert.equal(state().tabs[3].unloaded, undefined);
});

test("recent records stay in the original conversation, can be reopened, and are cleared on deletion", async t => {
  const { manager, action, state } = setup(t);
  manager.bindAgentControl(createBrowserAgentControl(manager.createAgentHost()));
  const sessionId = "alice";
  const url = "https://example.test/notes";
  await action({ action: "set_session", sessionId });
  await action({ action: "new_tab", url });
  await new Promise(setImmediate);
  const tabId = state().activeTabId;
  await action({ action: "close_tab", tabId });
  assert.equal(state().tabOverview.recent[0].url, url);
  await action({ action: "set_session", sessionId: "bob" });
  assert.equal(state().tabOverview.recent.length, 0);
  assert.equal(JSON.stringify(state()).includes(url), false);
  await assert.rejects(action({ action: "reopen_tab", sessionId, tabId }), /conversation changed/);
  await assert.rejects(action({ action: "reopen_tab", sessionId: "bob", tabId }), /unavailable/);
  await action({ action: "set_session", sessionId });
  await action({ action: "reopen_tab", sessionId, tabId });
  await new Promise(setImmediate);
  assert.equal(state().url, url);
  assert.notEqual(state().activeTabId, tabId);
  assert.equal(state().tabOverview.recent.length, 0);
  await action({ action: "close_tab", tabId: state().activeTabId });
  await manager.handleAgentRequest({ action: "session_closed", requestId: "00000000-0000-4000-8000-000000000001", sessionId });
  assert.equal(state().tabOverview.recent.length, 0);
});

test("a concurrent readiness check shares the wake navigation instead of replacing it with about:blank", async t => {
  const { manager, action, state, views } = setup(t);
  const id = state().activeTabId;
  const url = "https://example.test/resume";
  await action({ action: "navigate", url });
  manager.discardTab(id);
  const wake = manager.restoreTab(id);
  const ready = manager.ensureTabReady(id);
  await new Promise(setImmediate);
  const guest = views.at(-1).webContents;
  assert.deepEqual(guest.loads, [url]);
  guest.emit("did-stop-loading");
  await Promise.all([wake, ready]);
  assert.equal(state().url, url);
  assert.equal(state().activeTabId, id);
});

test("unloaded tabs can be closed without being restored or replaced by state reads", async t => {
  const { manager, action, state } = setup(t);
  const id = state().activeTabId;
  manager.discardTab(id);
  await action({ action: "close_tab", tabId: id });
  assert.equal(manager.tabs.length, 0);
  assert.equal(state().activeTabId, "");
  assert.equal(manager.tabs.length, 0);
});

for (const failure of ["load", "renderer", "timeout"]) {
  test(`navigation ${failure} failure is handled while Electron loadURL is still pending`, async (t) => {
    const { manager, views, state } = setup(t);
    state();
    const contents = views[0].webContents;
    const tab = manager.tabs.find((candidate) => candidate.view.webContents === contents);
    let finishLoad;
    contents.loadURL = () => new Promise((resolve) => { finishLoad = resolve; });
    const pending = manager.loadTabUrl(tab, "https://unreachable.example.test/");
    const checked = assert.rejects(pending, failure === "load"
      ? /ERR_NAME_NOT_RESOLVED/
      : failure === "renderer" ? /crash/i : /timed out/);
    await new Promise(setImmediate);
    if (failure === "load") contents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "https://unreachable.example.test/", true);
    else if (failure === "renderer") contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    else manager.settleNavigation(tab, new Error("Navigation timed out after 30 seconds."));
    // Keep loadURL pending across an event-loop turn: the navigation rejection
    // must already be observed or Node terminates the desktop main process.
    await new Promise(setImmediate);
    finishLoad();
    await checked;
  });
}

test("concurrent preparations share the first blank load and preserve an existing page", async (t) => {
  const { manager, views, state } = setup(t);
  state();
  const contents = views[0].webContents;
  const tab = manager.tabs.find((candidate) => candidate.view.webContents === contents);
  contents.url = "";
  let complete;
  let loads = 0;
  contents.loadURL = async (url) => {
    loads += 1;
    await new Promise((resolve) => { complete = resolve; });
    contents.url = url;
    contents.emit("did-stop-loading");
  };
  const host = manager.createAgentHost();
  const first = host.ensureReady(tab.id);
  const second = host.ensureReady(tab.id);
  await new Promise(setImmediate);
  assert.equal(loads, 1);
  complete();
  await Promise.all([first, second]);
  assert.equal(contents.getURL(), "about:blank");
  assert.equal(tab.initialLoad, undefined);
  contents.url = "https://example.test/existing";
  await host.ensureReady(tab.id);
  assert.equal(loads, 1);
  assert.equal(contents.getURL(), "https://example.test/existing");
});

for (const redirect of [false, true]) {
  test(`navigation waits for page completion after ${redirect ? "a replaced load" : "loadURL resolves"}`, async (t) => {
    const { manager, views, state } = setup(t);
    state();
    const contents = views[0].webContents;
    const tab = manager.tabs.find((candidate) => candidate.view.webContents === contents);
    contents.loadURL = async () => {
      if (redirect) throw Object.assign(new Error("ERR_ABORTED"), { code: "ERR_ABORTED", errno: -3 });
    };
    let completed = false;
    const pending = manager.loadTabUrl(tab, "https://example.test/").then(() => { completed = true; });
    await new Promise(setImmediate);
    assert.equal(completed, false);
    contents.emit("did-stop-loading");
    await pending;
    assert.equal(completed, true);
    assert.equal(tab.navigationWait, undefined);
  });
}

test("a loadURL rejection returns the load error and clears the navigation timer", async (t) => {
  const { manager, views, state } = setup(t);
  state();
  const contents = views[0].webContents;
  const tab = manager.tabs.find((candidate) => candidate.view.webContents === contents);
  contents.loadURL = async () => { throw new Error("ERR_CONNECTION_REFUSED"); };
  await assert.rejects(manager.loadTabUrl(tab, "https://example.test/"), /ERR_CONNECTION_REFUSED/);
  assert.equal(tab.navigationWait, undefined);
});

test("integrated login is scoped to the challenged HTTPS host and starts disabled", async (t) => {
  const { action, views, menus, browserSession } = setup(t);
  assert.equal(browserSession.authDomains, "");
  await action({ action: "navigate", url: "https://portal.corp.test/" });
  views[0].webContents.emit("login", {}, { url: "https://sso.corp.test/auth" }, { scheme: "Negotiate", isProxy: false, host: "sso.corp.test" });
  await action({ action: "configure_login" });
  const items = menus.at(-1).template;
  assert.equal(items.find(item => item.label === "sso.corp.test")?.enabled, false);
  assert.equal(items.find(item => item.label === "允许此站点使用 Windows 免密登录")?.checked, false);
  assert.equal(browserSession.authDomains, "", "opening the menu must not send system credentials");
});

test("bookmark folders use anchored native submenus without changing the live viewport", async (t) => {
  const { action, viewport, views, win, bookmarks, menus } = setup(t);
  await action({ action: "navigate", url: "https://example.test/" });
  viewport(true);
  const originalBounds = views[0].bounds;
  const selection = bookmarks([{ type: "folder", title: "Work & tools", children: [
    { type: "bookmark", title: "Docs", url: "https://example.test/docs" },
  ] }]);
  const menu = menus[0];
  assert.equal(menu.template[0].label, "Work && tools");
  assert.equal(menu.options.x, 625);
  assert.equal(menu.options.y, 113);
  assert.equal(views[0].bounds, originalBounds);
  assert.deepEqual(win.contentView.children, [views[0]]);
  menu.template[0].submenu[0].click();
  menu.options.callback();
  assert.equal(await selection, "https://example.test/docs");
  const dismissed = bookmarks([]);
  assert.equal(menus[1].template[0].enabled, false);
  menus[1].options.callback();
  assert.equal(await dismissed, null);
});

test("bookmark IPC rejects untrusted callers, unsafe URLs and invalid anchors", (t) => {
  const { bookmarks, handlers, api, menus } = setup(t);
  assert.equal(handlers.get(api.BROWSER_BOOKMARK_MENU_CHANNEL)({}, [], { x: 0, y: 0 }), null);
  assert.throws(() => bookmarks([{ type: "bookmark", title: "bad", url: "javascript:alert(1)" }]), /Invalid bookmark URL/);
  assert.throws(() => bookmarks([], { x: NaN, y: 0 }), /Invalid bookmark menu position/);
  assert.equal(menus.length, 0);
});

test("collapse detaches the native surface but preserves the same live login page", async (t) => {
  const { action, viewport, views, win, logs } = setup(t);
  assert.equal(win.contentView.children.length, 0);
  await action({ action: "navigate", url: "https://login.example.test/" });
  const page = views[0];
  viewport(true);
  assert.deepEqual(win.contentView.children, [page]);
  assert.equal(page.visible, true);
  viewport(false, { x: 0, y: 0, width: 0, height: 0 });
  assert.equal(win.contentView.children.length, 0);
  assert.equal(page.visible, false);
  assert.equal(page.webContents.closeCount, 0);
  assert.equal(page.webContents.loads.length, 1);
  viewport(true);
  assert.deepEqual(win.contentView.children, [page]);
  assert.equal(page.webContents.loads.length, 1, "reopen must not reload login state");
  assert.equal(JSON.stringify(logs).includes("login.example.test"), false);
});

test("navigation and managed login popups cannot reopen a collapsed panel", async (t) => {
  const { action, viewport, views, win, state } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  viewport(true);
  viewport(false);
  await views[0].webContents.loadURL("https://account.example.test/redirect");
  const response = views[0].webContents.openWindow({ url: "https://account.example.test/popup" });
  assert.equal(response.action, "allow");
  response.createWindow({});
  await views[1].webContents.loadURL("https://account.example.test/popup");
  assert.equal(state().tabs.length, 2);
  assert.equal(win.contentView.children.length, 0);
  assert.equal(views.every((view) => !view.visible), true);
  viewport(true);
  assert.deepEqual(win.contentView.children, [views[1]]);
});

test("minimize hides every native view and delayed resize cannot restore it", async (t) => {
  const { action, viewport, views, win } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  viewport(true);
  win.minimized = true;
  win.emit("minimize");
  viewport(true);
  await views[0].webContents.loadURL("https://login.example.test/redirect");
  assert.equal(win.contentView.children.length, 0);
  win.minimized = false;
  win.emit("restore");
  assert.deepEqual(win.contentView.children, [views[0]]);
  viewport(false);
  win.minimized = true;
  win.emit("minimize");
  win.minimized = false;
  win.emit("restore");
  assert.equal(win.contentView.children.length, 0, "restore respects a collapsed panel");
});

test("window hide/show respects the latest panel visibility", async (t) => {
  const { action, viewport, win } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  viewport(true);
  win.visible = false;
  win.emit("hide");
  viewport(true);
  assert.equal(win.contentView.children.length, 0);
  win.visible = true;
  win.emit("show");
  assert.equal(win.contentView.children.length, 1);
  viewport(false);
  win.emit("show");
  assert.equal(win.contentView.children.length, 0);
});

test("tab and conversation switches attach only the selected manual browser page", async (t) => {
  const { action, viewport, views, win, state } = setup(t);
  await action({ action: "set_session", sessionId: "conversation-one" });
  await action({ action: "navigate", url: "https://login.example.test/" });
  const firstTab = state().activeTabId;
  // Initial navigation waits for the conversation's own cookie restore.
  await new Promise(setImmediate);
  const firstPage = views.find((view) => view.webContents.url === "https://login.example.test/");
  assert.ok(firstPage);
  await action({ action: "new_tab", url: "https://login.example.test/second" });
  await new Promise(setImmediate);
  const secondPage = views.find((view) => view.webContents.url === "https://login.example.test/second");
  assert.ok(secondPage);
  viewport(true);
  assert.deepEqual(win.contentView.children, [secondPage]);
  await action({ action: "switch_tab", tabId: firstTab });
  assert.deepEqual(win.contentView.children, [firstPage]);
  viewport(false);
  await action({ action: "set_session", sessionId: "conversation-two" });
  await action({ action: "navigate", url: "https://manual.example.test/" });
  await new Promise(setImmediate);
  assert.equal(win.contentView.children.length, 0);
  viewport(true);
  assert.deepEqual(win.contentView.children, [views.at(-1)]);
  await action({ action: "set_session", sessionId: "conversation-one" });
  assert.deepEqual(win.contentView.children, [firstPage]);
});

test("conversation selection never creates blank browser tabs or consumes tab capacity", async (t) => {
  const { action, viewport, views, win, state } = setup(t);
  await action({ action: "set_session", sessionId: "origin" });
  await action({ action: "navigate", url: "https://example.test/origin" });
  viewport(true);
  const count = views.length, originalTab = state().activeTabId;
  for (let index = 0; index < 25; index++) {
    await action({ action: "set_session", sessionId: `empty-${index}` });
    assert.equal(state().tabs.length, 0);
    assert.equal(state().activeTabId, "");
    assert.equal(views.length, count);
    assert.equal(win.contentView.children.length, 0);
  }
  await action({ action: "set_session", sessionId: "origin" });
  assert.equal(state().activeTabId, originalTab);
  assert.equal(state().url, "https://example.test/origin");
  assert.equal(win.contentView.children.length, 1);
  await action({ action: "set_session", sessionId: "empty-0" });
  await action({ action: "new_tab", url: "https://example.test/explicit" });
  assert.equal(state().tabs.length, 1);
  assert.equal(views.length, count + 1);
});

test("empty and invalid viewport bounds detach instead of leaving a native sliver", async (t) => {
  const { action, viewport, win } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  for (const rect of [
    { ...bounds, width: 0 }, { ...bounds, height: -1 },
    { ...bounds, x: 1300 }, { ...bounds, width: NaN },
  ]) {
    viewport(true);
    assert.equal(win.contentView.children.length, 1);
    assert.equal(viewport(true, rect), false);
    assert.equal(win.contentView.children.length, 0);
  }
});

test("untrusted viewport IPC cannot change visibility", async (t) => {
  const { action, viewport, win, handlers, api } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  const untrusted = (visible) => handlers.get(api.BROWSER_VIEWPORT_CHANNEL)({}, bounds, visible);
  assert.equal(untrusted(true), false);
  assert.equal(win.contentView.children.length, 0);
  viewport(true);
  assert.equal(untrusted(false), false);
  assert.equal(win.contentView.children.length, 1);
});

test("destroy closes attached and retained pages exactly once", async (t) => {
  const { action, viewport, win, views, manager } = setup(t);
  await action({ action: "navigate", url: "https://login.example.test/" });
  await action({ action: "new_tab", url: "https://login.example.test/second" });
  viewport(true);
  manager.destroy();
  manager.destroy();
  assert.equal(win.contentView.children.length, 0);
  assert.equal(views.every((view) => view.webContents.closeCount === 1), true);
  win.emit("hide");
  win.emit("restore");
  assert.equal(win.contentView.children.length, 0);
});

for (const releasedState of ["discarded", "destroyed", "missing"]) {
  test(`shutdown completes when a retained tab's native contents are ${releasedState}`, async (t) => {
    const { action, viewport, win, views, manager, handlers, browserSession } = setup(t);
    await action({ action: "navigate", url: "https://login.example.test/" });
    const firstTab = manager.tabs[0];
    const firstContents = views[0].webContents;
    await action({ action: "new_tab", url: "https://login.example.test/second" });
    viewport(true);
    if (releasedState === "discarded") manager.discardTab(firstTab.id);
    else firstContents.close();
    if (releasedState !== "destroyed") views[0].webContents = undefined;

    assert.doesNotThrow(() => manager.destroy());
    assert.doesNotThrow(() => manager.destroy());
    assert.equal(firstContents.closeCount, 1, "released contents are not closed twice");
    assert.equal(views[1].webContents.closeCount, 1, "remaining live tabs still close");
    assert.equal(win.contentView.children.length, 0);
    assert.equal(manager.tabs.length, 0);
    assert.equal(handlers.size, 0, "shutdown still removes browser IPC handlers");
    assert.equal(browserSession.listenerCount("will-download"), 0);
    assert.equal(browserSession.cookies.listenerCount("changed"), 0);
  });
}


test("destroyed views with cleared webContents release tabs and pending navigation", async t => {
  const { manager, action } = setup(t);
  await action({ action: "new_tab" });
  const tab = manager.tabs.at(-1);
  const contents = tab.view.webContents;
  const pending = manager.armNavigation(tab);
  const rejected = assert.rejects(pending, /Browser tab is closed/);
  tab.view.webContents = undefined;
  contents.emit("destroyed");
  await rejected;
  assert.equal(manager.tabs.includes(tab), false);
  await action({ action: "new_tab" });
  const next = manager.tabs.at(-1);
  next.view.webContents = undefined;
  assert.throws(() => manager.requireLiveTab(next.id), /Browser tab is closed/);
  manager.closeTab(next.id, next.sessionId);
  assert.equal(manager.tabs.includes(next), false);
  await action({ action: "new_tab" });
  assert.ok(manager.tabs.at(-1).view.webContents);
});
