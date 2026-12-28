import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("skill settings browse partial sources, ignore old searches, install globally and manage sources in both languages", { timeout: 180000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-skills-browser-"));
  let browser;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    await writeFile(path.join(root, "entry.tsx"), `import React from "react";import {createRoot} from "react-dom/client";import {SkillsConfig} from "@/components/SkillsConfig";import {I18nProvider,useI18n} from "@/hooks/useI18n";function App(){const {setLocale}=useI18n();window.setLocale=setLocale;return <SkillsConfig cwd="" onClose={()=>{}} embedded/>}createRoot(document.getElementById("root")).render(<I18nProvider><App/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "components/skills/Skills.module.css"), "utf8"));
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 } });
    const errors = [], installs = [], sourceWrites = [], searches = [];
    page.on("pageerror", error => errors.push(error.message));
    const sources = [
      { id: "skills-sh", name: "skills.sh", kind: "skills-sh", url: "https://skills.sh", builtin: true, enabled: true },
      { id: "clawhub", name: "ClawHub", kind: "clawhub", url: "https://clawhub.ai", builtin: true, enabled: true },
      { id: "skillhub", name: "腾讯 SkillHub", kind: "skillhub", url: "https://api.skillhub.cn", builtin: true, enabled: false },
    ];
    const skill = { sourceId: "clawhub", id: "@alice/demo", name: "Demo", description: "A reusable skill with complete reference files.", publisher: "alice", version: "1.0.0", url: "https://clawhub.ai/alice/demo" };
    let installed = false;
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.route("http://skills.test/**", async route => {
      const url = new URL(route.request().url()), data = route.request().postDataJSON();
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      if (url.pathname === "/api/skills/sources") {
        if (data) { sourceWrites.push(data); if (data.action !== "test") sources.push({ ...data, id: "custom", hasCredential: Boolean(data.credential), credential: undefined }); }
        return route.fulfill({ json: { sources, success: true } });
      }
      if (url.pathname === "/api/skills") return route.fulfill({ json: { skills: installed ? [{ name: "demo", description: skill.description, filePath: "/home/agent/skills/demo/SKILL.md", disableModelInvocation: false, sourceInfo: { scope: "user" }, install: { sourceId: "clawhub", skillId: skill.id, scope: "global", source: "ClawHub", package: "piora:id", versionHash: "1.0.0" } }] : [], projectResourcesLoaded: false } });
      if (url.pathname === "/api/skills/search") {
        searches.push(data);
        if (data.query === "old") await new Promise(r => setTimeout(r, 300));
        const items = data.sourceId === "clawhub" ? [{ ...skill, name: data.query || skill.name, id: data.cursor ? "@alice/second" : skill.id }] : [];
        if (data.sourceId === "clawhub" && data.query === "catalog") items.push(
          { ...skill, id: "lint", name: "Lint", category: "编码", calls: 12 },
          { ...skill, id: "docs", name: "Docs", category: "文档", calls: 23 },
        );
        const result = { sourceId: data.sourceId, state: data.sourceId === "skills-sh" ? "error" : data.sourceId === "skillhub" ? "auth-required" : "ready", items, nextCursor: data.cursor ? undefined : "next", fetchedAt: new Date().toISOString(), error: data.sourceId === "skills-sh" ? "offline" : undefined };
        try { await route.fulfill({ json: { pages: [result] } }); } catch { /* aborted old query */ } return;
      }
      if (url.pathname === "/api/skills/detail") {
        if (data.skillId === "@alice/second") return route.fulfill({ status: 400, json: { code: "size", error: "Response too large" } });
        return route.fulfill({ json: { detail: { ...skill, readme: "---\nname: demo\ndescription: Demo\n---\n# Demo\nUse the reference files.", files: ["SKILL.md", "references/a.txt"], requirements: "Python 3" } } });
      }
      if (url.pathname === "/api/skills/install") { installs.push(data); installed = true; return route.fulfill({ json: { success: true } }); }
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>:root{--bg:#111318;--bg-panel:#191c23;--bg-hover:#252a34;--bg-selected:#233344;--border:#343943;--text:#e7e9ed;--text-muted:#a1a8b4;--accent:#7db6f6;--text-xs:12px;--text-sm:13px;--text-md:15px;--text-lg:21px;--font-mono:monospace}*{box-sizing:border-box}body{margin:0;font:14px system-ui}#root{height:100vh}${css}</style><div id="root"></div><script src="/bundle.js"></script>` });
      return route.fulfill({ json: {} });
    });
    await page.goto("http://skills.test/");
    await page.getByRole("button", { name: /Demo A reusable/ }).waitFor();
    assert.match(await page.getByRole("region", { name: "skills.sh", exact: true }).textContent(), /连接失败/);
    await page.getByRole("region", { name: "腾讯 SkillHub", exact: true }).getByRole("button", { name: "需要配置凭据" }).click();
    assert.equal(await page.getByRole("tab", { name: "来源管理" }).getAttribute("aria-selected"), "true");
    assert.equal(await page.getByLabel("名称", { exact: true }).inputValue(), "腾讯 SkillHub");
    assert.equal(await page.getByLabel("来源类型").inputValue(), "skillhub");
    assert.equal(await page.getByLabel("仓库或服务地址").isDisabled(), true);
    await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "password");
    await page.getByLabel("API Key / Bearer Token", { exact: true }).fill("unsaved-key");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(sourceWrites.length, 0);
    const sourceCard = page.getByRole("region", { name: "ClawHub", exact: true });
    const controls = await sourceCard.locator(".sourceActions button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
    assert.equal(controls.length, 4);
    assert.ok(Math.max(...controls) - Math.min(...controls) < 5);
    await sourceCard.getByRole("button", { name: "更多操作" }).click();
    const restore = sourceCard.getByRole("button", { name: "恢复默认" });
    await restore.waitFor();
    await page.keyboard.press("Escape");
    await restore.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "发现", exact: true }).click();
    await page.getByRole("tab", { name: "来源管理" }).click();
    assert.equal(await page.getByLabel("API Key / Bearer Token", { exact: true }).count(), 0);
    await page.getByRole("tab", { name: "发现", exact: true }).click();
    await page.getByRole("region", { name: "skills.sh", exact: true }).getByRole("button", { name: "配置", exact: true }).click();
    assert.equal(await page.getByLabel("名称", { exact: true }).inputValue(), "skills.sh");
    await page.getByRole("tab", { name: "发现", exact: true }).click();
    await page.getByRole("button", { name: /Demo A reusable/ }).waitFor();
    await page.getByRole("textbox", { name: "搜索技能" }).fill("catalog");
    await page.getByRole("button", { name: "搜索技能", exact: true }).click();
    await page.getByLabel("已加载技能排序").selectOption({ label: "按调用次数排序" });
    assert.equal(await page.locator(".catalogTitle strong").first().textContent(), "Docs");
    await page.getByLabel("全部分类").selectOption({ label: "编码" });
    assert.deepEqual(await page.locator(".catalogTitle strong").allTextContents(), ["Lint"]);
    const cardBox = await page.locator(".cardButton").boundingBox();
    assert.ok(cardBox.height >= 80 && cardBox.height < 150);
    await page.getByRole("button", { name: "清空", exact: true }).click();
    await page.getByRole("button", { name: /Demo A reusable/ }).waitFor();
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/search") && response.request().postDataJSON().refresh === true),
      page.getByRole("button", { name: "刷新", exact: true }).click(),
    ]);
    assert.ok(searches.some(search => search.refresh === true));
    await page.getByRole("textbox", { name: "搜索技能" }).fill("old"); await page.getByRole("button", { name: "搜索技能", exact: true }).click();
    await page.getByRole("textbox", { name: "搜索技能" }).fill("new"); await page.getByRole("button", { name: "搜索技能", exact: true }).click();
    await page.getByRole("button", { name: /new A reusable/ }).waitFor();
    await page.waitForTimeout(350); assert.equal(await page.getByRole("button", { name: /old A reusable/ }).count(), 0);
    assert.ok(searches.filter(search => search.query === "new").every(search => search.refresh === false));
    // Clearing the search box immediately restores the full catalog without clicking Search again.
    await page.getByRole("textbox", { name: "搜索技能" }).fill("");
    await page.getByRole("button", { name: /Demo A reusable/ }).waitFor();
    await page.getByRole("textbox", { name: "搜索技能" }).fill("new"); await page.getByRole("button", { name: "搜索技能", exact: true }).click();
    await page.getByRole("button", { name: /new A reusable/ }).waitFor();
    const clear = page.getByRole("button", { name: "清空", exact: true });
    const evidenceDirectory = process.env.PIORA_SKILLS_SCREENSHOT_DIR;
    if (evidenceDirectory) {
      await mkdir(evidenceDirectory, { recursive: true });
      await page.screenshot({ path: path.join(evidenceDirectory, "593-search.png"), animations: "disabled" });
    }
    await clear.click();
    await page.getByRole("button", { name: /Demo A reusable/ }).waitFor();
    if (evidenceDirectory) await page.screenshot({ path: path.join(evidenceDirectory, "593-cleared.png"), animations: "disabled" });
    await page.getByRole("textbox", { name: "搜索技能" }).fill("new"); await page.getByRole("button", { name: "搜索技能", exact: true }).click();
    await page.getByRole("button", { name: /new A reusable/ }).waitFor();
    const group = page.getByRole("region", { name: "ClawHub", exact: true });
    await group.getByRole("button", { name: "加载更多" }).click(); await page.waitForFunction(() => document.querySelectorAll('section[aria-label="ClawHub"] strong').length === 2);
    await page.getByRole("button", { name: /new A reusable/ }).last().click();
    await page.getByRole("alert").getByText(/技能说明超出预览大小限制/).waitFor();
    assert.equal(await page.getByText("发布者: alice", { exact: true }).isVisible(), true);
    assert.equal(await page.getByRole("link", { name: "原始页面" }).getAttribute("href"), skill.url);
    assert.equal(await page.getByRole("button", { name: "安装技能" }).count(), 0);
    await page.evaluate(() => window.setLocale("en"));
    await page.getByRole("alert").getByText(/exceeds the preview size limit/).waitFor();
    await page.evaluate(() => window.setLocale("zh-CN"));
    await page.getByRole("button", { name: "发现", exact: true }).click();
    if (process.env.PIORA_SKILLS_SCREENSHOT_DIR) { await mkdir(process.env.PIORA_SKILLS_SCREENSHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.PIORA_SKILLS_SCREENSHOT_DIR, "skills-discover.png") }); }
    await page.getByRole("button", { name: /new A reusable/ }).first().click();
    await page.getByRole("button", { name: "安装技能" }).waitFor();
    assert.equal(await page.getByRole("option", { name: "当前项目" }).isDisabled(), true);
    await page.getByRole("button", { name: "安装技能" }).click(); await page.getByText(/已有会话请在空闲后执行/).waitFor();
    assert.equal(installs[0].scope, "global"); assert.equal(installs[0].version, "1.0.0");
    await page.getByRole("tab", { name: "已安装", exact: true }).click(); await page.getByRole("heading", { name: "demo", exact: true }).waitFor();
    await page.getByRole("tab", { name: "发现", exact: true }).click(); await page.getByRole("button", { name: "添加来源" }).click();
    assert.equal(await page.getByLabel("名称", { exact: true }).inputValue(), "");
    assert.equal(await page.getByLabel("来源类型").isDisabled(), false);
    await page.getByLabel("名称", { exact: true }).fill("Team Hub"); await page.getByLabel("来源类型").selectOption("skillhub"); await page.getByLabel("仓库或服务地址").fill("https://team.example"); await page.getByLabel("API Key / Bearer Token", { exact: true }).fill("secret-input");
    await page.getByRole("button", { name: "保存", exact: true }).click(); await page.getByRole("heading", { name: "Team Hub" }).waitFor();
    assert.equal(sourceWrites.at(-1).kind, "skillhub"); assert.equal(sourceWrites.at(-1).credential, "secret-input");
    assert.equal(await page.getByText("secret-input", { exact: true }).count(), 0);
    await page.evaluate(() => window.setLocale("en")); await page.getByRole("tab", { name: "Sources", exact: true }).waitFor();
    await page.getByRole("tab", { name: "Discover", exact: true }).click();
    await page.getByRole("region", { name: "腾讯 SkillHub", exact: true }).getByRole("button", { name: "Configure credentials", exact: true }).click();
    assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "腾讯 SkillHub");
    assert.equal(await page.getByLabel("API key / bearer token", { exact: true }).inputValue(), "");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 820 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    if (process.env.PIORA_SKILLS_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.PIORA_SKILLS_SCREENSHOT_DIR, "skills-sources-mobile.png") });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await rm(root, { recursive: true, force: true }); }
});

test("installed skills check updates, update all, reload session, and discover switches to update/reinstall without 409", { timeout: 180000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-skills-update-browser-"));
  let browser;
  try {
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    await writeFile(path.join(root, "entry.tsx"), `import React from "react";import {createRoot} from "react-dom/client";import {SkillsConfig} from "@/components/SkillsConfig";import {I18nProvider} from "@/hooks/useI18n";import {ConfirmationHost} from "@/components/ConfirmDialog";createRoot(document.getElementById("root")).render(<I18nProvider><SkillsConfig cwd="" sessionId="sess-1" onClose={()=>{}} embedded/><ConfirmationHost/></I18nProvider>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
      + await readFile(path.join(repo, "components/skills/Skills.module.css"), "utf8")
      + await readFile(path.join(repo, "components/ConfirmDialog.module.css"), "utf8");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 } });
    const errors = [], installCalls = [], updateCalls = [], agentCommands = [];
    page.on("pageerror", error => errors.push(error.message));
    const sources = [
      { id: "clawhub", name: "ClawHub", kind: "clawhub", url: "https://clawhub.ai", builtin: true, enabled: true },
    ];
    let currentVersion = "1.0.0";
    let failModifiedOnce = false;
    let localModified = false;
    const localHash = "a".repeat(64);
    const remoteSkill = { sourceId: "clawhub", id: "@alice/demo", name: "demo", description: "Demo skill", publisher: "alice", version: "2.0.0", url: "https://clawhub.ai/alice/demo" };
    const conflictSkill = { sourceId: "clawhub", id: "@alice/local-only", name: "local-only", description: "Local collision", publisher: "alice", version: "1.0.0", url: "https://clawhub.ai/alice/local-only" };
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.route("http://skills.test/**", async route => {
      const url = new URL(route.request().url()), data = route.request().postDataJSON();
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      if (url.pathname === "/api/skills/sources") return route.fulfill({ json: { sources, success: true } });
      if (url.pathname === "/api/skills") {
        const installInfo = { name: "demo", sourceId: "clawhub", skillId: "@alice/demo", scope: "global", source: "ClawHub", sourceType: "piora", package: "piora:inst-1", installId: "inst-1", versionHash: currentVersion, canCheckForUpdates: true };
        return route.fulfill({
          json: {
            skills: [
              { name: "demo", description: "Demo skill", filePath: "/home/agent/skills/demo/SKILL.md", disableModelInvocation: false, sourceInfo: { scope: "user" }, install: installInfo },
              { name: "local-only", description: "Manual local skill", filePath: "/home/agent/skills/local-only/SKILL.md", disableModelInvocation: false, sourceInfo: { scope: "user" } },
            ],
            managedInstalls: [installInfo],
            projectResourcesLoaded: false,
          },
        });
      }
      if (url.pathname === "/api/skills/search") {
        return route.fulfill({ json: { pages: [{ sourceId: "clawhub", state: "ready", items: [remoteSkill, conflictSkill], fetchedAt: new Date().toISOString() }] } });
      }
      if (url.pathname === "/api/skills/detail") {
        const picked = data.skillId === conflictSkill.id ? conflictSkill : remoteSkill;
        return route.fulfill({ json: { detail: { ...picked, readme: "# Skill", files: ["SKILL.md"] } } });
      }
      if (url.pathname === "/api/skills/check") {
        const state = currentVersion === "2.0.0" ? "up-to-date" : "update-available";
        return route.fulfill({ json: { updates: [{ package: "piora:inst-1", scope: "global", state, currentVersion, latestVersion: "2.0.0", localModified }] } });
      }
      if (url.pathname === "/api/skills/install") {
        installCalls.push(data);
        return route.fulfill({ status: 409, json: { code: "conflict", error: "Already exists" } });
      }
      if (url.pathname === "/api/skills/update") {
        updateCalls.push(data);
        if (localModified && data.overwriteLocalHash !== localHash) {
          return route.fulfill({ status: 409, json: { code: "modified", localHash, error: "Local files modified" } });
        }
        localModified = false;
        if (failModifiedOnce) {
          failModifiedOnce = false;
          return route.fulfill({ status: 409, json: { code: "modified", error: "Local files modified" } });
        }
        currentVersion = "2.0.0";
        return route.fulfill({ json: { success: true } });
      }
      if (url.pathname === "/api/agent/sess-1") {
        agentCommands.push(data);
        return route.fulfill({ json: { success: true, data: { success: true } } });
      }
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>:root{--bg:#111318;--bg-panel:#191c23;--bg-hover:#252a34;--bg-selected:#233344;--border:#343943;--text:#e7e9ed;--text-muted:#a1a8b4;--accent:#7db6f6;--text-xs:12px;--text-sm:13px;--text-md:15px;--text-lg:21px;--font-mono:monospace}*{box-sizing:border-box}body{margin:0;font:14px system-ui}#root{height:100vh}${css}</style><div id="root"></div><script src="/bundle.js"></script>` });
      return route.fulfill({ json: {} });
    });

    await page.goto("http://skills.test/");
    // Discover card shows "有可用更新" for demo (1.0.0 -> 2.0.0)
    const demoCard = page.getByRole("button", { name: /demo Demo skill/ });
    await demoCard.waitFor();
    assert.match(await demoCard.textContent(), /有可用更新/);

    // Local manual skill conflict shows clear guidance and disables install button
    await page.getByRole("button", { name: /local-only Local collision/ }).click();
    await page.getByText(/当前作用范围已存在本地手动安装的同名技能/).waitFor();
    assert.equal(await page.getByRole("button", { name: "已安装", exact: true }).isDisabled(), true);
    await page.getByRole("button", { name: "发现", exact: true }).click();

    // Open demo detail: primary action is "更新" (not "安装技能") and does not hit /install 409
    await demoCard.click();
    await page.getByRole("button", { name: "更新", exact: true }).waitFor();
    failModifiedOnce = true;
    await page.getByRole("button", { name: "更新", exact: true }).click();
    await page.getByRole("alert").getByText(/本地技能文件已被修改/).waitFor();
    assert.equal(installCalls.length, 0);

    // Retry update -> succeeds, button switches to "重新安装"
    await page.getByRole("button", { name: "更新", exact: true }).click();
    await page.getByRole("button", { name: "重新安装", exact: true }).waitFor();
    assert.equal(updateCalls.length, 2);
    assert.equal(installCalls.length, 0);

    localModified = true;
    await page.getByRole("button", { name: "重新安装", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "覆盖本地技能文件？" });
    await confirm.waitFor();
    assert.match(await confirm.textContent(), /ClawHub.*demo.*全局.*新增文件/);
    await confirm.getByRole("button", { name: "保留本地文件" }).click();
    await confirm.waitFor({ state: "detached" });
    assert.equal(updateCalls.length, 3);
    assert.equal(updateCalls.at(-1).overwriteLocalHash, undefined);
    assert.ok(localModified);

    localModified = false;
    // Reset version to 1.0.0 to exercise Installed tab Check Updates + Update All + Reload Session
    currentVersion = "1.0.0";
    await page.getByRole("tab", { name: "已安装", exact: true }).click();
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText("1.0.0", { exact: true }).waitFor();
    await page.getByRole("button", { name: "检查更新", exact: true }).first().click();
    await page.getByText("1.0.0 → 2.0.0").waitFor();
    await page.getByRole("button", { name: "一键更新全部 (1)", exact: true }).click();
    await page.getByText("2.0.0", { exact: true }).waitFor();
    await page.getByRole("button", { name: "重新加载当前会话", exact: true }).click();
    await page.getByText(/当前会话已重新加载最新技能/).waitFor();
    assert.deepEqual(agentCommands, [{ type: "reload" }]);
    assert.ok(updateCalls.every(call => !call.overwriteLocalHash));
    currentVersion = "1.0.0";
    localModified = true;
    await page.getByRole("button", { name: "刷新", exact: true }).click();
    await page.getByText("1.0.0", { exact: true }).waitFor();
    await page.getByRole("button", { name: "检查更新", exact: true }).first().click();
    const overwrite = page.getByRole("button", { name: "强制覆盖", exact: true });
    await overwrite.waitFor();
    assert.equal(await page.getByRole("button", { name: /一键更新全部/ }).count(), 0);
    const capture = process.env.PIORA_ISSUE_SCREENSHOTS;
    if (capture) await overwrite.locator("xpath=ancestor::section[1]").screenshot({
      path: path.join(capture, "904-modified.png"), animations: "disabled",
    });
    await overwrite.click();
    await confirm.waitFor();
    assert.equal(updateCalls.at(-1).overwriteLocalHash, undefined);
    if (capture) await confirm.screenshot({ path: path.join(capture, "904-confirm.png"), animations: "disabled" });
    await confirm.getByRole("button", { name: "强制覆盖" }).click();
    await page.getByText("2.0.0", { exact: true }).waitFor();
    assert.equal(updateCalls.at(-1).overwriteLocalHash, localHash);
    assert.equal(updateCalls.at(-1).installId, "inst-1");
    assert.equal(updateCalls.at(-1).scope, "global");
    assert.equal(localModified, false);
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await rm(root, { recursive: true, force: true }); }
});
