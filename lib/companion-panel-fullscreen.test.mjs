import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url);
const { companionPanelSizeOptions, trackCompanionPanelSize } = await jiti.import("../desktop/src/companion-panel-size.ts");
const { readCompanionPanelSize, writeCompanionPanelSize } = await jiti.import("../desktop/src/desktop-state.ts");
const source = readFileSync(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
const panel = source.slice(source.indexOf("function createCompanionPanelWindow("), source.indexOf("function syncCompanionPanelShortcut("));
const compiled = ts.transpileModule(panel, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const logger = { warn() {} };

function profileDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "piora-companion-panel-size-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fixture(directory, workArea = { width: 1440, height: 1080 }) {
  const windows = [];
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.calls = []; this.fullscreen = false; this.visible = false;
      this.normalSize = { width: options.width, height: options.height };
      this.webContents = new EventEmitter(); this.webContents.setWindowOpenHandler = () => {};
      windows.push(this);
    }
    isDestroyed() { return this.destroyed ?? false; }
    isMinimized() { return this.minimized ?? false; }
    isMaximized() { return this.maximized ?? false; }
    isFocused() { return this.focused ?? false; }
    isFullScreen() { return this.fullscreen; }
    isVisible() { return this.visible; }
    getNormalBounds() { return { x: 20, y: 30, ...this.normalSize }; }
    resize(width, height) { this.normalSize = { width, height }; this.emit("resize"); }
    restore() { this.minimized = false; this.calls.push("restore"); }
    setFullScreen(value) { this.fullscreen = value; this.calls.push("fullscreen"); this.emit(value ? "enter-full-screen" : "leave-full-screen"); }
    maximize() { this.maximized = true; this.calls.push("maximize"); this.emit("maximize"); this.emit("resize"); }
    unmaximize() { this.maximized = false; this.calls.push("unmaximize"); this.emit("unmaximize"); this.emit("resize"); }
    show() { this.visible = true; this.calls.push("show"); }
    hide() { this.visible = false; this.focused = false; this.emit("hide"); }
    focus() { this.focused = true; this.calls.push("focus"); }
    async loadURL(url) { this.url = url; }
  }
  const env = {
    BrowserWindow: Window, URL, serverUrl: new URL("http://localhost:30141"), logger,
    companionPanelWindow: null, companionPanelKeepVisibleUntilClose: false, companionPanelNativeDialogDepth: 0,
    quitRequested: false, shutdownComplete: false,
    screen: { getPrimaryDisplay: () => ({ workArea }) }, brandText: value => value,
    __dirname: "/fixture", join, DESKTOP_PARTITION: "fixture", app: { isPackaged: true, getPath: () => directory },
    companionPanelSizeOptions, trackCompanionPanelSize,
    installRendererDiagnostics() {}, isAllowedAppUrl: () => true,
  };
  runInNewContext(compiled, env);
  return { env, windows };
}

test("first wake uses the default normal size and stays visible through a focus change", t => {
  const { env, windows } = fixture(profileDirectory(t));
  assert.equal(env.showCompanionPanel("clipboard"), true);
  const window = windows[0];
  assert.equal(window.visible, false);
  assert.ok(window.url.endsWith("?tool=clipboard"));
  window.emit("ready-to-show");
  assert.deepEqual(window.calls, ["show", "focus"]);
  assert.deepEqual(window.normalSize, { width: 430, height: 680 });
  window.emit("blur"); assert.equal(window.visible, true);
  window.maximize();
  window.unmaximize();
  window.emit("blur");
  assert.equal(window.visible, false, "normal window retains the existing blur behavior");
});

test("reopening through the shortcut or after closing to the tray uses the adjusted normal size", t => {
  const directory = profileDirectory(t);
  const { env, windows } = fixture(directory);
  env.showCompanionPanel(); const window = windows[0]; window.emit("ready-to-show");
  window.resize(760, 640);
  window.resize(820, 690);
  window.maximize();
  env.toggleCompanionPanel(); assert.equal(window.visible, false);
  assert.deepEqual(readCompanionPanelSize(directory, logger), { width: 820, height: 690 });
  window.calls = [];
  env.toggleCompanionPanel();
  assert.deepEqual(window.calls, ["unmaximize", "show", "focus"]);
  assert.deepEqual(window.normalSize, { width: 820, height: 690 });
  window.emit("close", { preventDefault() {} }); assert.equal(window.visible, false);
  window.minimized = true; window.fullscreen = true; window.calls = [];
  env.showCompanionPanel();
  assert.deepEqual(window.calls, ["restore", "fullscreen", "show", "focus"]);
  assert.deepEqual(window.normalSize, { width: 820, height: 690 });
  window.emit("hide");
  assert.equal(windows.length, 1);
});

test("a resize is flushed at shutdown and a new window restores it", t => {
  const directory = profileDirectory(t);
  const first = fixture(directory);
  first.env.showCompanionPanel();
  const window = first.windows[0];
  window.emit("ready-to-show");
  window.resize(740, 620);
  first.env.quitRequested = true;
  window.emit("close", { preventDefault() { assert.fail("application quit must close the window"); } });
  window.emit("closed");

  const second = fixture(directory);
  second.env.showCompanionPanel();
  second.windows[0].emit("ready-to-show");
  assert.deepEqual(second.windows[0].normalSize, { width: 740, height: 620 });
  assert.deepEqual(second.windows[0].calls, ["show", "focus"]);
});

test("a smaller display fits the window without replacing its stored size", t => {
  const directory = profileDirectory(t);
  assert.equal(writeCompanionPanelSize(directory, { width: 1200, height: 900 }, logger), true);
  const { env, windows } = fixture(directory, { width: 360, height: 480 });
  env.showCompanionPanel();
  const window = windows[0];
  window.emit("ready-to-show");
  assert.deepEqual(window.normalSize, { width: 360, height: 480 });
  env.toggleCompanionPanel();
  assert.deepEqual(readCompanionPanelSize(directory, logger), { width: 1200, height: 900 });
});

test("a late ready event cannot reopen the panel during application shutdown", t => {
  const { env, windows } = fixture(profileDirectory(t));
  env.showCompanionPanel(); env.quitRequested = true;
  windows[0].emit("ready-to-show");
  assert.deepEqual(windows[0].calls, []);
});
