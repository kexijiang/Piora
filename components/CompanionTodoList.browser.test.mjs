import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const runtime = await createJiti(import.meta.url).import("../lib/companion-runtime.ts");

test("Pocket todos drag and keyboard reorder through persisted state, preserving hidden rows and failed saves", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-todo-order-"));
  const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
  let browser;
  try {
    const initial = runtime.createDefaultCompanionRuntimeState();
    initial.todos = ["计划A", "已完成项目", "计划B", "计划C", "资料D", "计划E"].map((text, index) => ({ id: `todo:${index}`, text, completed: index === 1, progress: index === 1 ? 100 : 45, reminderEnabled: true, notes: "保留备注", createdAt: 1, updatedAt: 42 }));
    runtime.writeCompanionRuntimeState(initial);
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    await writeFile(path.join(root, "entry.tsx"), `import React,{useEffect,useRef,useState}from'react';import{createRoot}from'react-dom/client';import{CompanionTodoList}from'@/components/CompanionTodoList';import{fetchCompanionRuntimeState,saveCompanionRuntimeState}from'@/lib/companion-runtime-client';
import { I18nProvider } from "@/hooks/useI18n";
localStorage.setItem("pi-locale", "zh-CN");
function Fixture(){const[state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');const current=useRef(null),pending=useRef(false);window.setTodoBusy=setBusy;useEffect(()=>{void fetchCompanionRuntimeState().then(next=>{current.current=next;setState(next)})},[]);async function change(update){if(pending.current)return false;pending.current=true;setBusy(true);setError('');try{const next=await saveCompanionRuntimeState({...current.current,todos:update(current.current.todos)});current.current=next;setState(next);return true}catch(e){setError(e.message);return false}finally{pending.current=false;setBusy(false)}}return state?<div role='tabpanel'><CompanionTodoList todos={state.todos} busy={busy} onChange={change}/>{error&&<p role='alert'>{error}</p>}</div>:null}createRoot(document.getElementById('root')).render(<I18nProvider><Fixture/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await Promise.all(["app/globals.css", "components/CompanionTodoList.module.css"].map(file => readFile(path.join(repo, file), "utf8")))).join("\n").replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 760, height: 850 } });
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    let failSave = false;
    // HTTP hosting is a fixture; the component, client requests and private disk
    // serialization are production code, isolated under this temporary agent dir.
    await page.route("https://todo-order.test/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/api/companion/state") {
        if (route.request().method() === "PUT") {
          if (failSave) return route.fulfill({ status: 500, json: { error: "fixture disk failure" } });
          return route.fulfill({ json: runtime.writeCompanionRuntimeState(route.request().postDataJSON().state) });
        }
        return route.fulfill({ json: runtime.readCompanionRuntimeState() });
      }
      if (pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(pathname))) });
      if (pathname.startsWith("/fonts/")) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}body{margin:0;padding:24px;--pocket-accent:var(--accent)}button{font:inherit}[role=tabpanel]{max-height:calc(100vh - 48px);overflow-y:auto}</style><div id="root"></div><script src="/bundle.js"></script>` });
    });
    const handle = text => page.getByRole("button", { name: `排序：${text}`, exact: true });
    const row = text => page.locator("article").filter({ has: handle(text) });
    const markedRow = (text, position) => row(text).and(page.locator(`[data-drop-position="${position}"]`));
    const startDrag = async (source, target, position) => {
      const start = await handle(source).locator("svg").boundingBox();
      const end = await row(target).boundingBox();
      assert.ok(start && end);
      const x = start.x + start.width / 2;
      await page.mouse.move(x, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, end.y + end.height * (position === "before" ? 0.25 : 0.75), { steps: 8 });
    };
    const order = () => runtime.readCompanionRuntimeState().todos.map(todo => todo.text);
    await page.goto("https://todo-order.test/");
    await handle("计划B").waitFor();
    for (const label of ["新待办的宠物提醒", "宠物提醒：计划A"]) {
      const button = page.getByRole("button", { name: label, exact: true });
      const original = await button.getAttribute("aria-pressed");
      const icon = await button.locator("svg").innerHTML();
      await button.click();
      await button.and(page.locator('[aria-pressed="' + (original === "true" ? "false" : "true") + '"]')).waitFor();
      assert.notEqual(await button.locator("svg").innerHTML(), icon, "reminders differ by shape as well as color");
      await button.click();
      await button.and(page.locator('[aria-pressed="' + original + '"]:enabled')).waitFor();
      assert.equal(await button.locator("svg").innerHTML(), icon);
    }
    await startDrag("计划B", "计划A", "before");
    await markedRow("计划A", "before").waitFor();
    await page.keyboard.press("Escape");
    await markedRow("计划A", "before").waitFor({ state: "detached" });
    await page.mouse.up();
    assert.deepEqual(order(), initial.todos.map(todo => todo.text), "cancelling a drag leaves the original order");
    await startDrag("计划B", "计划A", "before");
    await markedRow("计划A", "before").waitFor();
    await page.mouse.up();
    await page.getByRole("status").getByText("已调整待办顺序", { exact: true }).waitFor();
    assert.deepEqual(order(), ["计划B", "计划A", "已完成项目", "计划C", "资料D", "计划E"]);
    const moved = runtime.readCompanionRuntimeState().todos[0];
    assert.deepEqual([moved.progress, moved.notes, moved.updatedAt, moved.reminderEnabled], [45, "保留备注", 42, true]);
    await page.reload();
    await handle("计划B").waitFor();
    assert.equal(await page.locator("article").first().getAttribute("data-todo-id"), "todo:2", "saved order survives a fresh page load");
    const keyboardSave = page.waitForResponse(response => response.url().endsWith("/api/companion/state") && response.request().method() === "PUT");
    await handle("计划B").focus(); await page.keyboard.press("Alt+ArrowDown");
    await keyboardSave;
    await page.waitForFunction(() => !document.querySelector('[aria-label="排序：计划B"]')?.disabled);
    assert.deepEqual(order(), ["计划A", "计划B", "已完成项目", "计划C", "资料D", "计划E"]);
    await page.getByLabel("搜索待办").fill("计划");
    const filteredSave = page.waitForResponse(response => response.url().endsWith("/api/companion/state") && response.request().method() === "PUT");
    await startDrag("计划E", "计划A", "after");
    await markedRow("计划A", "after").waitFor();
    await page.mouse.up();
    await filteredSave;
    await page.waitForFunction(() => !document.querySelector('[aria-label="排序：计划E"]')?.disabled);
    assert.deepEqual(order(), ["计划A", "计划E", "计划B", "已完成项目", "计划C", "资料D"], "filtering does not discard or reorder unrelated hidden rows");
    failSave = true;
    await startDrag("计划C", "计划A", "before");
    await page.mouse.up();
    await page.getByRole("alert").getByText("fixture disk failure", { exact: true }).waitFor();
    assert.deepEqual(order(), ["计划A", "计划E", "计划B", "已完成项目", "计划C", "资料D"]);
    assert.deepEqual(await page.locator("article").evaluateAll(rows => rows.map(row => row.dataset.todoId)), ["todo:0", "todo:5", "todo:2", "todo:3"]);
    failSave = false;
    await page.evaluate(() => window.setTodoBusy(true));
    assert.equal(await handle("计划A").isDisabled(), true);
    await startDrag("计划C", "计划A", "before");
    assert.equal(await markedRow("计划A", "before").count(), 0);
    await page.mouse.up();
    assert.deepEqual(order(), ["计划A", "计划E", "计划B", "已完成项目", "计划C", "资料D"], "a disabled handle cannot change the saved order");
    await page.evaluate(() => window.setTodoBusy(false));
    await page.getByLabel("搜索待办").fill("");
    await page.getByRole("button", { name: "查看已完成", exact: true }).click();
    assert.equal(await page.locator("article").count(), 6);
    await page.getByRole("button", { name: "编辑：资料D", exact: true }).click();
    assert.equal(await handle("计划A").isDisabled(), true, "an edit cannot be displaced by a concurrent drag");
    await page.getByLabel("编辑待办内容").fill("资料D已更新");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByRole("button", { name: "编辑：资料D已更新", exact: true }).waitFor();
    assert.deepEqual(order(), ["计划A", "计划E", "计划B", "已完成项目", "计划C", "资料D已更新"]);
    assert.equal(runtime.readCompanionRuntimeState().todos.find(todo => todo.id === "todo:1").completed, true);
    await mkdir(path.join(repo, ".verification/todo-order"), { recursive: true });
    await page.screenshot({ path: path.join(repo, ".verification/todo-order/sorted.png") });

    await page.setViewportSize({ width: 760, height: 370 });
    const panel = page.getByRole("tabpanel");
    const bounds = await panel.boundingBox();
    const source = await handle("计划A").locator("svg").boundingBox();
    assert.ok(bounds && source);
    const edge = bounds.y + bounds.height - 12;
    const x = source.x + source.width / 2;
    await page.mouse.move(x, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, edge, { steps: 8 });
    await page.waitForFunction(() => {
      const panel = document.querySelector('[role="tabpanel"]');
      return panel.scrollTop > 0 && panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1;
    });
    const lastRow = await row("资料D已更新").boundingBox();
    assert.ok(lastRow);
    await page.mouse.move(x, lastRow.y + lastRow.height * 0.75);
    await markedRow("资料D已更新", "after").waitFor();
    const scrollSave = page.waitForResponse(response => response.url().endsWith("/api/companion/state") && response.request().method() === "PUT");
    await page.mouse.up();
    assert.ok((await scrollSave).ok());
    assert.deepEqual(order(), ["计划E", "计划B", "已完成项目", "计划C", "资料D已更新", "计划A"]);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
    await rm(root, { recursive: true, force: true });
  }
});
