import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { text as readText } from "node:stream/consumers";
import test from "node:test";
import { chromium } from "playwright-core";
import { createJiti } from "jiti";

const root = resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const jiti = createJiti(import.meta.url, { alias: { "@": root } });
const { generateThreeTheme, parseGeneratedTheme } = await jiti.import("../../lib/three-wallpaper/generated/generate.ts");
const { packThreeRuntimeBuffers } = await jiti.import("../../lib/three-wallpaper/custom-script/runtime-pack.ts");
const { createChatCommandCatalog } = await jiti.import("../../lib/chat-command-input.ts");
const { SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE } = await jiti.import("../../lib/three-wallpaper/custom-script/sample-template.ts");

async function compile(dir) {
  const { webpack } = require("next/dist/compiled/webpack/webpack.js");
  await writeFile(join(dir,"loader.cjs"),`const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=function(s){return ts.transpileModule(s,{fileName:this.resourcePath,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText};`);
  await writeFile(join(dir,"css.cjs"),String.raw`const postcss=require(${JSON.stringify(require.resolve("postcss"))});module.exports=function(source){
    const prefix=require("node:path").basename(this.resourcePath).replace(/[^a-zA-Z]/g,"")+"_";
    const names={};const root=postcss.parse(source);
    root.walkRules(rule=>{rule.selector=rule.selector.replace(/:global\(([^)]+)\)|\.([a-zA-Z_][\w-]*)/g,(_,global,name)=>global||"."+(names[name]=prefix+name))});
    return "const s=document.createElement('style');s.textContent="+JSON.stringify(root.toString())+";document.head.append(s);export default "+JSON.stringify(names);
  }`);
  const entry = join(dir, "theme.tsx");
  await writeFile(entry, `
    import { useState, useEffect } from "react";
    import { createRoot } from "react-dom/client";
    import { createPortal } from "react-dom";
    import { I18nProvider } from "@/hooks/useI18n";
    import { useTheme } from "@/hooks/useTheme";
    import { BackgroundBootstrap } from "@/components/BackgroundBootstrap";
    import { BackgroundSettings } from "@/components/BackgroundSettings";
    import { ChatCommandCard } from "@/components/ChatCommandCard";
    import { NewSessionProjectPicker } from "@/components/NewSessionProjectPicker";
    import { parseChatInput, createChatCommandOperation } from "@/lib/chat-command-input";

    function View() {
      useTheme();
      const [record, setRecord] = useState(null);
      const [settings, setSettings] = useState(false);
      useEffect(() => {
        const onKey = e => {
          if (e.key === "F2") setSettings(open => !open);
          if (e.key === "F3") setRecord(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
      async function launch({ prompt }) {
        const response = await fetch("/fixture-command", {method: "POST", body: JSON.stringify(prompt)});
        const { catalog, theme, historical, errorMessage } = await response.json();
        const parsed = parseChatInput(prompt.message, catalog, prompt.commandInput);
        const operation = createChatCommandOperation(prompt.message, catalog, parsed);
        if (errorMessage) {
          operation.steps[0].status = "failed";
          setRecord({ commandId: prompt.id, status: "failed", operation, errorMessage });
          return;
        }
        operation.steps[0].status = "completed";
        operation.steps[0].completedAt = Date.now() - (historical ? 600_000 : 0);
        operation.result = { title: "chatCommands.themeReady", theme };
        setRecord({ commandId: prompt.id, status: "completed", operation });
      }
      return <><BackgroundBootstrap />
        <div className="workspace-main" style={{ height: "100%", width: "100%" }}>
          {record
            ? <div style={{ padding: "16px", margin: "auto", width: "min(100%, 810px)" }}>
                <ChatCommandCard record={record} actions={{
                  restore: async original => { window.restoredThemeDraft = original.operation.rawText; },
                }} />
              </div>
            : <NewSessionProjectPicker activeCwd={null} onLaunch={launch} />}
        </div>
        {settings && createPortal(<div className="settings-backdrop" style={{position:"fixed",inset:0,zIndex:10}}>
          <div style={{position:"relative",zIndex:3,padding:"24px",height:"100%",overflow:"auto",background:"var(--bg-panel)"}}>
            <BackgroundSettings />
          </div>
        </div>, document.body)}
      </>;
    }
    createRoot(document.querySelector("#root")).render(<I18nProvider><View /></I18nProvider>);
  `);
  const compiler = webpack({
    mode: "development", devtool: false, target: "web", entry,
    output: { path: dir, filename: "theme.js", publicPath: "/" },
    resolve: { extensions: [".tsx",".ts",".js"], modules: [join(root, "node_modules"), "node_modules"], alias: { "@": root } },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: join(dir, "loader.cjs") },
      { test: /\.css$/, use: join(dir, "css.cjs") },
    ] },
  });
  await new Promise((finish, reject) => compiler.run((err, stats) => compiler.close(closeError => {
    if (err || closeError) reject(err || closeError);
    else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
    else finish();
  })));
}

test("a /Theme from the new chat picker previews in isolation, installs, restores and uninstalls", { timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "piora-three-theme-"));
  const screenshots = process.env.PIORA_THEME_SCREENSHOT_DIR;
  let browser;
  try {
    const source = await readFile(join(root, "examples/three-backgrounds/aurora-fjord.js"), "utf8");
    const theme = await parseGeneratedTheme(source, "极光入湖", true);
    theme.review = { status: "limit", reviewed: 3, attempts: 2, selected: 1, viaAgent: true };
    const commands = [{ name: "Theme", source: "extension", description: "Three.js",
      sourceInfo: { path: join(root, "extensions/piora-theme.ts"), source: "piora", origin: "top-level", scope: "temporary" } }];
    const catalog = createChatCommandCatalog(commands);
    const assets = join(root, "node_modules/three/build");
    const runtime = Buffer.from(packThreeRuntimeBuffers(await readFile(join(assets, "three.core.js")), await readFile(join(assets, "three.module.js"))));
    const css = (await Promise.all(["node_modules/tailwindcss/preflight.css", "app/globals.css", "app/theme-backgrounds.css", "app/character-themes.css"].map(
      async file => (await readFile(join(root, file), "utf8")).replace(/^@(?:import|source).*$/gm, "")))).join("\n");
    await compile(dir);
    browser = await chromium.launch({
      ...(process.env.PIORA_BROWSER_EXECUTABLE ? { executablePath: process.env.PIORA_BROWSER_EXECUTABLE }
        : process.platform === "win32" ? { channel: "msedge" } : {}),
      headless: true, args: ["--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });
    const errors = [], requests = [];
    let recoveryResponses;
    const origin = "http://localhost:44321";
    page.on("pageerror", error => errors.push(error.stack || error.message));
    page.on("console", message => {
      if (message.type() === "error" && /Shader Error|WebGLProgram/.test(message.text())) errors.push(message.text());
    });
    await page.route("**/*", async route => {
      const u = new URL(route.request().url()), p = u.pathname;
      if (u.origin !== origin) { errors.push(u.origin); return route.abort(); }
      if (p === "/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <style>${css}html,body,#root{height:100%;width:100%;margin:0}body{color:var(--text);font-family:var(--ui-font-family)}#root{--chat-column-width:820px}</style>
        <body><div class="app-shell" id="root"></div><script src="/theme.js"></script></body></html>` });
      if (p.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", path: join(dir, basename(p)) });
      if (p === "/api/backgrounds/three-runtime") return route.fulfill({ contentType: "application/octet-stream", body: runtime });
      if (p === "/api/agent/commands") return route.fulfill({ json: { success: true, data: { commands, catalog } } });
      if (p === "/fixture-command") {
        const prompt = route.request().postDataJSON();
        if (recoveryResponses) {
          const ctx = {
            model: { id: "artist", provider: "fixture", maxTokens: 8192, input: ["text"] },
            sessionManager: { getSessionId: () => "test" },
            modelRegistry: { streamSimple: () => ({ result: async () => recoveryResponses.shift() }) },
          };
          try {
            const result = await generateThreeTheme(prompt.message.slice("/Theme ".length), ctx, new AbortController().signal, true);
            return route.fulfill({ json: { catalog, theme: result } });
          } catch (error) {
            return route.fulfill({ json: { catalog, errorMessage: error.message } });
          }
        }
        requests.push(prompt);
        const failed = { ...theme, source: theme.source.replace("const { THREE, canvas }", "throw new Error('bad theme'); const { THREE, canvas }") };
        return route.fulfill({ json: { catalog, theme: requests.length === 2 ? failed : theme, historical: requests.length === 3 } });
      }
      if (p === "/api/models") return route.fulfill({ json: { models: {}, modelList: [{ provider: "fixture", id: "artist", name: "Artist", isDefault: true }] } });
      if (p === "/api/chat-workspace" || p === "/api/cwd/validate") return route.fulfill({ json: { cwd: "/workspace/theme", valid: true } });
      if (p === "/api/system-prompt") return route.fulfill({ json: { templates: [], defaultTemplateId: null, selectorVisible: false } });
      if (p === "/api/settings/tool-approval") return route.fulfill({ json: { enabled: true } });
      if (p === "/api/settings/laboratory") return route.fulfill({ json: { planGoalEnabled: false } });
      if (p === "/api/tool-permissions") return route.fulfill({ json: { mode: "auto", revision: 0 } });
      if (p.startsWith("/api/")) return route.fulfill({ json: { sessions: [], success: true } });
      return route.fulfill({ status: 404 });
    });
    await page.addInitScript(() => {
      if (window.top === window) localStorage.setItem("pi-locale", "zh-CN");
    });
    const shot = async (name, target = page) => {
      if (screenshots) await target.screenshot({ path: join(screenshots, name + ".png"), animations: "disabled", caret: "hide" });
    };
    const box = page.locator("textarea").first();
    const panel = page.locator("[data-theme-result]");
    const applied = page.locator('body > iframe[data-custom-three-sandbox][data-ready="true"]');
    const settings = page.locator("[data-theme-library]");
    const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem("pi-background:v1") || "null"));
    const screenshotError = async (locator, target) => {
      try { await locator.waitFor({ state: "visible", timeout: 15_000 }); }
      catch (error) {
        await shot("theme-failure");
        throw new Error(target + " " + errors.join(", ") + " " + (await page.locator("body").innerText()).slice(0, 400), { cause: error });
      }
    };

    await page.goto(origin + "/");
    if (errors.length) throw new Error(errors.join("\n"));
    await screenshotError(box, "new session");
    // Control only provider output. Run real generation, parsing and sandbox
    // rendering before capturing the command card, including both recovery paths.
    const reply = (text, stopReason = "stop") => ({ stopReason, content: [{ type: "text", text }] });
    const timeout = { stopReason: "error", errorMessage: "Request timed out.", content: [] };
    const polar = await readFile(join(root, "examples/three-backgrounds/polar-night-fjord.js"), "utf8");
    const split = polar.indexOf("renderer.render");
    assert.ok(split > 0);
    for (const [brief, responses, note, name] of [
      ["极夜峡湾，雪幕与极光", [reply(polar.slice(0, split), "length"), reply(polar.slice(split))], /续写完成初稿/, "draft-continued"],
      ["雪山的极光倒映湖面", [timeout, reply(source)], /降低细节/, "draft-simple"],
      ["山间雪景", [reply(polar.slice(0, split), "length"), timeout], null, "draft-retry"],
    ]) {
      recoveryResponses = responses;
      const raw = "/Theme --rounds 0 " + brief;
      await box.fill(raw);
      await box.press("Enter");
      const card = page.locator("[data-command-id]");
      if (note) {
        await screenshotError(panel.locator('iframe[data-theme-preview][data-ready="true"]'), name);
        assert.match(await panel.locator("[data-theme-recovery]").innerText(), note);
        assert.equal(await panel.locator("[data-theme-review]").count(), 0);
        assert.equal(await panel.getByRole("button", { name: "安装并应用" }).isEnabled(), true);
      } else {
        await screenshotError(card.getByRole("alert"), name);
        assert.match(await card.getByRole("alert").innerText(), /超时.*10 分钟.*--simple.*--timeout 240/);
        assert.equal(await panel.count(), 0);
        await card.getByRole("button", { name: "取回编辑" }).click();
        await page.waitForFunction(value => window.restoredThemeDraft === value, raw);
      }
      assert.equal(recoveryResponses.length, 0);
      await shot(name, card);
      await page.keyboard.press("F3");
      await screenshotError(box, "new session after " + name);
    }
    recoveryResponses = undefined;
    await box.fill("/the");
    const item = page.getByRole("option", { name: /\/Theme/ });
    await screenshotError(item, "slash menu");
    await shot("command-menu");
    await item.click();
    assert.equal(await box.inputValue(), "/Theme ");
    const prompt = "/Theme 极光掠过雪山，湖面映出星光，点击泛起涟漪";
    await box.fill(prompt);
    await box.press("Enter");
    await screenshotError(panel.locator('iframe[data-theme-preview][data-ready="true"]'), "theme preview");
    assert.equal(await panel.locator("[data-theme-review]").innerText(), "视觉代理看图 3 次 · 尝试优化 2 轮 · 采用第 1 轮 · 已达优化上限");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].message, prompt);
    assert.equal(requests[0].commandInput.commandKey, catalog.commands.find(c => c.name === "Theme").key);
    assert.equal(requests[0].commandInput.catalogRevision, catalog.revision);
    assert.equal(await panel.locator("iframe").getAttribute("sandbox"), "allow-scripts");
    assert.equal(await applied.count(), 0);
    assert.notEqual((await preference())?.source, "generated");
    await shot("theme-card", page.locator("[data-command-id]"));
    await page.setViewportSize({ width: 380, height: 780 });
    await shot("theme-narrow", page.locator("[data-command-id]"));
    assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    const buttonBox = await panel.getByRole("button", { name: "安装并应用" }).boundingBox();
    assert.ok(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= 380);
    await page.setViewportSize({ width: 1440, height: 900 });
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      panel.getByRole("button", { name: "导出 JS" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "极光入湖.js");
    assert.equal(await readText(await download.createReadStream()), source.trim());
    await panel.getByRole("button", { name: "暂停预览" }).click();
    await panel.locator("iframe").waitFor({ state: "detached" });
    assert.equal(await panel.getByRole("button", { name: "动态预览" }).count(), 1);
    await panel.getByRole("button", { name: "安装并应用" }).click();
    await screenshotError(applied, "active wallpaper");
    assert.equal((await preference()).source, "generated");
    assert.match((await preference()).presetId, /^theme-[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(await preference()).includes("createEffect"));
    await panel.getByText("已应用", { exact: true }).waitFor();
    assert.equal(await panel.locator("iframe").count(), 0);

    await page.reload();
    await screenshotError(applied, "after reload");
    await box.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    const composer = await page.locator('[data-composer-variant="launcher"]').boundingBox();
    assert.ok(composer.y > 540 && composer.y + composer.height < 900);
    await shot("theme-applied");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await applied.waitFor({ state: "detached" });
    assert.match(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage), /blob:/);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await screenshotError(applied, "after motion restore");
    await page.keyboard.press("F2");
    const row = settings.locator("[data-theme-item]");
    await screenshotError(row, "theme library");
    await shot("theme-library", settings);
    const motion = page.getByRole("checkbox", { name: "播放主题动画" });
    await motion.uncheck();
    await page.locator("iframe[data-custom-three-sandbox]").waitFor({ state: "detached" });
    assert.equal((await preference()).motionEnabled, false);
    await motion.check();
    await screenshotError(page.locator('.settings-backdrop > iframe[data-ready="true"]'), "motion switch on");
    assert.equal(await row.count(), 1);
    await row.getByRole("button", { name: "恢复原外观" }).click();
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-app-background-source"));
    await row.getByRole("button", { name: "应用", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "generated");
    await page.keyboard.press("F2");
    await screenshotError(applied, "after re-applying");
    const original = await preference();

    await box.fill("/theme 失败场景");
    await box.press("Enter");
    await screenshotError(panel.getByRole("alert"), "worker error");
    assert.match(await panel.getByRole("alert").innerText(), /bad theme/);
    assert.ok(await panel.getByRole("button", { name: "安装并应用" }).isDisabled());
    await panel.getByRole("button", { name: "修改提示词" }).click();
    assert.equal(await page.evaluate(() => window.restoredThemeDraft), "/theme 失败场景");
    assert.equal(requests.length, 2);
    assert.deepEqual(await preference(), original);
    await page.keyboard.press("F2");
    await row.getByRole("button", { name: "移除", exact: true }).click();
    await row.getByRole("button", { name: "确认移除" }).click();
    await row.waitFor({ state: "detached" });
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-app-background-source"));
    await page.reload();
    await box.waitFor();
    assert.equal((await preference()).source, "none");
    assert.equal(await applied.count(), 0);
    // A local wallpaper and an imported script occupy two separate stores.
    // Installing from the history must preserve both, including across reload.
    await page.keyboard.press("F2");
    const upload = page.locator('input[type="file"][accept*="image/"]');
    const customScript = page.locator("[data-custom-three-settings]");
    await upload.setInputFiles(join(root, "public/themes/character-backgrounds/chuhua-whale.webp"));
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "custom");
    await customScript.locator('input[type="file"]').setInputFiles({
      name: "my-overlay.js", mimeType: "text/javascript", buffer: Buffer.from(SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE),
    });
    await customScript.getByText("my-overlay.js", { exact: true }).waitFor();
    const manualEnabled = customScript.getByRole("checkbox");
    assert.equal(await manualEnabled.isChecked(), false);
    // The controlled checkbox updates only after the IndexedDB transaction.
    await manualEnabled.click();
    await customScript.getByRole("checkbox", { checked: true }).waitFor();
    await screenshotError(page.locator('.settings-backdrop > iframe[data-ready="true"]'), "imported script on");
    const beforeInstall = await preference();
    await page.keyboard.press("F2");
    await screenshotError(applied, "manual overlay");
    await box.fill("/Theme 恢复的命令");
    await box.press("Enter");
    await panel.getByRole("button", { name: "动态预览" }).waitFor();
    assert.equal(await panel.locator("iframe").count(), 0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await panel.getByRole("button", { name: "安装并应用" }).click();
    await screenshotError(panel.getByText("已应用", { exact: true }), "one click from history");
    await panel.getByText(/系统的减少动态效果/).waitFor();
    await panel.locator("iframe").waitFor({ state: "detached" });
    assert.equal((await preference()).source, "generated");
    assert.equal(await applied.count(), 0);
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "generated");
    await page.keyboard.press("F2");
    await screenshotError(row, "reloaded theme under reduced motion");
    assert.equal(await row.count(), 1);
    await customScript.getByText(/已暂停手动导入/).waitFor();
    await row.getByRole("button", { name: "恢复原外观" }).click();
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "custom");
    assert.deepEqual(await preference(), beforeInstall);
    await page.locator('[data-background-choice="custom"][aria-checked="true"]').getByText(/chuhua-whale.webp/).waitFor();
    assert.equal(await customScript.locator("[data-custom-three-name]").innerText(), "my-overlay.js");
    assert.equal(await manualEnabled.isChecked(), true);
    await page.keyboard.press("F2");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await screenshotError(applied, "original custom wallpaper and imported overlay restored");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(resolve(dir, ".."), resolve(tmpdir()));
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});
