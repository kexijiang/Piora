import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  clampPanelWidth,
  getDefaultRightPanelWidth,
  getRightPanelMaxWidth,
  getSidebarMaxWidth,
  isRightPanelOverlayViewport,
  observePanelMode,
  SPLIT_PANEL_MIN_WIDTH,
  WORKSPACE_MIN_WIDTH,
  CHAT_MIN_WIDTH_WITH_RIGHT_PANEL,
} = await jiti.import("./panel-layout.ts");
const globalCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("window drags settle once across the split threshold and release pending resize work", () => {
  let resize, pending, resizing = false;
  const changes = [];
  const view = {
    innerWidth: 1460,
    document: { documentElement: { setAttribute() { resizing = true; }, removeAttribute() { resizing = false; } } },
    addEventListener(_, fn) { resize = fn; }, removeEventListener(_, fn) { assert.equal(fn, resize); resize = null; },
    setTimeout(fn) { pending = fn; return 1; }, clearTimeout() { pending = null; },
  };
  const stop = observePanelMode(view, mode => changes.push(mode));
  for (const width of [1439, 1441, 1432, 1440]) { view.innerWidth = width; resize(); }
  assert.equal(resizing, true);
  pending();
  assert.deepEqual(changes, [false]);
  view.innerWidth = 1432; resize(); pending();
  assert.deepEqual(changes, [false, true]);
  assert.equal(resizing, false);
  view.innerWidth = 1500; resize(); stop();
  assert.equal(pending, null);
  assert.equal(resize, null);
  assert.equal(resizing, false);
});

test("uses the CSS breakpoint when fractional display scaling rounds innerWidth", () => {
  let resize, pending;
  const changes = [];
  const media = {matches: true};
  const view = {
    innerWidth: 1440,
    matchMedia(query) {
      assert.equal(query, "(640px < width < 1440px)");
      return media;
    },
    document: { documentElement: { setAttribute() {}, removeAttribute() {} } },
    addEventListener(_, fn) { resize = fn; }, removeEventListener() {},
    setTimeout(fn) { pending = fn; return 1; }, clearTimeout() {},
  };
  const stop = observePanelMode(view, value => changes.push(value));
  assert.deepEqual(changes, [true]);
  media.matches = false;
  resize();
  pending();
  assert.deepEqual(changes, [true, false]);
  stop();
});

test("clamps panel widths to finite bounds", () => {
  assert.equal(clampPanelWidth(420.4, 180, 480), 420);
  assert.equal(clampPanelWidth(120, 180, 480), 180);
  assert.equal(clampPanelWidth(600, 180, 480), 480);
  assert.equal(clampPanelWidth(Number.NaN, 180, 480), 180);
  assert.equal(clampPanelWidth(200, 300, 250), 300);
});

test("keeps the responsive right panel default within useful limits", () => {
  assert.equal(getDefaultRightPanelWidth(700), 560);
  assert.equal(getDefaultRightPanelWidth(1366), 683);
  assert.equal(getDefaultRightPanelWidth(1920), 960);
});

test("reserves chat space while split panels are visible and lets the right panel expand widely", () => {
  assert.equal(WORKSPACE_MIN_WIDTH, 640);
  assert.equal(CHAT_MIN_WIDTH_WITH_RIGHT_PANEL, 260);
  assert.equal(SPLIT_PANEL_MIN_WIDTH, 1440);
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 700,
    rightPanelOpen: true,
    rightPanelWidth: 560,
  }), 60);
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 1440,
    rightPanelOpen: true,
    rightPanelWidth: 508,
  }), 640);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1440,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 888);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1536,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 984);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1920,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 1368);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1920,
    sidebarOpen: false,
    sidebarWidth: 260,
  }), 1628);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 3840,
    sidebarOpen: true,
    sidebarWidth: 260,
  }), 3288);
});

test("lets the project sidebar grow across most of a desktop window", () => {
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 1440,
    rightPanelOpen: false,
    rightPanelWidth: 0,
  }), 768);
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 1920,
    rightPanelOpen: false,
    rightPanelWidth: 0,
  }), 1248);
  assert.equal(getSidebarMaxWidth({
    viewportWidth: 2560,
    rightPanelOpen: false,
    rightPanelWidth: 0,
  }), 1689);
});

test("accounts for shell insets when restoring a wide sidebar with a floating file panel", () => {
  for (const [viewportWidth, expected] of [[900,260], [959,319], [960,296], [1024,360], [1280,616], [1439,775]]) {
    for (const rightPanelOpen of [false,true]) {
      assert.equal(getSidebarMaxWidth({viewportWidth, rightPanelOpen, rightPanelWidth: 560}), expected);
    }
  }
});

test("does not rewrite desktop widths while the file panel is in overlay mode", () => {
  assert.equal(isRightPanelOverlayViewport(1280), true);
  assert.equal(isRightPanelOverlayViewport(1439), true);
  assert.equal(isRightPanelOverlayViewport(640.5), true);
  assert.equal(isRightPanelOverlayViewport(1439.5), true);
  assert.equal(isRightPanelOverlayViewport(1440), false);
  assert.equal(getRightPanelMaxWidth({
    viewportWidth: 1280,
    sidebarOpen: true,
    sidebarWidth: 480,
  }), 1232);
});

test("CSS uses the shared workspace minimum and matching overlay breakpoint", () => {
  assert.match(globalCss, /\.workspace-main\s*\{[^}]*min-width:\s*var\(--workspace-min-width,\s*640px\)/s);
  assert.match(globalCss, /@media \(640px < width < 1440px\)\s*\{[^@]*\.right-panel-container\s*\{\s*position:\s*absolute/s);
  assert.match(globalCss, /@media \(width > 640px\)\s*\{[^@]*\.sidebar-container\.sidebar-open/s);
  assert.match(globalCss, /@media \(width < 1440px\)\s*\{\s*\.app-shell\.desktop-chrome \.right-panel-container/s);
});

test("closed side panels leave no edge chrome", () => {
  assert.match(
    globalCss,
    /\.sidebar-container\.sidebar-closed,\s*\.right-panel-container\.right-panel-closed\s*\{[^}]*border:\s*0\s*!important;[^}]*box-shadow:\s*none\s*!important;/s,
  );
  assert.match(
    globalCss,
    /\.sidebar-container\.sidebar-open,\s*\.workspace-main,\s*\.right-panel-container\.right-panel-open\s*\{[^}]*border:\s*0\s*!important;/s,
  );
  assert.doesNotMatch(globalCss, /\.workspace-main\s*\{[^}]*border-(?:left|right):\s*1px/s);
});
