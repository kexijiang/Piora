import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");

test("background tasks floating pill and drawer show live status, streaming logs, full log, detached hint, stop and dismiss", { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-bg-ui-"));
  let browser;
  try {
    await writeFile(
      path.join(directory, "ts.cjs"),
      `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
    );
    await writeFile(
      path.join(directory, "css.cjs"),
      `module.exports=function(s){
        const prefix=require('node:path').basename(this.resourcePath,'.module.css')+'_';
        const cleaned=s.replace(/:global\\(([^)]+)\\)/g,'$1');
        const names=Object.fromEntries([...cleaned.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].filter(m=>!m[1].startsWith('command-log')&&!m[1].startsWith('cm-')).map(m=>[m[1],prefix+m[1]]));
        const css=cleaned.replace(/\\.([a-zA-Z][\\w-]*)/g,(full,n)=>names[n]?'.'+names[n]:full);
        return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.appendChild(style);export default '+JSON.stringify(names);
      }`,
    );

    await writeFile(
      path.join(directory, "entry.tsx"),
      `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { I18nProvider } from "@/hooks/useI18n";
      import { BackgroundTasksPill, openBackgroundTasksDrawer } from "@/components/background-tasks/BackgroundTasksPill";
      import { RunChangesSummary } from "@/components/workspace/RunChangesSummary";
      import { AttachmentAddMenu } from "@/components/chat-input/ComposerFooterControls";

      (window as unknown as { openBgDrawer?: () => void }).openBgDrawer = () => openBackgroundTasksDrawer("session-bg-1");
      function ComposerControls() {
        const [open, setOpen] = React.useState(false);
        const menuRef = React.useRef(null);
        const files = location.search === "?stress"
          ? Array.from({ length: 4799 }, (_, i) => ({ path: i + ".ts", additions: i ? 0 : 12345678, deletions: i ? 0 : 7654321 }))
          : location.search === "?unchecked-only"
            ? []
            : [{ path: "a.ts", additions: 42, deletions: 8 }, { path: "b.ts" }, { path: "c.ts" }];
        return <div style={{ padding: 16 }}>
          <BackgroundTasksPill sessionId="session-bg-1" foregroundBusy={false}>
            <RunChangesSummary snapshot={{ sessionId: "session-bg-1", runId: "run-1", files, uncheckedCount: 24 }}
              expanded={false} onToggle={() => {}} />
          </BackgroundTasksPill>
          <AttachmentAddMenu menuRef={menuRef} open={open} onToggle={() => setOpen(!open)}
            canAttachFiles={false} hasAttachments={false} onOpenBackgroundTasks={() => openBackgroundTasksDrawer("session-bg-1")} />
        </div>;
      }
      createRoot(document.getElementById("root")!).render(
        <I18nProvider><ComposerControls /></I18nProvider>
      );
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
        modules: [path.join(repo, "node_modules")],
        alias: { "@": repo },
      },
      module: {
        rules: [
          { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "ts.cjs") },
          { test: /\.module\.css$/, use: path.join(directory, "css.cjs") },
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

    const css = await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8")
      + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({
      channel: process.platform === "win32" ? "msedge" : "chromium",
      headless: true,
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));

    const startedAt = Date.now() - 12_000;
    let tasks = [
      {
        id: "bg_managed_1",
        sessionId: "session-bg-1",
        source: "managed",
        shell: "bash",
        command: "npm run dev -- --port 3000",
        description: "启动开发服务器",
        cwd: "/workspace/demo",
        pid: 41234,
        status: "running",
        startedAt,
        logPath: "/tmp/bg_managed_1.log",
        logMode: "managed",
        revision: 1,
        tailPreview: "server booting...\n",
        canStop: true,
        canViewFullLog: true,
      },
      {
        id: "bg_detached_2",
        sessionId: "session-bg-1",
        source: "detected",
        shell: "bash",
        command: "nohup node background-worker.js &",
        cwd: "/workspace/demo",
        pid: 49999,
        status: "running",
        startedAt: startedAt + 1_000,
        logMode: "unavailable",
        revision: 1,
        canStop: true,
        canViewFullLog: false,
      },
      {
        id: "bg_redirect_3", sessionId: "session-bg-1", source: "managed", shell: "bash",
        command: "node build > build.log 2>&1", description: "重定向编译",
        cwd: "/workspace/demo", pid: 50001, startedAt, endedAt: startedAt + 3000,
        status: "failed", exitCodeKnown: true, exitCode: -3, revision: 2, logMode: "managed",
        redirects: [{ stream: "both", path: "/workspace/demo/build.log" }],
        canStop: false, canViewFullLog: true,
      },
    ];

    let fullLogRequested = false;
    let outputPollCount = 0;
    const stopCalls = [];
    const attempts = [];
    const dismissCalls = [];

    await page.route("http://bg-ui.test/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());

      if (/^\/[\w.-]+\.js$/.test(url.pathname)) {
        return route.fulfill({
          body: await readFile(path.join(directory, path.basename(url.pathname))),
          contentType: "text/javascript",
        });
      }
      if (url.pathname === "/api/agent/running") {
        const runningCount = tasks.filter((item) => item.status === "running").length;
        return route.fulfill({
          json: {
            runningSessionIds: [],
            runningSessions: runningCount > 0
              ? [{
                  id: "session-bg-1",
                  runtime: "idle",
                  runningBackgroundTaskCount: runningCount,
                  backgroundTaskStartedAt: startedAt,
                  pendingApproval: false,
                  lastPromptFailed: false,
                }]
              : [],
            bgTasksRefreshEpoch: "epoch-1",
            bgTasksRefreshCursor: stopCalls.length + dismissCalls.length,
            bgTaskChanges: [],
          },
        });
      }
      if (url.pathname === "/api/agent/session-bg-1/background-tasks") {
        return route.fulfill({
          json: {
            tasks,
            runningCount: tasks.filter((item) => item.status === "running").length,
          },
        });
      }
      if (url.pathname === "/api/agent/session-bg-1/background-tasks/bg_redirect_3/output") {
        const redirect = url.searchParams.get("redirect");
        assert.ok(!redirect || redirect === "both");
        assert.equal(url.searchParams.has("path"), false);
        const content = redirect ? "BUILD LOG CONTENT" : "";
        return route.fulfill({ json: {
          taskId: "bg_redirect_3", status: "failed", exitCodeKnown: true, exitCode: -3, content,
          offset: 0, nextOffset: content.length, size: content.length, truncated: false,
          logMode: redirect ? "redirected" : "managed",
        } });
      }
      if (url.pathname === "/api/agent/session-bg-1/background-tasks/bg_managed_1/output") {
        if (url.searchParams.get("full") === "1" && !url.searchParams.has("offset")) {
          fullLogRequested = true;
          const full = "HEADER_FULL_START\nserver booting...\nREADY ON :3000\n";
          return route.fulfill({
            json: {
              taskId: "bg_managed_1",
              status: tasks[0]?.status ?? "stopped",
              logMode: "managed",
              content: full,
              offset: 0,
              nextOffset: full.length,
              size: full.length,
              truncated: false,
            },
          });
        }
        outputPollCount += 1;
        const offset = Number(url.searchParams.get("offset") ?? "-1");
        if (offset < 0) {
          const tail = "server booting...\n";
          return route.fulfill({
            json: {
              taskId: "bg_managed_1",
              status: tasks[0]?.status ?? "running",
              logMode: "managed",
              content: tail,
              offset: 18,
              nextOffset: 18 + tail.length,
              size: 18 + tail.length,
              truncated: true,
            },
          });
        }
        const chunk = outputPollCount === 2 ? "READY ON :3000\n" : "";
        return route.fulfill({
          json: {
            taskId: "bg_managed_1",
            status: tasks[0]?.status ?? "running",
            logMode: "managed",
            content: chunk,
            offset,
            nextOffset: offset + chunk.length,
            size: offset + chunk.length,
            truncated: false,
          },
        });
      }
      if (url.pathname === "/api/agent/session-bg-1/background-tasks/bg_managed_1/stop" && req.method() === "POST") {
        attempts.push(req.postDataJSON().force);
        if (!attempts.at(-1)) return route.fulfill({ status: 500, json: { error: "PID 1234" } });
        stopCalls.push("bg_managed_1");
        tasks = tasks.map((item) =>
          item.id === "bg_managed_1"
            ? {
                ...item,
                status: "stopped",
                endedAt: Date.now(),
                exitCode: 0,
                exitCodeKnown: true,
                canStop: false,
                revision: item.revision + 1,
              }
            : item,
        );
        return route.fulfill({ json: { task: tasks.find((item) => item.id === "bg_managed_1") } });
      }
      if (url.pathname === "/api/agent/session-bg-1/background-tasks/bg_managed_1" && req.method() === "DELETE") {
        dismissCalls.push("bg_managed_1");
        tasks = tasks.filter((item) => item.id !== "bg_managed_1");
        return route.fulfill({ json: { task: { id: "bg_managed_1", dismissed: true } } });
      }
      return route.fulfill({
        body: `<!DOCTYPE html><meta charset="utf-8"><style>${css}#root{margin-top:120px}</style><div id="root"></div><script src="/bundle.js"></script>`,
        contentType: "text/html",
      });
    });

    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err));

    await t.test("a fast, redirected build keeps its latest colored line in the viewport", async t => {
      const { readTaskLogSlice } = await createJiti(import.meta.url).import("../../lib/background-tasks/store.ts");
      const logPath = path.join(directory, "build.log");
      const running = { ...tasks[0], id: "bg_build", source: "detected", cwd: directory, logPath, logMode: "redirected",
        redirects: [{ stream: "both", path: logPath }],
        command: "hvigor > build.log 2>&1", description: "大日志编译", tailPreview: "" };
      const viewport = page.viewportSize();
      const previous = tasks;
      tasks = [running, tasks[2]];
      const url = "**/background-tasks/bg_build/output*";
      await page.route(url, async route => {
        const params = new URL(route.request().url()).searchParams;
        const slice = await readTaskLogSlice(running, {
          offset: params.has("offset") ? Number(params.get("offset")) : undefined,
          maxBytes: params.has("maxBytes") ? Number(params.get("maxBytes")) : undefined,
          full: params.get("full") === "1",
        });
        await route.fulfill({ json: slice });
      });
      const row = "\x1b[2m[hvigor]\x1b[22m " + "building module ".repeat(5) + "\r\n";
      const block = row.repeat(Math.ceil(1024 * 1024 / Buffer.byteLength(row)));
      const drawer = page.getByTestId("background-tasks-drawer");
      const waitForLatest = async label => {
        const start = Date.now();
        await page.waitForFunction(label => {
          const scroll = document.querySelector('[data-testid="background-tasks-drawer"] .cm-scroller');
          const line = [...(scroll?.querySelectorAll(".cm-line") ?? [])].find(el => el.textContent.includes(label));
          if (!line) return false;
          const bounds = line.getBoundingClientRect();
          return bounds.top >= scroll.getBoundingClientRect().top && bounds.bottom <= scroll.getBoundingClientRect().bottom + 1
            && bounds.bottom <= window.innerHeight && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 8;
        }, label, { timeout: 2_000 }).catch(async error => {
          t.diagnostic(JSON.stringify(await drawer.locator(".cm-scroller").evaluate(el => ({
            viewport: innerHeight, from: el.getBoundingClientRect().top, to: el.getBoundingClientRect().bottom,
            distance: el.scrollHeight - el.scrollTop - el.clientHeight,
            tail: el.querySelector(".cm-content")?.innerText.slice(-180),
          }))));
          throw error;
        });
        t.diagnostic(label + " visible after " + (Date.now() - start) + " ms");
      };
      try {
        await writeFile(logPath, block.repeat(39) + "CURRENT_BUILD\n");
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.goto("http://bg-ui.test/?bulk");
        await page.getByTestId("bg-task-chip-bg_build").click();
        await drawer.locator(".cm-content").waitFor();
        await waitForLatest("CURRENT_BUILD");
        for (let i = 1; i <= 4; i++) {
          await appendFile(logPath, block.slice(0, 256 * 1024) + "\r\n\x1b[32m编译进度 " + i + "\x1b[39m done\r\n");
          await waitForLatest("编译进度 " + i);
        }
        const content = drawer.locator(".cm-content");
        assert.doesNotMatch(await content.innerText(), /\[(2|22|32|39)m/);
        assert.equal(await content.getByText("编译进度 4", { exact: true }).evaluate(el => getComputedStyle(el).color),
          "rgb(22, 163, 74)");
        assert.match(await drawer.innerText(), /40\.\d MB/);
        const scroller = drawer.locator(".cm-scroller");
        await scroller.evaluate(el => { el.scrollTop -= 900; });
        const follow = drawer.getByRole("button", { name: "回到底部" });
        await follow.waitFor();
        const appended = page.waitForResponse(async response =>
          response.url().includes("/bg_build/output") && (await response.json()).content.includes("MANUAL_SCROLL"));
        await appendFile(logPath, row.repeat(30) + "MANUAL_SCROLL\n");
        await appended;
        await follow.waitFor();
        assert.ok(await scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight > 500));
        await follow.click();
        await waitForLatest("MANUAL_SCROLL");
        await drawer.getByRole("tab", { name: /重定向编译/ }).click();
        await drawer.getByText(/暂未捕获到实时输出/).waitFor();
        await drawer.getByRole("tab", { name: /大日志编译/ }).click();
        await waitForLatest("MANUAL_SCROLL");
        await appendFile(logPath, block + "\nBURST_END\n");
        await waitForLatest("BURST_END");
        await appendFile(logPath, row.repeat(40) + "BUILD_FINISHED\n");
        Object.assign(running, { status: "completed", revision: 2, endedAt: Date.now(), exitCodeKnown: true, exitCode: 0 });
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await drawer.getByTestId("bg-task-status").getByText("已完成").waitFor();
        await waitForLatest("BUILD_FINISHED");
      } finally {
        await page.keyboard.press("Escape");
        await page.unroute(url);
        await page.setViewportSize(viewport);
        tasks = previous;
      }
    });

    await page.goto("http://bg-ui.test");

    // 1. Floating pill renders while foreground chat is idle and distinguishes background activity.
    const pill = page.getByTestId("background-tasks-pill");
    await pill.waitFor();
    assert.match(await pill.innerText(), /后台 2 个任务运行中/);
    assert.doesNotMatch(await pill.innerText(), /对话已空闲|后台仍在运行/);
    assert.equal(await pill.locator("[data-background-only]").count(), 1);
    assert.equal(await pill.locator('[aria-hidden="true"] svg').first().isVisible(), true, "task indicator has a terminal icon");
    assert.equal(await pill.evaluate(bar => {
      const dock = bar.parentElement;
      const dockStyle = getComputedStyle(dock);
      const barStyle = getComputedStyle(bar);
      return dockStyle.borderTopWidth === "1px" && dockStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
        && parseFloat(dockStyle.borderRadius) >= 12 && barStyle.backgroundImage.includes("linear-gradient");
    }), true, "running tasks sit inside a rounded status dock with a subtle status wash");
    const indicator = pill.locator("[data-background-only]");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.notEqual(await indicator.evaluate(dot => getComputedStyle(dot).animationName), "none");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await indicator.evaluate(dot => getComputedStyle(dot).animationName), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(await pill.getByTestId("bg-task-chip-bg_managed_1").getAttribute("title"), "npm run dev -- --port 3000");
    assert.doesNotMatch(await pill.innerText(), /\d+:\d\d/);
    assert.equal(await pill.getByTestId("bg-tasks-open-drawer").innerText(), "更多 (1)");
    const capture = process.env.PIORA_COMPOSER_NOTICE_SCREENSHOTS;
    if (capture) {
      await mkdir(capture, { recursive: true });
      await page.setViewportSize({ width: 960, height: 720 });
      await page.screenshot({ path: path.join(capture, "872.png"), clip: { x: 0, y: 116, width: 960, height: 110 } });
    }
    for (const width of [280, 380, 520, 640, 760, 1280]) {
      await page.setViewportSize({ width, height: 840 });
      assert.equal(await pill.getByRole("button", { name: "更多 (1)" }).isVisible(), true, "details stay accessible at " + width);
      if (capture && width === 380) {
        await page.screenshot({ path: path.join(capture, "872-narrow.png"), clip: { x: 0, y: 116, width, height: 110 } });
      }
      assert.equal(await pill.evaluate(bar => {
        const dock = bar.parentElement;
        const summary = dock.querySelector("[data-run-changes-summary]");
        const barRect = bar.getBoundingClientRect();
        const summaryRect = summary.getBoundingClientRect();
        return bar.scrollWidth <= bar.clientWidth + 1 && dock.scrollWidth <= dock.clientWidth + 1
          && summaryRect.top >= barRect.bottom - 1
          && Math.abs(barRect.left - summaryRect.left) <= 1
          && Math.abs(barRect.width - summaryRect.width) <= 1
          && barRect.height <= 42 && summaryRect.height <= 42;
      }), true, `stacked full-width dock rows with no overflow at ${width}px`);
    }

    // 2. Clicking the managed task chip opens the drawer with command, PID, status, and live logs.
    await page.getByTestId("bg-task-chip-bg_managed_1").click();
    const drawer = page.getByTestId("background-tasks-drawer");
    await drawer.waitFor();
    assert.equal((await page.getByTestId("bg-task-pid").innerText()).trim(), "41234");
    assert.match(await page.getByTestId("bg-task-command").innerText(), /npm run dev/);
    assert.match(await page.getByTestId("bg-task-source").innerText(), /托管后台/);

    // Live incremental log poll appends READY ON :3000 into CodeMirror viewer.
    await drawer.getByText("READY ON :3000").waitFor({ timeout: 5_000 });
    await drawer.locator(".cm-content").getByText("READY ON :3000").waitFor({ timeout: 5_000 });

    // 3. Clicking View Full Log loads full log content.
    await page.getByTestId("bg-task-full-log").click();
    await drawer.getByText("HEADER_FULL_START").waitFor({ timeout: 5_000 });
    await drawer.locator(".cm-content").getByText("HEADER_FULL_START").waitFor({ timeout: 5_000 });
    assert.equal(fullLogRequested, true);

    // 4. Switching to detached task tab shows honest log-unavailable banner.
    await drawer.getByRole("tab", { name: /nohup node background-worker/ }).click();
    await page.getByTestId("bg-task-log-unavailable").waitFor();
    assert.match(await page.getByTestId("bg-task-source").innerText(), /已脱离托管/);

    await drawer.getByRole("tab", { name: /重定向编译/ }).click();
    await drawer.getByText(/暂未捕获到实时输出/).waitFor();
    assert.match(await page.getByTestId("bg-task-redirect").innerText(), /标准输出和标准错误已重定向到 .*build\.log/);
    assert.match(await page.getByTestId("bg-task-status").innerText(), /已失败/);
    assert.match(await page.getByTestId("bg-task-exit-code").innerText(), /异常退出（-3）/);
    assert.equal(await page.getByTestId("bg-task-stop").count(), 0);
    await drawer.getByRole("button", { name: "打开日志文件" }).click();
    await drawer.getByText("BUILD LOG CONTENT").waitFor();
    await drawer.getByRole("button", { name: "返回任务输出" }).click();
    await drawer.getByText(/暂未捕获到实时输出/).waitFor();
    assert.equal(await drawer.getByText("BUILD LOG CONTENT").count(), 0);

    // 5. Switch back to managed task, click Stop Task -> status becomes Stopped -> Dismiss removes it.
    await drawer.getByRole("tab", { name: /启动开发服务器/ }).click();
    assert.equal(await page.getByTestId("bg-task-force-stop").count(), 0);
    await page.getByTestId("bg-task-stop").click();
    await drawer.getByRole("alert").filter({ hasText: "PID 1234" }).waitFor();
    await page.getByRole("button", { name: "强制停止" }).click();
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="bg-task-status"]')?.textContent?.includes("已停止"),
    );
    assert.deepEqual(attempts, [false, true]);
    assert.deepEqual(stopCalls, ["bg_managed_1"]);

    await page.getByTestId("bg-task-dismiss").click();
    await page.waitForFunction(() =>
      !document.querySelector('[data-testid="bg-task-chip-bg_managed_1"]'),
    );
    assert.deepEqual(dismissCalls, ["bg_managed_1"]);

    // 6. Close drawer via Escape, then reopen via custom event (TaskHeader bridge).
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await page.evaluate(() => window.openBgDrawer?.());
    await drawer.waitFor();

    // Simulate a missed event on a detached process with no output poll.
    await drawer.getByRole("tab", { name: /nohup node background-worker/ }).click();
    tasks = tasks.map(task => task.id !== "bg_detached_2" ? task : {
      ...task, status: "completed", exitCode: 0, exitCodeKnown: true, endedAt: Date.now(), canStop: false, revision: 2,
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="bg-task-exit-code"]')?.textContent === "0", undefined, { timeout: 8_000 });
    assert.doesNotMatch(await page.getByTestId("bg-task-status").innerText(), /运行中/);
    await pill.getByText("后台任务 · 已完成", { exact: true }).waitFor();
    assert.equal(await pill.locator('[data-testid^="bg-task-chip-"]').count(), 1);
    assert.equal(await pill.getByTestId("bg-task-chip-bg_detached_2").count(), 1);
    await pill.waitFor({ state: "detached", timeout: 7000 });
    assert.ok(Date.now() - tasks[0].endedAt >= 4900, "the latest completion stays available for five seconds after exit");
    assert.equal(await drawer.isVisible(), true, "timing out a notice leaves the detail drawer open");
    assert.deepEqual(dismissCalls, ["bg_managed_1"]);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });

    // An old result stays out of the composer after a reload and is still in the monitor.
    const reloaded = page.waitForResponse(response => response.url().endsWith("/background-tasks"));
    await page.reload();
    await reloaded;
    await page.getByTestId("composer-add-trigger").click();
    const monitor = page.getByRole("menuitem", { name: "后台任务监控" });
    await monitor.waitFor();
    assert.equal(await pill.count(), 0);
    await monitor.click();
    await drawer.waitFor();
    await drawer.getByRole("tab", { name: /nohup node background-worker/ }).waitFor();
    await drawer.getByRole("tab", { name: /重定向编译/ }).waitFor();
    assert.equal(await pill.count(), 0);
    if (capture) await drawer.screenshot({ path: path.join(capture, "872-history.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });

    const refresh = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
    tasks.push({ ...tasks[0], id: "latest", command: "node latest.js", endedAt: Date.now() });
    await refresh();
    await page.getByTestId("bg-task-chip-latest").waitFor();
    tasks.push({ ...tasks[0], id: "new", command: "node long-task.js", endedAt: undefined, status: "running" });
    await refresh();
    await page.getByTestId("bg-task-chip-new").waitFor();
    assert.equal(await page.getByTestId("bg-task-chip-latest").count(), 0);
    assert.deepEqual(dismissCalls, ["bg_managed_1"], "only an explicit dismissal in the drawer removes a task");

    await page.goto("http://bg-ui.test/?unchecked-only");
    await pill.waitFor();
    assert.equal(await page.locator("[data-run-changes-summary]").count(), 0, "unconfirmed-only snapshots do not render a file summary row");

    await page.goto("http://bg-ui.test/?files");
    await pill.waitFor();
    await page.setViewportSize({ width: 320, height: 480 });
    await page.evaluate(() => document.documentElement.style.setProperty("--ui-font-size", "24px"));
    const files = page.getByRole("button", { name: /^本轮已更改 3 个文件/ });
    assert.equal(await files.innerText(), "3 · +42 −8");
    assert.equal(await files.evaluate(button => {
      const summary = button.closest("[data-run-changes-summary]");
      const dock = summary.parentElement;
      const task = dock.querySelector('[data-testid="background-tasks-pill"]');
      return summary.getBoundingClientRect().top >= task.getBoundingClientRect().bottom - 1
        && [dock, task, button, ...button.querySelectorAll("span")].every(el => el.scrollWidth <= el.clientWidth + 1);
    }), true, "large text keeps the file count and both line totals visible in a stacked row below the task");
    await pill.getByRole("button", { name: "查看详情" }).click();
    await drawer.waitFor();
    await page.keyboard.press("Escape");
    const repeated = "开发服务器".repeat(60);
    tasks = Array.from({ length: 120 }, (_, i) => ({
      ...tasks[0], id: "same-" + i, description: repeated, command: "node " + "abc".repeat(200) + " --job=" + i,
      status: "running", pid: 8000 + i, startedAt: Date.now() - 1000 * i, endedAt: undefined,
      logMode: "unavailable", canViewFullLog: false, canStop: true,
    }));
    await page.goto("http://bg-ui.test/?stress");
    await pill.waitFor();
    const totals = page.getByRole("button", { name: /^本轮已更改 4799 个文件/ });
    assert.match(await totals.getAttribute("title"), /\+12345678 −7654321/);
    for (const [width, font] of [[960, 14], [390, 14], [320, 24], [280, 14], [960, 14]]) {
      await page.setViewportSize({ width, height: 640 });
      await page.evaluate(size => document.documentElement.style.setProperty("--ui-font-size", size + "px"), font);
      await page.waitForFunction(() => {
        const row = document.querySelector("[data-run-changes-summary]")?.parentElement;
        return row && [row, ...row.querySelectorAll("[data-notice-text]")].every(el => el.scrollWidth <= el.clientWidth + 1);
      }, undefined, { timeout: 2000 });
      assert.match(await pill.innerText(), /120/);
      const text = await totals.innerText();
      assert.match(text, /4799/);
      if (width === 960 || text.includes("+") || text.includes("−")) assert.match(text, /\+12345678 −7654321/);
    }
    await pill.getByRole("button", { name: "更多 (119)" }).click();
    const search = drawer.getByRole("searchbox");
    await search.fill("no-such-task");
    await drawer.getByText("没有匹配的任务").waitFor();
    assert.equal(await drawer.getByTestId("bg-task-stop").isVisible(), false);
    await search.press("Tab");
    assert.equal(await drawer.getByRole("button", { name: "当前会话" }).evaluate(el => document.activeElement === el), true,
      "Tab wraps within the drawer instead of moving into hidden task actions");
    await search.press("Escape");
    await drawer.getByTestId("bg-task-pid").getByText("8000", { exact: true }).waitFor();
    await search.fill("开发服务器");
    assert.equal(await drawer.getByTestId("bg-task-results").getByRole("button").count(), 120);
    await search.fill("--job=119");
    await search.press("ArrowDown");
    assert.equal(await drawer.getByTestId("bg-task-results").evaluate(el => el.contains(document.activeElement)), true);
    await page.keyboard.press("Escape");
    assert.equal(await search.evaluate(el => document.activeElement === el && !el.value), true);
    await search.fill("--job=119");
    await search.press("Enter");
    await drawer.getByTestId("bg-task-pid").getByText("8119", { exact: true }).waitFor();
    await drawer.getByRole("tab", { selected: true }).press("Home");
    await drawer.getByTestId("bg-task-pid").getByText("8000", { exact: true }).waitFor();
    await search.fill("8102");
    await drawer.getByTestId("bg-task-results").getByRole("button").click();
    await drawer.getByTestId("bg-task-pid").getByText("8102", { exact: true }).waitFor();
    tasks.unshift({ ...tasks[0], id: "newest", pid: 9123 });
    await refresh();
    await page.getByRole("tab", { name: /PID 9123/ }).waitFor();
    assert.equal(await drawer.getByTestId("bg-task-pid").innerText(), "8102", "updates preserve the selected task");
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    tasks[0] = { ...tasks[0], status: "failed", endedAt: Date.now(), canStop: false };
    await refresh();
    await pill.getByTestId("bg-task-recent-failure").click({ timeout: 4000 });
    await drawer.getByTestId("bg-task-pid").getByText("9123", { exact: true }).waitFor();
    assert.equal(await drawer.getByTestId("bg-task-status").innerText(), "已失败");
    assert.match(await pill.innerText(), /120/);

    tasks = tasks.slice(1, 7);
    await refresh();
    await drawer.getByTestId("bg-task-pid").getByText("8000", { exact: true }).waitFor();
    assert.equal(await search.isVisible(), true, "six tasks still have a search box");
    tasks = tasks.slice(0, 2);
    await refresh();
    await search.waitFor({ state: "detached" });
    assert.deepEqual((await drawer.getByRole("tab").allInnerTexts()).map(label => label.match(/PID \d+/)?.[0]),
      ["PID 8000", "PID 8001"], "a short list of identical task names still shows distinct PIDs");
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
