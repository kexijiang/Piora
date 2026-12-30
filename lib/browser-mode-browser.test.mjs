import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { chooseSharedBrowserLogin } from "../scripts/desktop-e2e/open-chat-browser.mjs";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

async function verifyHiddenPolling(page, requests) {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Allow already-dispatched responses/images to settle before counting.
  await page.waitForTimeout(200);
  const hiddenCount = requests.length;
  await page.waitForTimeout(1900);
  assert.equal(requests.length, hiddenCount, "hidden previews must stop state and screenshot requests");
  const resumed = page.waitForRequest(request => new URL(request.url()).pathname === "/api/browser");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await resumed;
}

test("browser ignores retired follow preferences and preserves native and fallback browsing", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-browser-isolation-ui-"));
  let browser;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), `module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))`);
    await writeFile(path.join(root, "entry.tsx"), `import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { I18nProvider } from ${JSON.stringify(path.join(repo, "hooks/useI18n.tsx"))};
      import { BrowserPanel } from ${JSON.stringify(path.join(repo, "components/workspace/BrowserPanel.tsx"))};
      const workspace = {
        cwd: "F:/browser-home-fixture",
        openFile: (path, name) => { window.openedHomeFile = { path, name }; },
        openFiles: () => {},
        openTerminal: () => {},
      };
      function Harness() {
        const [sessionId, setSessionId] = useState("test-session");
        window.selectBrowserSession = setSessionId;
        return <I18nProvider><div id="browser-panel" style={{ height: 500 }}>
          <BrowserPanel active maximized={false} sessionId={sessionId} workspace={workspace} />
        </div></I18nProvider>;
      }
      createRoot(document.getElementById("root")).render(<Harness />);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "http://browser-isolation.test/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await Promise.all(["WorkspacePanel.module.css", "browser/BrowserHome.module.css", "browser/BrowserTools.module.css", "browser/BrowserProfileControl.module.css", "browser/BrowserTabManager.module.css"]
      .map(name => readFile(path.join(repo, "components/workspace", name), "utf8")))).join("\n");
    const documentBody = `<!doctype html><style>:root{--text-xs:11px;--text-sm:13px;--text-base:14px;--radius-control:6px;--text:#22334d;--text-muted:#526077;--bg:#fff;--bg-panel:#f8fafc;--border-soft:#d1d9e4;--bg-hover:#edf3fe}*{box-sizing:border-box}body{margin:0;font:14px system-ui}#root{height:100vh}${css}</style><div id="root"></div><script src="/bundle.js"></script>`;
    const state = { ready: true, revision: 1, title: "Independent browser page", url: "https://manual.test/account", viewport: { width: 1280, height: 800 }, cursor: "default", activeTabIndex: 0, tabs: [{ index: 0, title: "Independent browser page", url: "https://manual.test/account" }] };
    const agentState = { ...state, title: "Agent working page", url: "https://agent.test/research", tabs: [{ index: 0, title: "Agent working page", url: "https://agent.test/research" }] };
    const otherAgentState = { ...state, title: "Another Agent page", url: "https://other-agent.test/", tabs: [{ index: 0, title: "Another Agent page", url: "https://other-agent.test/" }] };
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    const serveBundle = async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: await readFile(path.join(root, path.basename(url.pathname))) });
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: documentBody });
    };

    browser = await chromium.launch({ channel: "msedge", headless: true });
    const desktopPage = await browser.newPage({ viewport: { width: 600, height: 750 } });
    const desktopErrors = [];
    const desktopApiRequests = [];
    desktopPage.on("pageerror", (error) => desktopErrors.push(error.message));
    desktopPage.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/browser")) desktopApiRequests.push(request.url());
    });
    await desktopPage.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN"); localStorage.setItem("piora-browser-follow-agent-v1", "true");
      localStorage.setItem("piora-desktop-browser-onboarding-v1", "done");
      window.nativeActions = [];
      window.nativeViewports = [];
      const nativeState = { sessionId: "test-session", activeTabId: "native-tab", url: "https://native.test/", title: "Native", tabs: [{ id: "native-tab", title: "Native", url: "https://native.test/" }], canGoBack: false, canGoForward: false, loading: false };
      window.setNativeCapacity = (patch) => { Object.assign(nativeState, patch); window.nativeStateListener?.({ ...nativeState }); };
      window.piDesktop = { browser: {
        setViewport: async (bounds, visible) => { window.nativeViewports.push({ ...bounds, visible }); },
        action: async (input) => {
          window.nativeActions.push(input);
          if (input.action === "new_tab") Object.assign(nativeState, { tabCount: 21, idleTabCount: 0 });
          if (input.action === "pin_tab") nativeState.tabs[0].pinned = input.pinned;
          if (input.action === "close_tab") Object.assign(nativeState, { tabCount: 20 });
          if (input.action === "set_profile") nativeState.profile = input.profile;
          return { ...nativeState };
        },
        getState: async () => nativeState,
        onState: (listener) => { window.nativeStateListener = listener; return () => { window.nativeStateListener = null; }; }, onDownload: () => () => {},
        importChromeBookmarks: async () => ({ bookmarkCount: 0, profiles: [] }),
        showBookmarkMenu: async () => null,
      } };
    });
    await desktopPage.route("http://browser-isolation.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/file-index" && url.searchParams.get("cwd") === "F:/browser-home-fixture") {
        return route.fulfill({ json: { files: ["notes/现场记录.md"] } });
      }
      if (url.pathname === "/api/browser" && url.searchParams.get("sessionId") === "test-session") return route.fulfill({ json: agentState });
      if (url.pathname === "/api/browser" && url.searchParams.get("sessionId") === "other-session") return route.fulfill({ json: otherAgentState });
      if (url.pathname === "/api/browser/screenshot" && url.searchParams.get("sessionId") === "test-session") return route.fulfill({ contentType: "image/png", body: png });
      if (url.pathname === "/api/browser/screenshot" && url.searchParams.get("sessionId") === "other-session") return route.fulfill({ contentType: "image/png", body: png });
      return serveBundle(route);
    });
    await desktopPage.goto("http://browser-isolation.test/");
    await desktopPage.locator('[data-native-browser="true"]').waitFor();
    assert.equal(await desktopPage.getByRole("switch", { name: "跟随 Agent 浏览器" }).count(), 0);
    assert.equal(await desktopPage.evaluate(() => localStorage.getItem("piora-browser-follow-agent-v1")), null);
    assert.equal(desktopApiRequests.length, 0, "the desktop panel must not call the background-browser API");
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions), [{ action: "set_session", sessionId: "test-session" }]);
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === true);
    await desktopPage.evaluate(() => window.dispatchEvent(new CustomEvent("piora:panel-resize", { detail: { resizing: true } })));
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === false);
    const duringResize = await desktopPage.evaluate(() => window.nativeViewports.length);
    await desktopPage.setViewportSize({ width: 420, height: 750 });
    await desktopPage.waitForFunction(count => window.nativeViewports.length > count, duringResize);
    assert.equal(await desktopPage.evaluate(() => window.nativeViewports.slice(-1).every(value => !value.visible)), true, "resize observations cannot reveal the native surface during a drag");
    await desktopPage.evaluate(() => window.dispatchEvent(new CustomEvent("piora:panel-resize", { detail: { resizing: false } })));
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === true);
    assert.ok(await desktopPage.evaluate(() => { const view = window.nativeViewports.at(-1); return view.x >= 0 && view.x + view.width <= innerWidth; }), "restored viewport is clipped to the panel/window");
    await desktopPage.getByRole("button", { name: "放大页面", exact: true }).click();
    assert.equal(await desktopPage.evaluate(() => window.nativeActions.at(-1).action), "zoom_in");
    await desktopPage.getByRole("button", { name: "重置页面缩放", exact: true }).click();
    assert.equal(await desktopPage.evaluate(() => window.nativeActions.at(-1).action), "zoom_reset");
    await desktopPage.evaluate(() => window.setNativeCapacity({ tabCount: 20, idleTabCount: 0, tabOverview: {
      residentCount: 20, residentLimit: 20,
      groups: [{ sessionId: "test-session", label: "", total: 1, sleeping: 0, sleepable: 0, idle: 0 },
        { sessionId: "other-session", label: "其他对话", total: 20, sleeping: 1, sleepable: 15, idle: 3 }],
      recent: [{ id: "closed", url: "https://native.test/old", title: "Old" }],
    } }));
    assert.equal(await desktopPage.getByText(/所有会话共用的 20 个标签页已满/).count(), 0);
    assert.equal(await desktopPage.getByRole("button", { name: "新建标签页", exact: true }).isEnabled(), true);
    await desktopPage.evaluate(() => window.setNativeCapacity({ idleTabCount: 1 }));
    assert.equal(await desktopPage.getByRole("button", { name: "新建标签页", exact: true }).isEnabled(), true);
    assert.equal(await desktopPage.getByRole("button", { name: /^(关闭其他标签页|清理闲置智能体标签)$/ }).count(), 0, 'bulk cleanup actions are absent from the desktop tab strip');
    await desktopPage.getByRole("button", { name: "新建标签页", exact: true }).click();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "new_tab" });
    assert.equal(await desktopPage.getByRole("button", { name: "新建标签页", exact: true }).isEnabled(), true, "21 tabs must not disable creation");
    await desktopPage.getByRole("button", { name: "管理标签页" }).click();
    const manager = desktopPage.getByRole("dialog", { name: "管理标签页" });
    await manager.getByText("共 21 页，20 页常驻，目标 20 页").waitFor();
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === false);
    await manager.getByRole("button", { name: "固定标签页", exact: true }).click();
    await manager.getByRole("button", { name: "取消固定" }).waitFor();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)),
      { action: "pin_tab", sessionId: "test-session", tabId: "native-tab", pinned: true });
    await manager.getByRole("button", { name: "全部会话" }).click();
    assert.equal(await manager.getByRole("button", { name: "休眠后台页" }).first().isDisabled(), true);
    assert.equal(await manager.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    if (process.env.PIORA_BROWSER_TEST_REPORT) await desktopPage.screenshot({
      path: path.join(repo, ".verification", process.env.PIORA_BROWSER_TEST_REPORT, "tab-manager.png") });
    await manager.getByRole("button", { name: "休眠后台页" }).last().click();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "sleep_tabs", sessionId: "other-session" });
    await manager.getByRole("button", { name: "清理闲置智能体标签" }).click();
    await manager.getByRole("button", { name: "确认关闭 3 页" }).click();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "close_idle_tabs", sessionId: "other-session" });
    await manager.getByRole("button", { name: "最近关闭" }).click();
    await manager.getByRole("button", { name: "重新打开" }).click();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "reopen_tab", tabId: "closed", sessionId: "test-session" });
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === true);
    await desktopPage.getByRole("button", { name: "关闭标签页", exact: true }).click();
    await desktopPage.waitForFunction(() => !document.querySelector('button[aria-label="新建标签页"]').disabled);
    assert.equal(await desktopPage.getByText(/所有会话共用的 20 个标签页已满/).count(), 0);
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "close_tab", tabId: "native-tab" });
    await desktopPage.evaluate(() => window.setNativeCapacity({ profile: { isolated: false, label: "" } }));
    await desktopPage.getByRole("button", { name: "浏览器配置，共享登录" }).click();
    const profileMode = desktopPage.getByRole("combobox", { name: "登录配置" });
    assert.equal(await profileMode.isDisabled(), true);
    await desktopPage.evaluate(() => window.setNativeCapacity({ activeTabId: "", url: "about:blank", tabs: [] }));
    // Closing the last tab mounts the home page, which focuses its address on the next frame.
    await desktopPage.waitForFunction(() => document.activeElement?.closest("[data-browser-home]"));
    await profileMode.selectOption("isolated");
    await desktopPage.getByRole("textbox", { name: "环境名称" }).fill("staging");
    assert.equal(await desktopPage.getByRole("textbox", { name: "环境名称" }).inputValue(), "staging");
    await desktopPage.getByRole("button", { name: "保存配置" }).click();
    await desktopPage.getByRole("button", { name: "浏览器配置，独立登录 · staging" }).waitFor();
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), {
      action: "set_profile", sessionId: "test-session", profile: { isolated: true, label: "staging" },
    });
    await desktopPage.getByRole("button", { name: "浏览器配置，独立登录 · staging" }).click();
    assert.equal(await profileMode.inputValue(), "isolated");
    await desktopPage.getByText("独立登录会把此会话的 Cookie 和站点数据保存在专用配置中。").waitFor();
    if (process.env.PIORA_PROFILE_SCREENSHOT) {
      await desktopPage.locator("#browser-panel").screenshot({ path: process.env.PIORA_PROFILE_SCREENSHOT });
    }
    await desktopPage.getByRole("button", { name: "浏览器配置，独立登录 · staging" }).click();
    await desktopPage.evaluate(() => window.setNativeCapacity({ profile: { isolated: true, label: "" } }));
    await chooseSharedBrowserLogin(desktopPage);
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), {
      action: "set_profile", sessionId: "test-session", profile: { isolated: false, label: "" },
    });
    await desktopPage.evaluate(() => window.selectBrowserSession("other-session"));
    await desktopPage.waitForFunction(() => window.nativeActions.some(action => action.sessionId === "other-session"));
    await desktopPage.reload();
    await desktopPage.locator('[data-native-browser="true"]').waitFor();
    assert.equal(await desktopPage.getByRole("switch").count(), 0);
    assert.equal(desktopApiRequests.length, 0);

    await desktopPage.evaluate(() => window.setNativeCapacity({
      activeTabId: "home-tab", url: "about:blank", tabs: [{ id: "home-tab", url: "about:blank" }],
    }));
    const home = desktopPage.locator("[data-browser-home]");
    const search = home.getByRole("combobox", { name: "地址", exact: true });
    await search.waitFor();
    await desktopPage.waitForFunction(() => document.activeElement?.closest("[data-browser-home]"));
    await desktopPage.waitForFunction(() => window.nativeViewports.at(-1)?.visible === false);
    assert.equal(await desktopPage.getByRole("combobox", { name: "地址", exact: true }).count(), 1);
    await search.fill("notes\\现场");
    await home.getByRole("option", { name: /现场记录\.md/ }).waitFor();
    await search.press("ArrowDown");
    await search.press("Enter");
    assert.deepEqual(await desktopPage.evaluate(() => window.openedHomeFile), {
      path: "F:/browser-home-fixture/notes/现场记录.md", name: "现场记录.md",
    });
    assert.equal(await desktopPage.evaluate(() => window.nativeActions.some(action => action.action === "navigate")), false);
    await search.fill("Piora search phrase");
    await search.press("Enter");
    assert.deepEqual(await desktopPage.evaluate(() => window.nativeActions.at(-1)), { action: "navigate", url: "Piora search phrase" });

    const linkedPage = await browser.newPage({ viewport: { width: 760, height: 750 } });
    const linkedErrors = [], decisions = [];
    linkedPage.on("pageerror", error => linkedErrors.push(error.message));
    await linkedPage.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN"); localStorage.setItem("piora-browser-follow-agent-v1", "true");
      localStorage.setItem("piora-desktop-browser-onboarding-v1", "done");
      window.linkedActions = [];
      const state = { sessionId: "test-session", activeTabId: "agent-tab", url: "https://agent.test/", title: "Agent", tabs: [{ id: "agent-tab", title: "Agent", url: "https://agent.test/" }], canGoBack: false, canGoForward: false, loading: false, agentTabId: "agent-tab", agentOperating: true };
      window.emitLinkedActivity = patch => window.linkedActivity?.({ sessionId: "test-session", tabId: "agent-tab", operating: true, waiting: false, ...patch });
      window.piDesktop = { browser: {
        getAgentBackend: async () => "desktop", setViewport: async () => {},
        action: async input => { window.linkedActions.push(input); return { ...state }; },
        getState: async () => ({ ...state }), onState: () => () => {}, onDownload: () => () => {},
        onAgentActivity: listener => { window.linkedActivity = listener; return () => { window.linkedActivity = null; }; },
        importChromeBookmarks: async () => ({ bookmarkCount: 0, profiles: [] }), showBookmarkMenu: async () => null,
      } };
    });
    await linkedPage.route("http://browser-isolation.test/**", async route => {
      if (new URL(route.request().url()).pathname.endsWith("/browser-wait")) {
        if (route.request().method() === "POST") { decisions.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true } }); }
        return route.fulfill({ json: { wait: { toolCallId: "confirmation-call" } } });
      }
      return serveBundle(route);
    });
    await linkedPage.goto("http://browser-isolation.test/");
    await linkedPage.getByText("Agent 正在操作", { exact: true }).waitFor();
    await linkedPage.evaluate(() => window.emitLinkedActivity({ recovering: true }));
    await linkedPage.getByText("浏览器无响应，正在尝试重新连接…", { exact: true }).waitFor();
    await linkedPage.evaluate(() => window.emitLinkedActivity({}));
    await linkedPage.getByText("Agent 正在操作", { exact: true }).waitFor();
    assert.equal(await linkedPage.getByRole("button", { name: /^(暂停|继续)$/ }).count(), 0);
    await linkedPage.evaluate(() => window.emitLinkedActivity({ paused: true }));
    await linkedPage.getByRole("button", { name: "重新加载", exact: true }).click();
    await linkedPage.waitForFunction(() => window.linkedActions.some(action => action.action === "reload"));
    assert.equal(await linkedPage.getByText(/已暂停/).count(), 0, "stale activity cannot reintroduce the removed pause UI");
    await linkedPage.evaluate(() => window.emitLinkedActivity({ waiting: true, purpose: "confirmation", reason: "请确认此次操作" }));
    await linkedPage.getByText("请确认此次操作", { exact: true }).waitFor();
    assert.equal(await linkedPage.getByRole("button", { name: "我已完成，继续", exact: true }).count(), 0);
    await linkedPage.evaluate(() => window.emitLinkedActivity({}));
    await linkedPage.getByText("Agent 正在操作", { exact: true }).waitFor();
    assert.deepEqual(decisions, [], "observed completion sends no manual continuation request");
    await linkedPage.evaluate(() => window.emitLinkedActivity({ waiting: true, purpose: "login", reason: "请登录" }));
    await linkedPage.getByText("请在浏览器中登录，完成后将自动继续。", { exact: true }).waitFor();
    assert.equal(await linkedPage.getByRole("button", { name: "我已完成，继续", exact: true }).count(), 0, "login still resumes automatically");
    assert.equal(await linkedPage.getByRole("button", { name: "取消", exact: true }).count(), 1);
    const cancelled = linkedPage.waitForResponse(response => response.url().endsWith("/browser-wait") && response.request().method() === "POST");
    await linkedPage.getByRole("button", { name: "取消", exact: true }).click();
    await cancelled;
    assert.deepEqual(decisions, [{ decision: "cancel", toolCallId: "confirmation-call" }]);
    await linkedPage.evaluate(() => window.emitLinkedActivity({}));
    await linkedPage.getByText("Agent 正在操作", { exact: true }).waitFor();
    assert.equal(await linkedPage.getByRole("button", { name: /^(暂停|继续)$/ }).count(), 0);
    assert.equal(await linkedPage.evaluate(() => window.linkedActions.some(action => /^(pause_agent|resume_agent)$/.test(action.action))), false);
    assert.deepEqual(linkedErrors, []);

    const fallbackPage = await browser.newPage({ viewport: { width: 600, height: 750 } });
    const fallbackErrors = [];
    const fallbackRequests = [];
    let agentReady = false;
    fallbackPage.on("pageerror", (error) => fallbackErrors.push(error.message));
    await fallbackPage.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await fallbackPage.route("http://browser-isolation.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/browser") {
        fallbackRequests.push({ url: route.request().url(), method: route.request().method(), body: route.request().postDataJSON?.() });
        return route.fulfill({ json: url.searchParams.get("sessionId") === "test-session" ? (agentReady ? agentState : null) : state });
      }
      if (url.pathname === "/api/browser/screenshot") {
        fallbackRequests.push({ url: route.request().url(), method: route.request().method() });
        return route.fulfill({ contentType: "image/png", body: png });
      }
      return serveBundle(route);
    });
    await fallbackPage.goto("http://browser-isolation.test/");
    await fallbackPage.getByText("Independent browser page", { exact: true }).waitFor();
    assert.equal(await fallbackPage.getByRole("button", { name: /^(关闭其他标签页|清理闲置智能体标签)$/ }).count(), 0, 'the background browser tab strip also omits bulk actions');
    await fallbackPage.waitForTimeout(200);
    assert.equal(await fallbackPage.locator('[data-native-browser="true"]').count(), 0);
    assert.equal(await fallbackPage.getByRole("switch").count(), 0);
    assert.ok(fallbackRequests.length > 0);
    assert.equal(fallbackRequests.some((request) => request.url.includes("sessionId=") || request.body?.sessionId), false, "independent mode never reuses an Agent session");
    await verifyHiddenPolling(fallbackPage, fallbackRequests);
    await fallbackPage.reload();
    await fallbackPage.getByText("Independent browser page", { exact: true }).waitFor();
    assert.equal(await fallbackPage.getByRole("switch").count(), 0);
    assert.equal(fallbackRequests.some(request => request.url.includes("sessionId=")), false);
    assert.deepEqual(desktopErrors, []);
    assert.deepEqual(fallbackErrors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  }
});
