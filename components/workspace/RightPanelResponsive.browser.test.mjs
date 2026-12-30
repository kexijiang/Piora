import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { bundleLayout } from "../../scripts/testing/layout-bundle.mjs";

const repo = path.resolve(import.meta.dirname, "../..");
const fixture = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { I18nProvider } from "@/hooks/useI18n";
  import { RightPanel } from "@/components/workspace/RightPanel";
  import styles from "@/components/workspace/WorkspacePanel.module.css";
  window.styles = styles;
  function App() {
    const [tools, setTools] = useState(["automation","review","commands","ssh","harmony","files","browser"]);
    const [tab, setTab] = useState("browser");
    const [maximized, setMaximized] = useState(false);
    return <I18nProvider><RightPanel active activeTab={tab} onActiveTabChange={setTab}
      openTools={tools} onOpenToolsChange={setTools} maximized={maximized} onMaximizedChange={setMaximized}
      shortcutLabels={{"panel.browser":"Ctrl+Shift+B"}} cwd={null} sessionId="fixture"
      fileTabs={[]} filePaneLayout="split" fileNavMode="tree" capabilities={null} />
    </I18nProvider>;
  }
  createRoot(document.getElementById("root")).render(<App />);
`;

test("workspace browser keeps its selected tabs, controls and menus reachable while resizing", { timeout: 180_000 }, async t => {
  const build = await mkdtemp(path.join(tmpdir(), "piora-panel-layout-"));
  t.after(() => rm(build, { recursive: true, force: true }));
  // Mount the real RightPanel, BrowserPanel and menu. Exclude unrelated tools.
  const stub = path.join(build, "unused.tsx");
  await writeFile(stub, `
    export const FileExplorer=()=>null, FileViewer=()=>null, TabBar=()=>null, ReviewPanel=()=>null,
      CommandPanel=()=>null, SafeHarmonyPanel=()=>null, AutomationPanel=()=>null, InlineHtmlViewer=()=>null,
      SSHPanel=()=>null, DesignToHarmonyPanel=()=>null, PlanSidePanelTab=()=>null, GoalSidePanelTab=()=>null,
      SideChatMenuEntries=()=>null, SideChatTabPanels=()=>null, SideChatTabStripItems=()=>null;
    export default ()=>()=>null;
  `);
  await bundleLayout(build, fixture, Object.fromEntries([
    "../FileExplorer", "../FileViewer", "../TabBar", "./ReviewPanel", "./CommandPanel", "../file-viewer/InlineHtmlViewer",
    "./HarmonyPanel", "../AutomationPanel", "./SSHPanel", "./design-to-harmony/DesignToHarmonyPanel",
    "../workflow/PlanSidePanelTab", "../workflow/GoalSidePanelTab", "../side-chat/SideChatRightPanelSlots", "next/dynamic",
  ].map(name => [name + "$", stub])));
  const captures = process.env.PIORA_PANEL_CAPTURES;
  if (captures) await mkdir(captures, { recursive: true });
  const css = await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8")
    + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); t.diagnostic(e.stack); });
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    localStorage.setItem("piora-desktop-browser-onboarding-v1", "done");
    const tabs = Array.from({ length: 7 }, (_, i) => ({
      id: "tab-" + i, title: "第" + (i + 1) + "个网页 · " + "带有很长的标题".repeat(5),
      url: "https://example.test/document/" + i,
    }));
    const state = { sessionId: "fixture", tabs, activeTabId: tabs[6].id, url: tabs[6].url, title: tabs[6].title,
      tabOverview: { residentLimit: 20, residentCount: 20, groups: [], recent: [] }, tabCount: 27,
      profile: { isolated: true, label: "研发环境".repeat(12) }, canGoBack: true, canGoForward: true, loading: false };
    window.viewport = null;
    window.piDesktop = { browser: {
      setViewport: async (bounds, visible) => { window.viewport = { ...bounds, visible }; },
      action: async input => {
        if (input.action === "switch_tab") state.activeTabId = input.tabId;
        if (input.action === "set_profile") state.profile = input.profile;
        return { ...state };
      },
      tools: async (name, options) => {
        if (name === "menu") { window.menuPosition = options; return "find"; }
        return null;
      },
      getState: async () => state, onState: () => () => {}, onDownload: () => () => {},
    } };
  });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "panel.test") return route.abort();
    if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", path: path.join(build, path.basename(url.pathname)) });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: { hidden: [] } });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: path.join(repo, "public", url.pathname) });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
      <style>${css}#root{height:100vh;} *{transition:none!important;animation:none!important}</style>
      <div id="root"></div><script src="/bundle.js"></script>` });
  });
  await page.goto("http://panel.test/");
  await page.locator("[data-browser-menu-trigger]").waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Resize a live panel repeatedly without remounting its browser.
  const sizes = [
    [1440, 900, 14], [320, 320, 20], [1024, 480, 16], [360, 400, 20], [640, 360, 14],
    [641, 360, 20], [420, 320, 18], [1439, 900, 20], [320, 560, 14], [1440, 800, 14],
  ];
  const capture = async name => {
    if (captures) await page.screenshot({ path: path.join(captures, name + ".png") });
  };
  const resize = async (width, height, font) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(async px => {
      document.documentElement.style.fontSize = px + "px";
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    }, font);
  };
  const checkPanel = async label => {
    const faults = await page.evaluate(() => {
      const styles = window.styles;
      const failures = [];
      const chrome = document.querySelector(".right-panel-chrome");
      const web = document.querySelector("[data-native-browser]");
      const viewport = web.querySelector("[data-browser-viewport]");
      function reachable(el, area) {
        const r = el.getBoundingClientRect(), box = area.getBoundingClientRect();
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        if (r.width < 1 || r.height < 1 || r.left < box.left - 1 || r.right > box.right + 1 ||
            r.top < box.top - 1 || r.bottom > box.bottom + 1 || !el.contains(hit)) {
          failures.push([el.outerHTML.slice(0, 90), r.toJSON()]);
        }
      }
      for (const el of [document.documentElement, chrome, web, web.querySelector("." + styles.browserChrome),
        web.querySelector("." + styles.browserToolbar)]) {
        if (el.scrollWidth > el.clientWidth + 1) failures.push(el.className + " overflows horizontally");
      }
      const activeTool = chrome.querySelector('[aria-selected="true"]');
      reachable(activeTool, chrome.querySelector('[role="tablist"]'));
      reachable(activeTool.nextElementSibling, chrome.querySelector('[role="tablist"]'));
      for (const button of chrome.querySelectorAll("." + styles.panelChromeActions + " button")) reachable(button, chrome);
      const tab = web.querySelector('[role="tab"][aria-selected="true"]');
      reachable(tab, tab.parentElement);
      reachable(tab.querySelector('[role="button"]'), tab.parentElement);
      reachable(web.querySelector("." + styles.browserNewTab), web);
      reachable(web.querySelector("." + styles.browserTabManagerButton), web);
      for (const button of web.querySelectorAll("." + styles.browserToolbar + " button")) reachable(button, web);
      const address = web.querySelector("." + styles.browserToolbar + " input");
      if (address.clientWidth < 70) failures.push("address too narrow " + address.clientWidth);
      const rect = viewport.getBoundingClientRect();
      if (rect.height < 40 || rect.bottom > innerHeight + 1) failures.push("missing page area");
      return failures;
    });
    assert.deepEqual(faults, [], label);
    await page.waitForFunction(() => {
      const r = document.querySelector("[data-browser-viewport]").getBoundingClientRect();
      return window.viewport?.visible && Math.abs(window.viewport.width - r.width) < 2 &&
        Math.abs(window.viewport.height - r.height) < 2 && Math.abs(window.viewport.y - r.top) < 2 &&
        Math.abs(window.viewport.x - r.left) < 2;
    });
    await capture(label);
  };
  for (const size of sizes) {
    await resize(...size);
    await checkPanel(size.join("-"));
  }

  // A splitter drag changes panel geometry without a window resize event.
  for (const width of [320, 1024, 360, 640, 641, 320]) {
    await page.locator("#root").evaluate(async (root, width) => {
      root.style.cssText = "width:" + width + "px;height:320px;margin-left:auto";
      document.documentElement.style.fontSize = "20px";
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    }, width);
    await checkPanel("docked-" + width);
  }
  await page.locator("#root").evaluate(root => root.removeAttribute("style"));
  await resize(320, 320, 20);
  const web = page.locator("[data-native-browser]");
  const selected = web.getByRole("tab", { selected: true });
  await selected.hover();
  await page.mouse.wheel(0, -1600);
  await page.waitForFunction(() => document.querySelector("[data-native-browser] [role=tab]").parentElement.scrollLeft === 0);
  await web.getByRole("tab").first().click();
  await selected.filter({ hasText: "第1个网页" }).waitFor();
  assert.match(await selected.innerText(), /第1个网页/);
  await checkPanel("first-tab");
  // The profile is taller than the available space. Scroll only the controls.
  await web.locator('[aria-label^="浏览器配置"]').click();
  const label = web.getByRole("textbox", { name: "环境名称" });
  await label.fill("测试区");
  const save = web.getByRole("button", { name: "保存配置" });
  await save.scrollIntoViewIfNeeded();
  await capture("profile");
  await save.click();
  await web.getByRole("button", { name: /浏览器配置.*测试区/ }).waitFor();
  await web.locator("[data-browser-menu-trigger]").click();
  const find = web.getByRole("search");
  await find.waitFor();
  const anchor = await page.evaluate(() => window.menuPosition);
  assert.ok(anchor.x > 0 && anchor.x <= 320 && anchor.y > 0 && anchor.y <= 320);
  await checkPanel("search");
  await find.getByRole("button", { name: "关闭查找" }).click();
  const trigger = page.locator(".right-panel-chrome button[aria-haspopup=menu]");
  await trigger.click();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  await page.waitForFunction(() => !window.viewport.visible);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await menu.getByRole("menuitemcheckbox").first().waitFor();
  for (const size of [[1024, 600, 14], [320, 260, 20], [641, 360, 18], [360, 320, 20]]) {
    await resize(...size);
    const box = await menu.boundingBox();
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] && box.y + box.height <= size[1]);
    assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture("menu-" + size.join("-"));
  }
  await menu.getByRole("menuitem", { name: "完成" }).click();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await checkPanel("restored");
  assert.deepEqual(errors, []);
});
