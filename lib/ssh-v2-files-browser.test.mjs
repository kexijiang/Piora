import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");
const origin = "https://ssh-files.test";

// Bundle the real desk and queue. HTTP responses and directory picker are fixtures.
async function buildDesk(dir) {
  await writeFile(path.join(dir, "loader.cjs"), `
    const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = s => ts.transpileModule(s, { compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022
    } }).outputText;
  `);
  await writeFile(path.join(dir, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
  await writeFile(path.join(dir, "entry.tsx"), `
    import {createRoot} from "react-dom/client";
    import {I18nProvider} from "@/hooks/useI18n";
    import {SSHFileDesk} from "@/components/workspace/ssh-v2/SSHFileDesk";
    const root = createRoot(document.getElementById("root"));
    window.show = (selected = "1", connected = true) => root.render(<I18nProvider>
      {selected && ["1","2"].map(id => <div key={id} hidden={selected !== id} style={{height:"100%"}}>
        <SSHFileDesk scope="task a" session={{id, connected, cwd:"/app/test"}} onDirtyChange={dirty => window["dirty"+id] = dirty} />
      </div>)}
    </I18nProvider>);
    window.show();
  `);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry: path.join(dir, "entry.tsx"),
    output: { path: dir, filename: "bundle.js", publicPath: origin + "/" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(dir, "loader.cjs") },
      { test: /\.css$/, use: path.join(dir, "css.cjs") },
    ] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors()
    ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
}

test("SSH file desk preserves isolated drafts and runs scoped transfers across panel changes", { timeout: 120000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "piora-file-browser-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await buildDesk(dir);
  const css = await readFile(path.join(repo, "components/workspace/ssh-v2/SSHFileDesk.module.css"), "utf8");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 310, height: 280 } });
  const errors = [], posted = [];
  page.on("pageerror", error => errors.push(String(error)));
  let release, conflict = true;
  const uploads = new Promise(resolve => { release = resolve; });
  const entries = ["folder", "README.md", "very-long-file-name-for-a-narrow-screen.yml"].map((name, i) =>
    ({ name, type: i ? "file" : "directory", path: "/home/" + name, size: 6 }));
  await page.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    window.showDirectoryPicker = async () => navigator.storage.getDirectory();
  });
  await page.route(origin + "/**", async route => {
    const req = route.request(), url = new URL(req.url());
    const p = url.pathname;
    if (p.endsWith(".js")) return route.fulfill({ path: path.join(dir, path.basename(p)) });
    if (!p.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: `
      <!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body,#root{height:100%;margin:0}${css}</style>
      <div id="root"></div><script src="/bundle.js"></script>` });
    if (url.searchParams.get("scope") !== "task a") errors.push("missing task scope");
    if (p.endsWith("/files/text")) {
      if (req.method() === "PUT") {
        posted.push([p, req.headers()["if-match"], req.postData()]);
        if (conflict) return route.fulfill({ status: 409, json: { error: "Changed" } });
      }
      return route.fulfill({ json: { text: "initial\r\nline", version: "abc" } });
    }
    if (p.endsWith("/files/upload")) {
      posted.push(req.postData());
      await uploads;
      return route.fulfill({ json: { ok: true } });
    }
    if (p.endsWith("/files/download")) return route.fulfill({ body: "ABCDEF", contentType: "application/octet-stream" });
    return route.fulfill({ json: { entries, path: url.searchParams.get("path") === "/app/test" ? "/app/test" : "/home" } });
  });
  await page.goto(origin);
  await page.getByText("README.md").filter({ visible: true }).click();
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 310);
  const editor = page.locator("textarea:visible");
  await editor.fill("hello\nnew");
  await page.waitForFunction(() => window.dirty1);
  await page.evaluate(() => window.show("2"));
  await page.getByRole("button", { name: "README.md", exact: true }).waitFor();
  assert.equal(await editor.count(), 0);
  await page.evaluate(() => {
    window.show("1", false);
    window.dispatchEvent(new StorageEvent("storage", { key: "pi-locale", newValue: "en" }));
  });
  await page.getByRole("button", { name: "Save", exact: true, disabled: true }).waitFor();
  assert.equal(await editor.inputValue(), "hello\nnew");
  await page.evaluate(() => {
    window.show();
    window.dispatchEvent(new StorageEvent("storage", { key: "pi-locale", newValue: "zh-CN" }));
  });
  await page.getByRole("button", { name: "保存", disabled: false }).waitFor();
  await editor.press("Control+s");
  await page.getByRole("alert").waitFor();
  assert.equal(await editor.inputValue(), "hello\nnew", "conflicts preserve the unsaved version");
  assert.deepEqual(posted.pop(), ["/api/ssh/sessions/1/files/text", '"abc"', "hello\r\nnew"]);
  conflict = false;
  await editor.press("Control+s");
  await page.waitForFunction(() => !window.dirty1);
  assert.deepEqual(posted.pop(), ["/api/ssh/sessions/1/files/text", '"abc"', "hello\r\nnew"]);
  await page.getByRole("button", { name: "关闭编辑器" }).click();
  await page.getByRole("checkbox").check();
  await page.waitForFunction(() => document.querySelector("input[aria-label]").value === "/app/test");

  await page.locator('input[type="file"]').first().setInputFiles(["first", "second"].map(name =>
    ({ name: name + ".txt", mimeType: "text/plain", buffer: Buffer.from(name) })));
  await page.getByText("first.txt").waitFor();
  await page.evaluate(() => window.show(""));
  await page.locator("section").waitFor({ state: "detached" });
  release();
  await page.evaluate(() => window.show("2"));
  await page.getByRole("button", { name: /^传输/ }).click();
  await page.getByText("暂无传输任务").waitFor();
  await page.evaluate(() => window.show());
  await page.getByText("暂无传输任务").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /^传输/ }).click();
  await page.waitForFunction(() => document.body.innerText.match(/已完成/g)?.length === 2);
  assert.deepEqual(posted.sort(), ["first", "second"]);

  await page.getByRole("button", { name: "本地" }).click();
  await page.getByRole("button", { name: "选择本地文件夹" }).click();
  await page.getByRole("button", { name: "断开本地目录" }).waitFor();
  await page.getByRole("button", { name: "远程" }).click();
  await page.getByRole("button", { name: /下载 README/ }).click();
  await page.waitForFunction(() => document.body.innerText.match(/已完成/g)?.length === 3);
  assert.equal(await page.evaluate(async () => {
    const file = await (await navigator.storage.getDirectory()).getFileHandle("README.md");
    return (await file.getFile()).text();
  }), "ABCDEF");
  await page.getByRole("button", { name: "远程" }).click();
  await page.getByRole("button", { name: /下载 README/ }).click();
  const replace = page.getByRole("button", { name: "覆盖" });
  await replace.waitFor();
  const prompts = [];
  page.once("dialog", async dialog => { prompts.push(dialog.message()); await dialog.dismiss(); });
  await replace.click();
  assert.match(prompts[0], /README\.md/);
  assert.equal(await replace.count(), 1, "declining keeps the conflict pending");
  page.once("dialog", dialog => dialog.accept());
  await replace.click();
  await page.waitForFunction(() => document.body.innerText.match(/已完成/g)?.length === 4);
  assert.deepEqual(errors, []);
});
