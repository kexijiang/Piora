import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { createJiti } from "jiti";
import { sidebarRuntime } from "../../lib/sidebar-plugins/catalog.ts";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");

let directory;
let browser;
let css;

test.before(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "piora-sidebar-regression-"));
  await writeFile(
    path.join(directory, "ts.cjs"),
    `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
  );
  await writeFile(
    path.join(directory, "css.cjs"),
    `module.exports=function(s){const prefix=require('node:path').basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`,
  );

  await writeFile(
    path.join(directory, "entry.tsx"),
    `
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { SessionSidebar, type SessionSidebarHandle } from "@/components/SessionSidebar";
import { notifySessionActivity } from "@/components/sidebar/sidebar-utils";

function App() {
  const params = new URLSearchParams(window.location.search);
  const initialSessionId = params.get("initialSessionId");
  const sidebarRef = useRef<SessionSidebarHandle | null>(null);
  const [selectedSession, setSelectedSession] = useState(null);
  const [selectedCwd, setSelectedCwd] = useState<string | null>(null);
  const [restoreDoneCount, setRestoreDoneCount] = useState(0);
  const [selections, setSelections] = useState<string[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);

  window.sidebarFixture = {
    getSelectedIds: () => selections,
    getRestoreDoneCount: () => restoreDoneCount,
    findSession: (id: string) => sidebarRef.current?.findSession(id) ?? null,
    refresh: () => setRefreshKey((key) => key + 1),
    notifySessionActivity,
  };

  return (
    <I18nProvider>
      <div style={{ width: 320, height: "100vh", display: "flex", flexDirection: "column" }}>
        <SessionSidebar
          ref={sidebarRef}
          refreshKey={refreshKey}
          selectedSession={selectedSession}
          selectedSessionId={selectedSession?.id ?? null}
          selectedCwd={selectedCwd}
          initialSessionId={initialSessionId}
          onOpenSubagent={() => {}}
          onCwdChange={(cwd) => setSelectedCwd(cwd)}
          onSelectSession={(session, isRestore) => {
            setSelectedSession(session);
            setSelections((prev) => [...prev, \`\${session.id}:\${isRestore ? "restore" : "click"}\`]);
          }}
          onInitialRestoreDone={() => setRestoreDoneCount((c) => c + 1)}
        />
      </div>
    </I18nProvider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
`,
  );

  const compiler = webpack({
    mode: "development",
    target: "web",
    devtool: false,
    entry: path.join(directory, "entry.tsx"),
    output: { path: directory, filename: "bundle.js" },
    resolve: {
      extensions: [".tsx", ".ts", ".js"],
      modules: ["node_modules", path.join(repo, "node_modules")],
      alias: { "@": repo },
    },
    module: {
      rules: [
        { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "ts.cjs") },
        { test: /\.css$/, use: path.join(directory, "css.cjs") },
      ],
    },
  });

  await new Promise((resolve, reject) =>
    compiler.run((error, stats) =>
      compiler.close(() =>
        error || stats.hasErrors()
          ? reject(error || new Error(stats.toString({ all: false, errors: true })))
          : resolve(),
      ),
    ),
  );

  css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
  browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chromium",
    headless: true,
  });
});

test.after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("identity rows do not redisplay the first prompt on restoring an agent name", { timeout: 90000 }, async () => {
  const page1Sessions = ["Luna", "Luna1", ""].map((name, index) => ({
    id: "agent-" + index, name, identity: { name: "Luna", tone: "blue" },
    firstMessage: "DISPATCH_FAILED: Steer request", messageCount: 4,
    path: "F:/fixture/agent-" + index + ".jsonl", cwd: "F:/fixture", projectRoot: "F:/fixture",
    created: "2026-11-20T01:00:00Z", modified: "2026-11-21T01:00:00Z",
  }));
  const { page, errors } = await setupSidebarPage({ page1Sessions });
  try {
    for (const session of page1Sessions) {
      const row = page.locator('[data-session-drag-id="' + session.id + '"]');
      await row.waitFor();
      assert.equal(await row.getByText(session.name || "Luna", {exact:true}).count(), 1);
      assert.doesNotMatch(await row.innerText(), /DISPATCH_FAILED/);
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("long session titles stay ellipsized when selected, resized and hovered", { timeout: 90_000 }, async () => {
  const page1Sessions = ["# skill-factory 分析线上报告并检查所有相关项目的最终结果", "# skill-factory " + "statistic".repeat(12)].map((name, index) => ({
    id: "history-" + index, name, firstMessage: name, messageCount: 45,
    path: "F:/fixture/history-" + index + ".jsonl", cwd: "F:/fixture", projectRoot: "F:/fixture",
    created: "2026-11-20T01:00:00Z", modified: "2026-11-21T01:00:00Z",
  }));
  const { page, errors } = await setupSidebarPage({ page1Sessions, locale: "zh-CN" });
  try {
    await page.locator("#root > div").first().evaluate(el => { el.style.width = "246px"; });
    for (const { id, name } of page1Sessions) {
      const row = page.locator('[data-session-drag-id="' + id + '"]');
      const text = row.getByText(name, { exact: true });
      await text.waitFor();
      const check = async (hovered) => {
        const box = await text.evaluate(el => {
          const style = getComputedStyle(el);
          const actions = el.closest(".sidebar-session-row").querySelector('div[aria-hidden="false"]');
          return { title: el.closest("[title]")?.title, truncated: el.scrollWidth > el.clientWidth,
            singleLine: style.whiteSpace === "nowrap", overflow: style.overflow, ellipsis: style.textOverflow,
            fits: actions ? el.getBoundingClientRect().right <= actions.getBoundingClientRect().left + 1 : null };
        });
        assert.deepEqual(box, { title: name, truncated: true, singleLine: true, overflow: "hidden", ellipsis: "ellipsis", fits: hovered ? true : null });
      };
      await page.mouse.move(800, 500);
      await check(false);
      await text.click();
      await row.locator(".sidebar-session-row.is-selected").waitFor();
      await text.hover();
      await check(true);
      await page.mouse.move(800, 500);
      await check(false);
    }
    if (process.env.PIORA_ISSUE_SCREENSHOTS) {
      await page.locator('[data-session-drag-id="history-0"] .sidebar-session-row').hover();
      const rows = await page.locator('[data-session-drag-id^="history-"]').evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
      const y = Math.max(0, Math.min(...rows) - 40);
      await page.screenshot({ path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "888-history.png"),
        clip: { x: 0, y, width: 246, height: Math.max(...rows) - y + 50 }, animations: "disabled" });
    }
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

async function setupSidebarPage(options = {}) {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  const heldFlagPatches = [];
  const patchWaiters = [];
  const state = {
    failPage2: Boolean(options.failPage2),
    sidebarRequests: [],
    holdFlagPatches: Boolean(options.holdFlagPatches),
    heldFlagPatches,
    patchLog: [],
    nextPatch: () =>
      heldFlagPatches.length
        ? Promise.resolve(heldFlagPatches.shift())
        : new Promise((resolve) => patchWaiters.push(resolve)),
  };

  await page.addInitScript((locale) => {
    if (window !== window.top) return; // Only the host owns the fixture preferences.
    localStorage.setItem("pi-locale", locale);
    localStorage.removeItem("piora:sidebar-collapsed-projects:v1");
  }, options.locale ?? "en");

  const page1Sessions = options.page1Sessions ?? [
    {
      id: "task-alpha",
      name: "Alpha Task",
      firstMessage: "Alpha Task",
      path: "F:/fixture/task-alpha.jsonl",
      cwd: "F:/fixture",
      projectRoot: "F:/fixture",
      created: "2026-11-22T01:00:00Z",
      modified: "2026-11-22T02:00:00Z",
      messageCount: 2,
    },
  ];
  const page2Sessions = options.page2Sessions ?? [
    {
      id: "task-page2-target",
      name: "Deep Link Page 2",
      firstMessage: "Deep Link Page 2",
      path: "F:/fixture/task-page2-target.jsonl",
      cwd: "F:/fixture",
      projectRoot: "F:/fixture",
      created: "2026-11-21T01:00:00Z",
      modified: "2026-11-21T02:00:00Z",
      messageCount: 3,
    },
  ];

  await page.route("https://sidebar-reg.test/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;
    const method = req.method();

    if (options.sidebarApi && (pathname === "/api/plugins/sidebar" || pathname === "/api/plugins/sidebar/action")) {
      return options.sidebarApi(route);
    }
    if (pathname === "/api/plugins/sidebar") {
      state.sidebarRequests.push(url.search);
      const clients = options.clients ?? [];
      if (url.searchParams.has("states")) {
        return route.fulfill({ json: { states: Object.fromEntries(clients.map(c => [c.id, c.state ?? null])) } });
      }
      return route.fulfill({ json: { clients, runtime: clients.length ? await sidebarRuntime() : "" } });
    }

    if (pathname.endsWith(".js")) {
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(path.join(directory, path.basename(pathname))),
      });
    }
    if (pathname.startsWith("/fonts/")) {
      return route.fulfill({ status: 404, body: "" });
    }

    if (pathname === "/api/sessions") {
      if (url.searchParams.get("view") === "subagents") {
        return route.fulfill({ json: { subagentParentIds: options.subagentParentIds ?? [] } });
      }
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (offset === 0) {
        return route.fulfill({
          json: {
            sessions: page1Sessions,
            runningSessionIds: [],
            subagentParentIds: options.subagentParentIds ?? [],
            version: "v1",
            nextOffset: options.paginated ? 1 : null,
          },
        });
      }
      if (state.failPage2) {
        return route.fulfill({ status: 503, json: { error: "Page 2 temporary 503" } });
      }
      return route.fulfill({
        json: {
          sessions: page2Sessions,
          runningSessionIds: [],
          subagentParentIds: [],
          version: "v1",
          nextOffset: null,
        },
      });
    }

    if (pathname === "/api/sessions/flags") {
      if (method === "GET") {
        if (options.flagsResponse) return route.fulfill(await options.flagsResponse);
        return route.fulfill({ json: { flags: {} } });
      }
      if (method === "PATCH") {
        const body = req.postDataJSON() ?? {};
        state.patchLog.push(body);
        if (state.holdFlagPatches) {
          const item = { route, body };
          if (patchWaiters.length) patchWaiters.shift()(item);
          else heldFlagPatches.push(item);
          return;
        }
        return route.fulfill({ json: { flag: { archived: Boolean(body.archived) } } });
      }
    }

    const subagentsListMatch = pathname.match(/^\/api\/agent\/([^/]+)\/subagents$/);
    if (subagentsListMatch) {
      return route.fulfill({
        json: {
          total: 2,
          records: [
            {
              agentId: "agent-running-1",
              parentSessionId: decodeURIComponent(subagentsListMatch[1]),
              description: "Explore Auth",
              status: "running",
              startedAt: Date.now() - 5000,
              updatedAt: Date.now(),
              attempt: 1,
            },
            {
              agentId: "agent-done-2",
              parentSessionId: decodeURIComponent(subagentsListMatch[1]),
              description: "Verify Schema",
              status: "completed",
              startedAt: Date.now() - 15000,
              endedAt: Date.now() - 5000,
              updatedAt: Date.now() - 5000,
              attempt: 1,
            },
          ],
          nextOffset: null,
        },
      });
    }

    if (pathname === "/api/rooms") return route.fulfill({ json: { rooms: [] } });
    if (pathname === "/api/worktrees") return route.fulfill({ json: { isGitRepository: false, projectRoot: "F:/fixture", worktrees: [] } });
    if (pathname === "/api/home") return route.fulfill({ json: { home: "C:/Users/test" } });
    if (pathname === "/api/agent/running") return route.fulfill({ json: {
      runningSessionIds: options.subagentParentIds ?? [],
      runningSessions: (options.subagentParentIds ?? []).map(id => ({ id, runtime: "running", pendingApproval: false, lastPromptFailed: false, runningSubagentCount: 1 })),
    } });

    if (pathname === "/" || pathname.startsWith("/?")) {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><style>${css}body{margin:0}</style><div id="root"></div><script src="/bundle.js"></script>`,
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(`https://sidebar-reg.test/${options.query ?? ""}`);
  return { page, state, errors };
}

test("sidebar clients never receive the unfiltered catalog while archive flags are pending", { timeout: 30000 }, async () => {
  const { promise: flagsResponse, resolve } = Promise.withResolvers();
  const clients = [{ id: "history", source: `export default ({ sessions, register }) => {
    const seen = new Set();
    register("sidebar.section", { id: "history", title: "History probe", render() {
      for (const session of sessions.list()) seen.add(session.name);
      return [...seen].join(", ") || "No sessions";
    } });
  }` }];
  const { page, errors } = await setupSidebarPage({ clients, flagsResponse });
  try {
    await page.waitForFunction(() => window.sidebarFixture.findSession("task-alpha"));
    assert.equal(await page.locator('iframe[sandbox="allow-scripts"]').count(), 0);
    resolve({ json: { flags: { "task-alpha": { archived: true } } } });
    await page.getByRole("region", { name: "History probe" }).getByText("No sessions").waitFor({ timeout: 8000 });
    assert.deepEqual(errors, []);
  } finally {
    resolve({ json: { flags: {} } });
    await page.close();
  }
});

test("sidebar mounts opt-in ESM sections, isolates failures and follows the current session", { timeout: 60000 }, async () => {
  const clients = [
    { id: "overview", source: await readFile(path.join(repo, "examples/sidebar-plugins/overview/client.js"), "utf8") },
    { id: "probe", source: `export default async ({ register, React, sessions, events, session, theme }) => {
      if (typeof document !== "undefined" || typeof window !== "undefined") throw Error();
      let blocked = false;
      try { await fetch("https://sidebar-reg.test/api/sessions"); } catch { blocked = true; }
      if (!blocked) throw Error();
      let changes = 0;
      events.on("session.changed", () => changes++);
      const off = events.on("session.changed", () => changes += 10);
      off();
      register("sidebar.section", { id: "off", title: "Hidden", visible: false, render() { throw Error(); } });
      register("sidebar.section", { id: "summary", title: "Probe", order: -1, render() {
        const copy = sessions.list();
        if (!copy.length) return "Loading";
        if (Object.keys(copy[0]).sort().join() !== "id,messageCount,name") throw Error();
        copy[0].name = "tampered";
        return React.createElement("strong", { style: { color: theme.accent, position: "fixed" } },
          changes + "/" + (session.current()?.name ?? "none"));
      }});
    }` },
    { id: "broken", source: 'export default ({register}) => register("sidebar.section", {id:"a",title:"Bad",render(){throw Error()}})' },
    { id: "stuck", source: 'export default () => { while (true) {} }' },
  ];
  const { page, errors } = await setupSidebarPage({ clients });
  try {
    const panels = page.locator("[data-sidebar-plugins]");
    await panels.getByText("0/none").waitFor({ timeout: 12000 });
    const demo = panels.getByRole("region", { name: "Session overview" });
    await demo.getByRole("button").click();
    await demo.getByText("Sessions · 1").waitFor();
    await page.getByRole("treeitem", { name: "Alpha Task", exact: true }).click();
    await panels.getByText("1/Alpha Task").waitFor();
    await demo.getByRole("button", { name: "Alpha Task" }).waitFor();
    assert.equal(await demo.getByText("Sessions · 1").count(), 0);
    assert.equal(await panels.locator("strong").evaluate(node => node.style.position), "");
    await panels.getByText("Sidebar plugin unavailable").nth(1).waitFor({ timeout: 12000 });
    assert.deepEqual(await panels.locator("h3").allTextContents(), ["Probe", "broken", "stuck", "Session overview"]);
    assert.equal(await page.locator('iframe[sandbox="allow-scripts"]').count(), 2);
    await demo.getByRole("button").click();
    await demo.getByText("Sessions · 1").waitFor();
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("sidebar routes a click to its own inbox and polls the consumer's result without a reload", { timeout: 90000 }, async t => {
  const agent = await mkdtemp(path.join(tmpdir(), "piora-sidebar-action-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const root = path.join(agent, "piora/sidebar-plugins");
  const demo = path.join(root, "refresh");
  await cp(path.join(repo, "examples/sidebar-plugins/refresh"), demo, { recursive: true });
  await writeFile(path.join(demo, "state.json"), '{"refreshedAt":"Initial status"}');
  await mkdir(path.join(root, "probe"));
  await writeFile(path.join(root, "probe/state.json"), '{"count":5}');
  await writeFile(path.join(root, "probe/client.js"), `export default host => {
    let changes = 0;
    host.events.on("state.changed", () => ++changes);
    host.register("sidebar.section", { id: "probe", title: "Probe", render() {
      const copy = host.state;
      if (copy) copy.count++;
      return host.React.createElement("p", null, host.state?.count ?? "empty", "/", changes);
    } });
  }`);
  await writeFile(path.join(root, "enabled.json"), '["refresh","probe"]');
  // Only the SDK's agent directory is stubbed. Exercise the real routes and filesystem.
  const sdk = path.join(agent, "sdk.cjs");
  await writeFile(sdk, `exports.getAgentDir = () => ${JSON.stringify(agent)};`);
  const jiti = createJiti(import.meta.url, { alias: { "@": repo, "@earendil-works/pi-coding-agent": sdk } });
  const { GET } = await jiti.import("../../app/api/plugins/sidebar/route.ts");
  const { POST } = await jiti.import("../../app/api/plugins/sidebar/action/route.ts");
  const posts = [];
  const { page, errors } = await setupSidebarPage({ locale: "zh-CN", async sidebarApi(route) {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { host: "localhost", origin: "https://localhost", "content-type": req.headers()["content-type"] ?? "" };
    const request = new Request("https://localhost" + url.pathname + url.search, { method: req.method(), headers, body: req.postData() });
    if (req.method() === "POST") posts.push(req.postDataJSON());
    const response = await (url.pathname.endsWith("/action") ? POST(request) : GET(request));
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  } });
  try {
    const panels = page.locator("[data-sidebar-plugins]");
    await panels.getByText("Initial status").waitFor({ timeout: 12000 });
    await panels.getByText("5/0", { exact: true }).waitFor();
    assert.deepEqual(posts, []);
    const button = panels.getByRole("button", { name: "刷新状态" });
    const accepted = page.waitForResponse(r => r.url().endsWith("/sidebar/action") && r.status() === 202);
    await button.click();
    await accepted;
    assert.deepEqual(posts, [{ plugin: "refresh", action: "refresh", payload: null }]);
    const inbox = path.join(demo, "inbox.json");
    const first = JSON.parse(await readFile(inbox, "utf8"));
    assert.equal(first.action, "refresh");
    assert.equal(first.payload, null);
    await button.click();
    await panels.getByRole("alert").waitFor();
    assert.deepEqual(JSON.parse(await readFile(inbox, "utf8")), first);
    await promisify(execFile)(process.execPath, [path.join(demo, "consumer.mjs"), "--once"]);
    await assert.rejects(readFile(inbox), { code: "ENOENT" });
    const status = JSON.parse(await readFile(path.join(demo, "state.json"), "utf8"));
    await panels.getByText(status.refreshedAt).waitFor({ timeout: 12000 });
    if (process.env.PIORA_ISSUE_SCREENSHOTS) {
      await panels.getByRole("region", { name: "本地状态" }).screenshot({
        path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "935-sidebar-refresh.png"),
      });
    }
    assert.equal(await panels.getByRole("alert").count(), 0);
    assert.equal(await panels.getByText("5/0", { exact: true }).count(), 1);
    await writeFile(path.join(root, "probe/state.json"), "{");
    await panels.getByText("empty/1", { exact: true }).waitFor({ timeout: 12000 });
    assert.equal(posts.length, 2);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("a timed-out sidebar action cannot block another client or replay on a state change", { timeout: 30000 }, async () => {
  const clients = [
    { id: "refresh", source: await readFile(path.join(repo, "examples/sidebar-plugins/refresh/client.js"), "utf8") },
    { id: "overview", source: await readFile(path.join(repo, "examples/sidebar-plugins/overview/client.js"), "utf8") },
    { id: "slow", source: `export default ({ register, React }) => register("sidebar.section", {
      id: "slow", title: "Slow", render: () => React.createElement("button", {
        onClick: () => new Promise(() => {})
      }, "Wait forever")
    })` },
  ];
  const { page, errors } = await setupSidebarPage({ clients });
  let count = 0;
  await page.route("**/api/plugins/sidebar/action", () => { count++; });
  await page.route("**/api/plugins/sidebar?states=1", () => {}, { times: 1 });
  try {
    const panels = page.locator("[data-sidebar-plugins]");
    await panels.getByRole("button", { name: "Wait forever" }).click();
    await panels.getByRole("button", { name: "Refresh status" }).click();
    await panels.getByRole("region", { name: "Session overview" }).getByRole("button").click();
    await panels.getByText("Sessions · 1").waitFor();
    await panels.getByRole("alert").waitFor({ timeout: 10000 });
    await panels.getByRole("region", { name: "Slow" }).getByText("Sidebar plugin unavailable").waitFor();
    clients[0].state = { refreshedAt: "Recovered" };
    await panels.getByText("Recovered").waitFor({ timeout: 15000 });
    assert.equal(count, 1);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test("R6: archive + immediate undo ignores late out-of-order archive response", { timeout: 90000 }, async () => {
  const { page, state, errors } = await setupSidebarPage({ holdFlagPatches: true });
  try {
    const taskRow = page.getByRole("treeitem", { name: "Alpha Task", exact: true });
    await taskRow.waitFor();

    // Right click to open context menu and archive
    await taskRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive task", exact: true }).click();

    const patchArchive = await state.nextPatch();
    assert.equal(patchArchive.body.archived, true);

    // Undo toast appears while PATCH #1 is still in flight
    const undoBtn = page.getByRole("button", { name: "Undo", exact: true });
    await undoBtn.waitFor();
    await undoBtn.click();

    const patchUndo = await state.nextPatch();
    assert.equal(patchUndo.body.archived, false);

    // Resolve Undo (#2) FIRST, then resolve Archive (#1) LATE
    await patchUndo.route.fulfill({ json: { flag: { archived: false } } });
    await taskRow.waitFor();

    await patchArchive.route.fulfill({ json: { flag: { archived: true } } });
    await page.waitForTimeout(100);

    assert.equal(await taskRow.count(), 1, "late archive response must not hide unarchived task");
    assert.equal(await taskRow.isVisible(), true);

    // Also verify out-of-order 503 failure on PATCH #1 after PATCH #2 succeeds keeps task visible
    await taskRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive task", exact: true }).click();
    const patchArchiveFail = await state.nextPatch();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    const patchUndoOk = await state.nextPatch();
    await patchUndoOk.route.fulfill({ json: { flag: { archived: false } } });
    await patchArchiveFail.route.fulfill({ status: 503, json: { error: "Transient 503" } });
    await page.waitForTimeout(100);
    assert.equal(await taskRow.isVisible(), true);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("R9: failed page 2 pagination preserves initialSessionId and selects deep-linked session after Retry", { timeout: 90000 }, async () => {
  const { page, state, errors } = await setupSidebarPage({
    paginated: true,
    failPage2: true,
    query: "?initialSessionId=task-page2-target",
  });
  try {
    const alert = page.getByRole("alert");
    await alert.waitFor();
    const retryBtn = alert.getByRole("button", { name: "Retry" });
    await retryBtn.waitFor();

    assert.equal(await page.evaluate(() => window.sidebarFixture.getRestoreDoneCount()), 0, "restore must stay pending after failed page 2");
    assert.deepEqual(await page.evaluate(() => window.sidebarFixture.getSelectedIds()), []);

    state.failPage2 = false;
    await retryBtn.click();

    await page.waitForFunction(() => window.sidebarFixture.getSelectedIds().includes("task-page2-target:restore"));
    assert.equal(await page.evaluate(() => window.sidebarFixture.findSession("task-page2-target")?.id), "task-page2-target");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("A02: running subagent row exposes localized running status in both English and Chinese", { timeout: 90000 }, async () => {
  for (const [locale, expected] of [
    ["en", /Running/],
    ["zh-CN", /运行中/],
  ]) {
    const { page, errors } = await setupSidebarPage({
      locale,
      subagentParentIds: ["task-alpha"],
    });
    try {
      const groupRow = page.locator('[data-subagent-group="task-alpha"]');
      await groupRow.waitFor();
      await groupRow.click();

      const runningSubagentRow = page.locator('[data-subagent-row="agent-running-1"]');
      await runningSubagentRow.waitFor();
      const accessibleText = await runningSubagentRow.evaluate((el) => el.textContent ?? "");
      assert.match(accessibleText, expected);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test("a session moves above newer history immediately and stays there when a stale catalog arrives", { timeout: 90000 }, async () => {
  const sessions = ["newer", "older"].map((id, index) => ({
    id,
    name: index === 0 ? "More recent conversation" : "Resumed conversation",
    firstMessage: id,
    path: `F:/fixture/${id}.jsonl`,
    cwd: "F:/fixture",
    projectRoot: "F:/fixture",
    created: "2026-11-20T01:00:00Z",
    modified: index === 0 ? "2026-11-22T01:00:00Z" : "2026-11-21T01:00:00Z",
    messageCount: 2,
  }));
  const { page, errors } = await setupSidebarPage({ page1Sessions: sessions });
  const reply = Promise.withResolvers();
  try {
    const rows = page.locator("[data-session-drag-id]");
    await rows.nth(1).waitFor();
    const rowIds = () => rows.evaluateAll(elements => elements.map(element => element.getAttribute("data-session-drag-id")));
    assert.deepEqual(await rowIds(), ["newer", "older"]);

    const catalog = /\/api\/sessions\?view=sidebar(?:&|$)/;
    await page.route(catalog, async (route) => {
      await reply.promise;
      await route.fulfill({ json: { sessions: sessions.map(session => ({ ...session, messageCount: 3 })), version: "stale", nextOffset: null } });
    }, { times: 1 });
    await Promise.all([page.waitForRequest(catalog), page.evaluate(() => window.sidebarFixture.refresh())]);
    await page.evaluate(() => window.sidebarFixture.notifySessionActivity("older"));
    await page.waitForFunction(() => document.querySelector("[data-session-drag-id]")?.getAttribute("data-session-drag-id") === "older");

    reply.resolve();
    await page.waitForFunction(() => window.sidebarFixture.findSession("older")?.messageCount === 3);
    assert.deepEqual(await rowIds(), ["older", "newer"]);
    assert.deepEqual(errors, []);
    if (process.env.PIORA_BROWSER_EVIDENCE_DIR) {
      await mkdir(process.env.PIORA_BROWSER_EVIDENCE_DIR, { recursive: true });
      await page.locator("#root > div").screenshot({ path: path.join(process.env.PIORA_BROWSER_EVIDENCE_DIR, "592-recent-activity.png"), animations: "disabled" });
    }
  } finally {
    reply.resolve();
    await page.close();
  }
});

test("shared runtime status updates session activity when a run starts and finishes without rereading the catalog", { timeout: 90000 }, async () => {
  const { page, state, errors } = await setupSidebarPage({ paginated: true });
  try {
    const sessionId = "task-page2-target";
    const rows = page.locator("[data-session-drag-id]");
    await rows.nth(1).waitFor();
    assert.equal(await rows.first().getAttribute("data-session-drag-id"), "task-alpha");

    let catalogRequests = 0;
    page.on("request", request => {
      if (/\/api\/sessions\?view=sidebar(?:&|$)/.test(request.url())) catalogRequests++;
    });
    const startedAt = Date.now() - 30_000;
    const startTime = new Date(startedAt).toISOString();
    const runtimePoll = /\/api\/agent\/running(?:\?|$)/;
    let running = true;
    await page.route(runtimePoll, route => route.fulfill({ json: {
      runningSessionIds: running ? [sessionId] : [],
      runningSessions: running ? [{ id: sessionId, runtime: "running", startedAt, pendingApproval: false, lastPromptFailed: false }] : [],
    } }));
    await page.waitForFunction(({ sessionId, startTime }) => window.sidebarFixture.findSession(sessionId)?.modified === startTime, { sessionId, startTime });
    assert.equal(await rows.first().getAttribute("data-session-drag-id"), sessionId);

    running = false;
    await page.getByRole("status").filter({ hasText: "Task completed: Deep Link Page 2" }).waitFor();
    await page.waitForFunction(({ sessionId, startTime }) => window.sidebarFixture.findSession(sessionId)?.modified > startTime, { sessionId, startTime });
    await page.waitForResponse(runtimePoll);
    assert.equal(catalogRequests, 0, "runtime transitions must not trigger a catalog reload");
    assert.deepEqual(state.sidebarRequests, [""], "an empty sidebar catalog never starts state polling");
    assert.equal(await page.locator("[data-sidebar-plugins]").count(), 0);
    assert.equal(await rows.first().getAttribute("data-session-drag-id"), sessionId);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
