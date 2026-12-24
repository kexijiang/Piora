import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const origin = "https://ssh-workbench.test";

async function buildFixture(dir) {
  await writeFile(path.join(dir, "loader.cjs"), `
    const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = s => ts.transpileModule(s, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022
    } }).outputText;
  `);
  // Scope module selectors in the fixture so xterm and the settings / files
  // panels can all use their real styles without colliding on .root or .row.
  await writeFile(path.join(dir, "css.cjs"), String.raw`
    module.exports = function (css) {
      const name = require("node:path").basename(this.resourcePath, ".module.css");
      const names = {};
      if (this.resourcePath.endsWith(".module.css")) {
        css = css.replace(/:global\(([^)]+)\)|\.([a-zA-Z][\w-]*)/g, (match, global, local) => {
          if (global) return global;
          names[local] = name + "-" + local;
          return "." + names[local];
        });
      }
      return 'const style = document.createElement("style"); style.textContent=' + JSON.stringify(css)
        + '; document.head.append(style); export default ' + JSON.stringify(names);
    };
  `);
  await writeFile(path.join(dir, "entry.tsx"), `
    import {createRoot} from "react-dom/client";
    import {I18nProvider} from "@/hooks/useI18n";
    import {SSHPanel} from "@/components/workspace/SSHPanel";
    const root = createRoot(document.getElementById("root"));
    window.switchTask = id => root.render(<I18nProvider><SSHPanel agentSessionId={id}/></I18nProvider>);
    window.switchTask("task A");
  `);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry: path.join(dir, "entry.tsx"),
    output: { path: dir, filename: "bundle.js", publicPath: origin + "/" },
    resolve: {
      extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"],
      alias: { "@": repo },
    },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(dir, "loader.cjs") },
      { test: /\.css$/, use: path.join(dir, "css.cjs") },
    ] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors()
    ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
}

test("SSH workbench keeps scoped terminal control, PTY geometry, split selection and file drafts", { timeout: 120000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "piora-ssh-v2-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await buildFixture(dir);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  page.setDefaultTimeout(10000);
  const errors = [], requests = [];
  page.on("pageerror", error => errors.push(error.message));
  const first = {
    id: "one", connectionId: "shared", ownerSessionId: "task A", agentSessionId: "task A", host: "demo",
    port: 22, username: "tester", mode: "agent-controlled", connected: true, busy: false, cwd: "/srv", output: "ready $ ",
  };
  let sessions = [first];
  const saved = { id: "saved", host: "demo", name: "Sample", username: "tester", port: 22, authType: "password" };
  const settings = { backgroundSeconds: 3600, timeoutSeconds: 120, keepaliveSeconds: 15 };
  await page.exposeFunction("readSnapshot", url => {
    const parsed = new URL(url, origin);
    const scope = parsed.searchParams.get("scope");
    if (parsed.pathname === "/api/ssh/sessions/events") return { type: "sessions", sessions };
    const snapshot = sessions.find(item => item.id === parsed.pathname.split("/").at(-2));
    if (scope !== first.ownerSessionId) errors.push("Incorrect event scope " + url);
    // An already subscribed terminal may still be mounted during DELETE.
    if (!snapshot) return { type: "status", connected: false };
    return { type: "snapshot", snapshot };
  });
  await page.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    window.streams = new Set();
    window.EventSource = class {
      constructor(url) {
        this.url = url;
        window.streams.add(this);
        void this.refresh();
      }
      async refresh() {
        const frame = await window.readSnapshot(this.url);
        if (window.streams.has(this)) this.onmessage?.({ data: JSON.stringify(frame) });
      }
      close() { window.streams.delete(this); }
    };
  });
  const refresh = () => page.evaluate(() => Promise.all([...window.streams].map(stream => stream.refresh())));
  await page.route(origin + "/**", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(dir, path.basename(url.pathname))) });
    if (!url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: `<!doctype html>
      <meta charset="utf-8"><style>html,body,#root{margin:0;height:100%;font:14px system-ui}
      :root{--bg:#f5f6f8;--text:#1c2738;--text-muted:#495b71;--bg-panel:#fff;--border:#d7dce2;--accent:#058473;--status-ready:#079b87}
      </style><div id="root"></div><script src="/bundle.js"></script>` });
    if (url.pathname === "/api/settings/laboratory") return route.fulfill({ json: { planGoalEnabled: false, sshWorkbenchEnabled: true } });
    if (url.pathname === "/api/ssh/settings") return route.fulfill({ json: settings });
    if (url.pathname === "/api/ssh/hosts") return route.fulfill({ json: { hosts: [saved] } });
    if (url.pathname === "/api/ssh/vault") return route.fulfill({ json: { mode: "desktop", unlocked: true } });
    const scope = url.searchParams.get("scope");
    const body = req.postDataJSON();
    requests.push({ path: url.pathname, scope, body });
    if (url.pathname === "/api/ssh/sessions") return route.fulfill({ json: { sessions } });
    const id = url.pathname.split("/")[4];
    const item = sessions.find(entry => entry.id === id);
    if (scope !== first.ownerSessionId) {
      errors.push("Incorrect action scope " + req.url());
      return route.fulfill({ status: 409, json: { error: "invalid owner" } });
    }
    if (!item) return route.fulfill({ status: 404, json: { error: "closed" } });
    if (url.pathname.endsWith("/operations")) return route.fulfill({ json: { settings, forwards: [], jobs: [], logSize: 0 } });
    if (url.pathname.endsWith("/files")) return route.fulfill({ json: { path: "/srv", entries: [
      { name: id + ".txt", type: "file", size: 5, path: "/srv/" + id + ".txt" },
    ] } });
    if (url.pathname.endsWith("/files/text")) return route.fulfill({ json: { text: "hello", version: "v1" } });
    if (req.method() === "GET") return route.fulfill({ json: { snapshot: item } });
    if (req.method() === "DELETE") sessions = sessions.filter(entry => entry !== item);
    else if (body.action === "manual") { item.mode = "independent"; delete item.agentSessionId; }
    else if (body.action === "link") { item.mode = "agent-controlled"; item.agentSessionId = scope; }
    else if (body.action === "close") item.connected = false;
    else if (body.action === "start") { item.connected = true; delete item.notice; }
    else if (body.action === "stop") { item.busy = false; item.notice = "shellReset"; }
    else if (body.action === "clear") item.output = "";
    else if (body.action === "duplicate") sessions.push({ ...item, id: "two", mode: "independent", agentSessionId: undefined });
    else return route.fulfill({ json: { ok: true } });
    await refresh();
    return route.fulfill({ json: { snapshot: body?.action === "duplicate" ? sessions.at(-1) : item } });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const posted = action => page.waitForRequest(req => req.method() === "POST" && req.postDataJSON()?.action === action);
  await page.goto(origin);
  await button("手动接管").waitFor();
  await page.locator(".xterm-rows").getByText(/ready/).waitFor();
  const resize = page.waitForRequest(req => req.method() === "POST" && req.postDataJSON()?.action === "resize" && req.postDataJSON().cols < 100);
  await page.setViewportSize({ width: 560, height: 690 });
  const dims = (await resize).postDataJSON();
  assert.ok(dims.cols > 5 && dims.cols < 100 && dims.rows > 5, JSON.stringify(dims));
  await button("手动接管").click();
  await button("交给 AI").waitFor();
  await page.locator(".xterm-helper-textarea").focus();
  const input = posted("input");
  await page.keyboard.press("x");
  assert.equal((await input).postDataJSON().data, "x");
  first.busy = true;
  await refresh();
  await page.getByText("后台命令运行中").waitFor();
  assert.equal(await page.getByText("AI 正在执行命令").count(), 0);
  first.busy = false;
  await refresh();
  await button("交给 AI").click();
  await button("手动接管").waitFor();
  first.busy = true;
  await refresh();
  await button("停止命令").click();
  await page.getByText(/已重建终端/).waitFor();
  await button("断开连接").click();
  await button("重新连接").waitFor();
  const resumed = posted("resize");
  await button("重新连接").click();
  await resumed;
  await page.getByText(/已重建终端/).waitFor({ state: "detached" });
  await button("查找").click();
  await page.getByPlaceholder("查找终端内容").fill("ready");
  await button("关闭查找").click();
  await button("清空终端").click();
  await page.locator(".xterm-rows").getByText(/ready/).waitFor({ state: "detached" });
  await button("远程文件").click();
  await button("one.txt").click();
  const editor = page.getByRole("textbox", { name: "/srv/one.txt" });
  await editor.fill("pending edit");
  await button("新开终端").click();
  await button("two.txt").waitFor();
  await button("demo:22 · 1").click();
  assert.equal(await editor.inputValue(), "pending edit");
  const dialog = page.waitForEvent("dialog");
  const closing = button("关闭标签并断开连接 · demo:22 · 1").click();
  const prompt = await dialog;
  await prompt.dismiss();
  await closing;
  assert.match(prompt.message(), /尚未保存/);
  assert.equal(await editor.inputValue(), "pending edit");
  await editor.fill("hello");
  await button("关闭编辑器").click();
  await button("最大化工具区").click();
  assert.equal(await page.locator(".xterm:visible").count(), 0);
  await button("还原布局").click();
  await button("工具与设置").click();
  await button("端口映射").click();
  await button("启动映射").waitFor();
  await button("会话日志").click();
  await button("开始记录").waitFor();
  await button("设置").click();
  assert.equal(await page.getByLabel(/SSH \/ TCP 保活间隔/).inputValue(), "15");
  await button("收起工具区").click();
  await page.setViewportSize({ width: 1100, height: 720 });
  await button("分屏").click();
  await page.locator(".xterm:visible").nth(1).waitFor();
  const positions = await page.locator(".SSHWorkbench-pane").evaluateAll(items => items.map(item => item.getBoundingClientRect().x));
  assert.ok(positions[1] > positions[0], "wide split uses separate columns");
  await button("最大化终端").last().click();
  await page.locator(".xterm").nth(1).waitFor({ state: "detached" });
  await button("还原布局").click();
  await page.reload();
  await page.locator(".xterm:visible").nth(1).waitFor();
  assert.equal(await button("demo:22 · 2").getAttribute("aria-current"), "page");
  await button("关闭标签并断开连接 · demo:22 · 2").click();
  await button("demo:22").waitFor();
  await page.setViewportSize({ width: 320, height: 700 });
  await button("远程文件").click();
  await button("one.txt").waitFor();
  assert.ok(await page.locator(".SSHWorkbench-workbench").evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await page.locator(".SSHWorkbench-dock").evaluate(el => el.clientHeight >= 284));
  await page.evaluate(() => window.switchTask("task B"));
  await button("编辑 Sample").waitFor();
  assert.equal(await page.locator(".xterm").count(), 0);
  assert.equal(await button("demo:22").count(), 0);
  await button("编辑 Sample").click();
  await page.getByLabel("主机地址").fill("different.example");
  await button("测试连接").click();
  await page.getByRole("alert").getByText(/请先保存修改/).waitFor();
  assert.ok(!requests.some(req => req.body?.hostId), "a changed draft cannot silently test the saved address");
  assert.deepEqual(errors, []);
});
