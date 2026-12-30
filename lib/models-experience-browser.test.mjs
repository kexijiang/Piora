import assert from "node:assert/strict";
import sharp from "sharp";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

const fixtureUrl = "http://model-experience.test/";

async function createModelsBrowserFixture(t, source) {
  const root = await mkdtemp(path.join(tmpdir(), "piora-model-experience-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.match(path.basename(root), /^piora-model-experience-/);
    await rm(root, { recursive: true, force: true });
  });
    await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), `module.exports=function(s){const prefix=require('path').basename(this.resourcePath).replace(/[^a-zA-Z]/g,'')+'__';const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+prefix+n);return 'const sheet=document.createElement("style");sheet.textContent='+JSON.stringify(css)+';document.head.appendChild(sheet);export default '+JSON.stringify(names)}`);
    await writeFile(path.join(root, "entry.tsx"), source);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    browser = await chromium.launch({ ...(process.platform === "win32" ? { channel: "msedge" } : {}), headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => { if (!localStorage.getItem("pi-locale")) localStorage.setItem("pi-locale", "zh-CN"); });
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    const css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "") + await readFile(path.join(repo, "app/theme-backgrounds.css"), "utf8");
    await page.route(`${fixtureUrl}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      return route.fulfill({ contentType: "text/html", body: `<html><meta charset="utf-8"><style>*{box-sizing:border-box}html,body,#root,.settings-backdrop{height:100%;margin:0}.settings-backdrop{position:fixed;inset:0;z-index:3000}${css}</style><div class="settings-backdrop"><div id="root" class="settings-dialog settings-embedded-section"></div></div><script src="/bundle.js"></script></html>` });
    });
    return { page, errors };
}

test("computer vision probe is opt-in, uses the selected model and reports only verified outcomes", { timeout: 90000 }, async t => {
  const { page, errors } = await createModelsBrowserFixture(t, `
    import React from "react"; import { createRoot } from "react-dom/client";
    import { I18nProvider } from "@/hooks/useI18n";
    import { ComputerVisionProbe } from "@/components/models-config/ComputerVisionProbe";
    const root = createRoot(document.getElementById("root"));
    window.renderProbe = (custom = false, imageEnabled = false, baseUrl = "https://fixture.test", name = "") => {
      const draft = custom ? { provider: { api: "openai-completions", baseUrl }, model: { id: "deepseek-flash", name } } : {};
      root.render(<I18nProvider><ComputerVisionProbe providerName="deepseek" modelId="deepseek-flash" imageEnabled={imageEnabled} {...draft} /></I18nProvider>);
    };
    window.renderProbe();`);
  const requests = [];
  let resume;
  const pending = new Promise(resolve => { resume = resolve; });
  await page.route(`${fixtureUrl}api/**`, async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 3) await pending;
    await route.fulfill({ json: requests.length === 1
      ? { ok: false, stage: "readback", error: "readback", transport: "native", latencyMs: 25 }
      : { ok: true, stage: "complete", transport: "native", latencyMs: 123 } });
  });
  await page.goto(fixtureUrl);
  const button = name => page.getByRole("button", { name, exact: true });
  await button("测试电脑视觉").click();
  await page.getByText(/只使用合成图片/).waitFor();
  await button("取消测试").click();
  assert.equal(requests.length, 0);
  await button("测试电脑视觉").click();
  await button("开始测试").click();
  await page.getByText(/工具回图后的定位未命中/).waitFor();
  await button("测试电脑视觉").click();
  await button("开始测试").click();
  await page.getByText(/已通过合成图定位、工具调用和回图定位 · 原生工具回图 · 123 ms/).waitFor();
  await page.getByText(/请勾选.*设置会自动保存/).waitFor();
  assert.deepEqual(requests, Array(2).fill({ providerName: "deepseek", modelId: "deepseek-flash", computerVisionProbe: true }));
  await page.evaluate(() => window.renderProbe(true));
  await page.getByText(/设置会自动保存/).waitFor({ state: "hidden" });
  await button("测试电脑视觉").click();
  const sent = page.waitForRequest("**/api/models-config/test");
  await button("开始测试").click();
  await sent;
  await page.evaluate(() => window.renderProbe(true, false, "https://fixture.test", "Updated label"));
  await page.getByText(/正在测试定位/).waitFor();
  resume();
  await page.getByText(/请勾选.*并保存/).waitFor();
  assert.equal(requests[2].provider.baseUrl, "https://fixture.test");
  await page.evaluate(() => window.renderProbe(true, true));
  await page.getByText(/请勾选/).waitFor({ state: "hidden" });
  assert.match(await page.getByRole("status").innerText(), /通过合成图/);
  await page.evaluate(() => window.renderProbe(true, true, "https://another.test"));
  await page.getByRole("status").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
});

test("provider panel detects endpoint models, requests only missing limits and preserves configuration", { timeout: 120000 }, async (t) => {
    const { page, errors } = await createModelsBrowserFixture(t, `import React from 'react';import{createRoot}from'react-dom/client';import{I18nProvider}from'@/hooks/useI18n';import{ModelsExperience}from'@/components/ModelsExperience';import{ConfirmationHost}from'@/components/ConfirmDialog';window.changes=Number(sessionStorage.getItem('changes'))||0;createRoot(document.getElementById('root')).render(<I18nProvider><ModelsExperience cwd="/missing-project" embedded onClose={()=>{}} onModelsChanged={()=>{window.changes++;sessionStorage.setItem("changes",String(window.changes))}}/><ConfirmationHost/></I18nProvider>);`);
    let config = { extra: "keep", providers: { legacy: { api: "openai-completions", baseUrl: "https://old.test/v1", models: [{ id: "old", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, compat: { store: false } }, { id: "equal-old", contextWindow: 300000, maxTokens: 300000 }] } } };
    const initialLegacy = structuredClone(config.providers.legacy);
    let providerOrder = [], failOrder = false;
    const limitProbes = [], visionProbes = [];
    let acceptImages = false, holdVision;
    const orderWrites = [];
    const providerNames = {}, nameWrites = [];
    let failRename = false;
    let holdScope = null, holdRename = null;
    let scope = { models: [{ id: "unconfigured", provider: "anthropic", enabled: true }, { id: "old", provider: "legacy", enabled: true }, { id: "fixture-model", provider: "fixture", enabled: true }], warnings: [], enabledPatterns: null, projectOverride: false, enabledCount: 0, totalCount: 0, configuredDefault: null, effectiveDefault: { provider: "legacy", modelId: "old" } };
    let failDefault = false;
    const catalogs = []; let tests = 0; let failSave = false; const savedBodies = []; let failDiscovery = false; let manyModels = false; let failRestore = false; let configured = false;
    await page.route(`${fixtureUrl}api/**`, async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.pathname === "/api/models-config") {
        if (request.method() === "PUT") { if (failSave) return route.fulfill({ status: 500, json: { error: "Save unavailable" } }); config = request.postDataJSON(); savedBodies.push(structuredClone(config)); return route.fulfill({ json: { success: true } }); }
        return route.fulfill({ json: config });
      }
      if (url.pathname === "/api/models/provider-names") {
        if (request.method() === "PATCH") {
          const { provider, name } = request.postDataJSON();
          if (holdRename) await holdRename;
          if (failRename) return route.fulfill({ status: 500, json: { error: "Name unavailable" } });
          providerNames[provider] = name;
          nameWrites.push({ provider, name });
          return route.fulfill({ json: { name } });
        }
        return route.fulfill({ json: { names: providerNames } });
      }
      if (url.pathname === "/api/models/provider-order") {
        if (request.method() === "PUT") {
          if (failOrder) return route.fulfill({ status: 500, json: { error: "Order unavailable" } });
          providerOrder = request.postDataJSON().providers;
          orderWrites.push([...providerOrder]);
          const available = scope.models.filter(model => model.enabled);
          const pinned = scope.configuredDefault && available.find(model => model.provider === scope.configuredDefault.provider && model.id === scope.configuredDefault.modelId);
          const first = pinned ?? providerOrder.flatMap(provider => available.filter(model => model.provider === provider))[0];
          scope.effectiveDefault = first ? { provider: first.provider, modelId: first.id } : null;
        }
        return route.fulfill({ json: { providers: providerOrder } });
      }
      if (url.pathname === "/api/models/scope") {
        if (request.method() === "GET") { assert.equal(url.searchParams.get("scope"), "global"); assert.equal(url.searchParams.has("cwd"), false); }
        if (request.method() === "GET" && holdScope) await holdScope;
        if (request.method() === "PATCH") {
          const body = request.postDataJSON();
          assert.equal(body.scope, "global");
          assert.equal(body.cwd, undefined);
          if (body.action === "restore" && failRestore) return route.fulfill({ status: 409, json: { error: "project scope override" } });
          if (body.action === "set-default") {
            if (failDefault) return route.fulfill({ status: 500, json: { error: "Default unavailable" } });
            scope.effectiveDefault = scope.configuredDefault = { provider: body.provider, modelId: body.id };
          }
          else if (body.action === "remove-provider") scope.removedProviders = [...new Set([...(scope.removedProviders ?? []), body.provider])];
          else if (body.action === "restore-removed-provider") scope.removedProviders = (scope.removedProviders ?? []).filter(id => id !== body.provider);
          else if (body.action === "restore") { const m = config.providers[body.provider].models.find(m => m.id === body.id); scope.models.push({ id: m.id, name: m.name ?? m.id, provider: body.provider, enabled: true }); }
        }
        return route.fulfill({ json: scope });
      }
      if (url.pathname === "/api/models-config/discover") return failDiscovery ? route.fulfill({ status: 401, json: { error: "Unauthorized" } }) : route.fulfill({ json: { models: [{ id: "ready", name: "Ready", contextWindow: 32000, maxTokens: 4096 }, { id: "catalog", contextWindow: 64000, input: ["text"] }, { id: "missing" }, ...(manyModels ? Array.from({ length: 120 }, (_, i) => ({ id: `extra-${i}`, name: i === 0 ? `Long model name ${"extended-model-".repeat(12)}` : `Model ${i}`, ...(i % 3 === 0 ? { contextWindow: 128000, maxTokens: 16000 } : {}) })) : [])] } });
      if (url.pathname === "/api/models-config/catalog") { catalogs.push(url.toString()); const q = url.searchParams.get("q"); return route.fulfill({ json: { recommendation: q === "catalog" ? { metadataMethod: "base-url", exactMatches: 1, preset: { contextWindow: 99999, maxTokens: 8000 } } : q === "ready" ? { metadataMethod: "base-url", exactMatches: 1, preset: { reasoning: true, input: ["text", "image"], contextWindow: 99999 } } : { metadataMethod: "none", exactMatches: 0, preset: {} } } }); }
      if (url.pathname === "/api/models-config/test" && request.postDataJSON().limitProbe) {
        const { providerName, model, capabilityProbe } = request.postDataJSON();
        assert.equal(capabilityProbe, true);
        limitProbes.push([providerName, model.id]);
        return route.fulfill({ json: { limits: { contextWindow: 65536, maxTokens: 8192 },
          features: { image: acceptImages ? "accepted" : "rejected", tools: "accepted", reasoning: "unknown" } } });
      }
      if (url.pathname === "/api/models-config/test" && request.postDataJSON().computerVisionProbe) {
        const { providerName, modelId } = request.postDataJSON();
        visionProbes.push([providerName, modelId]);
        if (holdVision) await holdVision.promise;
        return route.fulfill({ json: { ok: true, stage: "complete", latencyMs: 23, transport: "native" } });
      }
      if (url.pathname === "/api/models-config/test") { tests++; return route.fulfill({ json: { ok: true } }); }
      if (url.pathname === "/api/auth/all-providers") return route.fulfill({ json: { providers: [{ id: "fixture", displayName: "Fixture API", configured, modelCount: 1, canRemoveStoredCredential: configured }] } });
      if (url.pathname === "/api/auth/api-key/fixture") { configured = request.method() === "POST"; return route.fulfill({ json: { success: true } }); }
      return route.fulfill({ json: { providers: [] } });
    });

    await page.goto("http://model-experience.test/");
    await page.getByRole("heading", { name: "模型配置" }).waitFor();
    const overview = (name) => page.getByRole("heading", { name, exact: true });
    const defaultModel = page.getByRole("combobox", { name: "默认模型", exact: true });
    const address = page.getByLabel("Base URL", { exact: true });
    await overview("legacy").waitFor();
    assert.equal(await defaultModel.inputValue(), "old");
    assert.equal(await address.isVisible(), false, "the overview keeps connection details collapsed");
    const connectionSettings = page.locator("summary").filter({ hasText: "连接设置" });
    await connectionSettings.click();
    assert.equal(await address.inputValue(), "https://old.test/v1");
    assert.equal(await address.isVisible(), true);
    await connectionSettings.click();
    assert.equal(await address.isVisible(), false);
    const setOldDefault = () => page.getByRole("button", { name: /^(?:设为默认模型|当前默认) old$/ });
    assert.equal(await setOldDefault().isDisabled(), true, "the automatic effective default shares its badge and disabled action");
    assert.equal(await setOldDefault().textContent(), "当前默认");
    assert.equal(await setOldDefault().getAttribute("aria-pressed"), "true");
    scope.effectiveDefault = { provider: "fixture", modelId: "fixture-model" };
    await page.reload();
    await overview("legacy").waitFor();
    assert.equal(await defaultModel.inputValue(), "");
    assert.equal(await setOldDefault().isEnabled(), true, "a non-default model still offers the set-default action");
    failDefault = true;
    await defaultModel.selectOption("old");
    await page.getByRole("alert").filter({ hasText: "Default unavailable" }).waitFor();
    assert.equal(scope.configuredDefault, null, "failed persistence does not select a default");
    assert.equal(await setOldDefault().getAttribute("aria-pressed"), "false");
    assert.equal(await defaultModel.inputValue(), "");
    failDefault = false;
    await setOldDefault().click();
    await page.waitForFunction(() => document.querySelector('[data-model-id="old"] button[aria-pressed="true"]')?.disabled);
    assert.deepEqual(scope.configuredDefault, { provider: "legacy", modelId: "old" });
    await page.reload();
    await setOldDefault().waitFor();
    assert.equal(await setOldDefault().getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-model-id="old"] .model-default-badge').textContent(), "默认");
    assert.equal(await page.getByRole("button", { name: "设为默认模型 equal-old", exact: true }).isDisabled(), true, "unavailable configured models show a disabled default action");
    const renameChannel = page.getByRole("button", { name: "重命名渠道", exact: true });
    const customChannelName = (name) => overview(name).getByRole("button", { name, exact: true });
    const channelName = page.getByRole("textbox", { name: "渠道名称", exact: true });
    await customChannelName("legacy").click();
    assert.equal(await channelName.count(), 0, "one click does not edit an existing custom name");
    await customChannelName("legacy").dblclick();
    await channelName.fill("unsaved");
    await channelName.press("Escape");
    await overview("legacy").waitFor();
    assert.equal(await customChannelName("legacy").evaluate(el => document.activeElement === el), true);
    assert.equal(nameWrites.length, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await customChannelName("legacy").dblclick();
    assert.equal(await page.getByRole("button", { name: "保存", exact: true }).count(), 0, "custom names save on blur");
    await channelName.fill("   ");
    await defaultModel.focus();
    await page.getByRole("alert").filter({ hasText: "渠道名称不能为空。" }).waitFor();
    assert.equal(nameWrites.length, 0);
    await channelName.fill("  主用渠道  ");
    failRename = true;
    await defaultModel.focus();
    await page.getByRole("alert").filter({ hasText: "Name unavailable" }).waitFor();
    assert.equal(await channelName.inputValue(), "  主用渠道  ", "a failed rename keeps its draft");
    failRename = false;
    let finishScope;
    holdScope = new Promise(resolve => { finishScope = resolve; });
    const oldNames = page.waitForResponse(res => res.url().endsWith("/api/models/provider-names") && res.request().method() === "GET");
    const refresh = page.getByRole("button", { name: "刷新", exact: true });
    await refresh.click();
    await oldNames;
    await channelName.focus();
    await defaultModel.focus();
    await overview("主用渠道").waitFor();
    finishScope();
    holdScope = null;
    await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新"]').disabled);
    assert.equal(await overview("主用渠道").isVisible(), true, "an older catalogue refresh cannot revert a saved name");
    assert.deepEqual(nameWrites, [{ provider: "legacy", name: "主用渠道" }]);
    assert.equal(savedBodies.length, 0, "renaming uses only the display preference API");
    assert.deepEqual(config.providers.legacy, initialLegacy);
    assert.deepEqual(scope.configuredDefault, { provider: "legacy", modelId: "old" });
    assert.deepEqual(providerOrder, []);
    await page.reload();
    await overview("主用渠道").waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.match(await page.locator('nav [data-provider-id="legacy"]').innerText(), /主用渠道/);
    await customChannelName("主用渠道").press("F2");
    await channelName.fill("legacy");
    await channelName.press("Enter");
    await overview("legacy").waitFor();
    if (process.env.MODEL_DEFAULT_SCREENSHOT) await page.screenshot({ path: process.env.MODEL_DEFAULT_SCREENSHOT });
    const modelRoot = page.locator('[class*="ModelsExperiencemodulecss__root"]');
    const workspace = page.locator('[class*="__workspace"]');
    const originalSurface = await modelRoot.evaluate(el => getComputedStyle(el).backgroundColor);
    const originalPanel = await workspace.evaluate(el => getComputedStyle(el).backgroundColor);
    await page.evaluate(() => {
      document.documentElement.dataset.appBackgroundActive = "true";
      document.documentElement.style.setProperty('--app-background-overlay', '0%');
    });
    assert.equal(await modelRoot.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    const panelPixel = async color => {
      await page.evaluate(value => document.documentElement.style.setProperty('--app-background-image', `linear-gradient(${value},${value})`), color);
      const box = await workspace.boundingBox();
      return [...(await sharp(await page.screenshot({ clip: { x: Math.floor(box.x + box.width - 20), y: Math.floor(box.y + box.height - 20), width: 1, height: 1 } })).removeAlpha().raw().toBuffer())];
    };
    const pink = await panelPixel('#ff00ff');
    const blue = await panelPixel('#0000ff');
    assert.ok(pink[0] - blue[0] > 80, 'wallpaper is visible through the actual composited provider panel');
    assert.ok(blue[0] > 50, 'provider panel retains its translucent surface');
    const inputColor = await page.getByLabel("Base URL", { exact: true }).evaluate(el => getComputedStyle(el).backgroundColor);
    assert.notEqual(inputColor, 'rgba(0, 0, 0, 0)', 'form fields retain readable surfaces');
    await page.evaluate(() => { delete document.documentElement.dataset.appBackgroundActive; });
    assert.equal(await modelRoot.evaluate(el => getComputedStyle(el).backgroundColor), originalSurface);
    assert.equal(await workspace.evaluate(el => getComputedStyle(el).backgroundColor), originalPanel);
    await page.setViewportSize({ width: 1920, height: 1080 });
    const wideCard = await page.locator('[class*="__workspace"]').boundingBox();
    assert.ok(wideCard.width > 1800, "settings card uses the wide available space");
    assert.ok(wideCard.y + wideCard.height >= 1030, "short content fills the available height");
    const providers = page.locator("nav");
    const channelDirectory = page.getByRole("button", { name: "服务商", exact: true });
    assert.equal(await providers.isVisible(), true);
    assert.equal(await channelDirectory.isVisible(), false);
    await page.locator('#root').evaluate(el => { el.style.width = '620px'; });
    await channelDirectory.waitFor();
    assert.equal(await channelDirectory.getAttribute("aria-expanded"), "false");
    assert.equal(await providers.isVisible(), false, "the narrow container starts with only the details visible");
    assert.equal(await overview("legacy").isVisible(), true);
    await channelDirectory.click();
    assert.equal(await channelDirectory.getAttribute("aria-controls"), await providers.getAttribute("id"));
    assert.equal(await channelDirectory.getAttribute("aria-expanded"), "true");
    assert.equal(await providers.isVisible(), true, "the directory opens at a narrow container width inside a wide window");
    assert.equal(await overview("legacy").isVisible(), false);
    assert.ok(await page.locator('[class*="__root"]').evaluate(el => el.scrollWidth <= el.clientWidth), "narrow embedded view has no horizontal overflow");
    await providers.locator('[data-provider-id="legacy"]').click();
    assert.equal(await channelDirectory.getAttribute("aria-expanded"), "false");
    assert.equal(await providers.isVisible(), false);
    assert.equal(await overview("legacy").isVisible(), true);
    assert.equal(await defaultModel.inputValue(), "old");
    assert.equal(await channelDirectory.evaluate(el => document.activeElement === el), true);
    await page.locator('#root').evaluate(el => { el.style.width = ''; });
    await page.setViewportSize({ width: 1440, height: 900 });
    assert.equal(await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: "anthropic", exact: true }).count(), 0, "unconfigured built-in models do not create a default provider");
    const addProvider = () => page.getByRole("button", { name: "添加供应商", exact: true }).first();
    const baseUrl = page.getByLabel("Base URL", { exact: true });
    async function assertBaseUrlFocus(minInset) {
      const focus = await baseUrl.evaluate(input => {
        const field = input.getBoundingClientRect();
        const detail = input.closest("main").getBoundingClientRect();
        const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(input);
        return { active: document.activeElement === input, outlineStyle, outlineWidth, outlineOffset,
          left: field.left - detail.left, right: detail.right - field.right };
      });
      assert.ok(focus.left >= minInset && focus.right >= minInset, "provider controls have space on both sides");
      assert.deepEqual([focus.active, focus.outlineStyle, focus.outlineWidth, focus.outlineOffset], [true, "solid", "1px", "-1px"]);
    }
    await addProvider().click();
    await page.getByRole("button", { name: /创建自定义供应商/ }).click();
    assert.equal(await page.getByLabel("供应商名称").inputValue(), "新供应商");
    await page.getByLabel("供应商名称").click();
    await page.keyboard.press("Tab");
    await assertBaseUrlFocus(20);
    await page.getByLabel("供应商名称").fill("legacy");
    await baseUrl.fill("https://provider.test/v1");
    await page.getByLabel("API Key", { exact: true }).fill("secret-fixture");
    await page.getByRole("button", { name: /一键识别可用模型/ }).click();
    const imports = page.getByRole("dialog", { name: "识别可用模型" });
    await imports.waitFor();
    const bodyBounds = await imports.locator('[class*="__dialogBody"]').evaluate(el => ({ left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right, scroll: getComputedStyle(el).overflowY }));
    const inputBounds = await imports.getByLabel("上下文窗口").first().boundingBox();
    assert.ok(inputBounds.x >= bodyBounds.left && inputBounds.x + inputBounds.width <= bodyBounds.right, "model fields stay inside the dialog body");
    assert.equal(bodyBounds.scroll, "auto", "long model lists can scroll");
    assert.equal(await imports.locator('[class*="__importRow"]').getByRole("checkbox", { checked: true }).count(), 3);
    const imageSwitch = id => imports.getByRole("switch", { name: "支持图片输入 " + id, exact: true });
    assert.equal(await imageSwitch("catalog").isChecked(), false, "the catalog's text-only input is respected");
    assert.equal(await imageSwitch("ready").isChecked(), true);
    assert.equal(await imageSwitch("missing").isChecked(), true);
    await imageSwitch("missing").uncheck();
    assert.equal(await imports.getByLabel("上下文窗口").count(), 2, "complete endpoint models require no manual fields");
    const partial = imports.locator('[class*="__importRow"]').filter({ has: page.getByRole("checkbox", { name: /catalog/ }) });
    assert.equal(await partial.getByLabel("上下文窗口").inputValue(), "64000");
    assert.equal(await partial.getByLabel("最大输出 Token").inputValue(), "32000", "missing output reserves half the known context for input");
    await partial.getByLabel("最大输出 Token").fill("8000");
    const missing = imports.locator('[class*="__importRow"]').filter({ has: page.getByRole("checkbox", { name: /missing/ }) });
    assert.equal(await missing.getByLabel("上下文窗口").inputValue(), "512000");
    assert.equal(await missing.getByLabel("最大输出 Token").inputValue(), "65536");
    await missing.getByLabel("上下文窗口").fill("");
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.getByRole("alert").waitFor();
    assert.equal(savedBodies.length, 0, "incomplete model limits cannot be saved");
    assert.equal(await missing.getByLabel("上下文窗口").evaluate(el => document.activeElement === el), true, "invalid submission focuses the first incomplete field");
    await missing.getByLabel("上下文窗口").fill("10000");
    await missing.getByLabel("最大输出 Token").fill("10000");
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.getByRole("alert").filter({ hasText: "最大输出必须小于上下文长度" }).waitFor();
    assert.equal(savedBodies.length, 0, "equal output and context cannot be imported");
    await missing.getByLabel("最大输出 Token").fill("2000");
    assert.equal(await missing.getByLabel("最大输出 Token").inputValue(), "2000", "completing parameters keeps the editor mounted");
    assert.equal(await imports.getByLabel("供应商名称").inputValue(), "legacy");
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.getByRole("alert").filter({ hasText: "请填写未被使用的供应商名称。" }).waitFor();
    assert.equal(savedBodies.length, 0, "duplicate provider cannot overwrite existing configuration");
    await imports.getByLabel("供应商名称").fill("");
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.getByRole("alert").filter({ hasText: "请填写未被使用的供应商名称。" }).waitFor();
    assert.equal(savedBodies.length, 0, "empty provider cannot be saved");
    await imports.getByLabel("供应商名称").fill("新渠道");
    assert.equal(await missing.getByLabel("最大输出 Token").inputValue(), "2000", "renaming retains model edits");
    failSave = true;
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.getByRole("alert").filter({ hasText: "Save unavailable" }).waitFor();
    failSave = false;
    await imports.getByRole("button", { name: "添加所选模型" }).click();
    await imports.waitFor({ state: "detached" });
    assert.equal(savedBodies.length, 1);
    assert.deepEqual(config.providers.legacy, initialLegacy, "untouched legacy model, costs and compatibility survive");
    assert.deepEqual(config.providers["新渠道"].models.map(model => [model.id, model.contextWindow, model.maxTokens]), [["ready", 32000, 4096], ["catalog", 64000, 8000], ["missing", 10000, 2000]]);
    assert.equal(catalogs.length, 0, "discovery uses endpoint data and local defaults without external catalog requests");
    assert.deepEqual(config.providers["新渠道"].models.map(m => m.input), [["text", "image"], ["text"], ["text"]]);
    assert.equal(tests, 0, "discovery never silently sends paid inference requests");
    const providerRows = page.locator('nav [data-provider-id]');
    const rowIds = () => providerRows.evaluateAll(rows => rows.map(row => row.dataset.providerId));
    assert.deepEqual(await rowIds(), ["legacy", "新渠道"]);
    const originalRow = page.locator('nav [data-provider-id="legacy"]');
    await originalRow.click();
    await customChannelName("legacy").dblclick();
    await channelName.fill("备用渠道");
    let finishRename;
    holdRename = new Promise(resolve => { finishRename = resolve; });
    try {
      const request = page.waitForRequest(req => req.url().endsWith("/api/models/provider-names") && req.method() === "PATCH");
      await page.locator('nav [data-provider-id="新渠道"]').click();
      await overview("新渠道").waitFor();
      assert.deepEqual((await request).postDataJSON(), { provider: "legacy", name: "备用渠道" });
    } finally {
      finishRename();
      holdRename = null;
    }
    await originalRow.getByText("备用渠道", { exact: true }).waitFor();
    assert.equal(await overview("新渠道").isVisible(), true, "saving on blur does not interrupt switching channels");
    const dragProvider = async (from, to, cancel = false) => {
      const source = await page.locator(`nav [data-provider-id="${from}"]`).boundingBox();
      const destination = await page.locator(`nav [data-provider-id="${to}"]`).boundingBox();
      await page.mouse.move(source.x + 30, source.y + source.height / 2);
      await page.mouse.down();
      await page.locator(`nav [data-provider-id="${from}"][data-dragging=true]`).waitFor();
      await page.mouse.move(destination.x + 30, destination.y + destination.height / 2, { steps: 6 });
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
    };
    await page.locator('nav [data-provider-id="新渠道"]').click();
    assert.equal(orderWrites.length, 0, "ordinary clicks do not reorder channels");
    await dragProvider("新渠道", "legacy", true);
    assert.equal(orderWrites.length, 0, "Escape cancels a held drag");
    failOrder = true;
    await dragProvider("新渠道", "legacy");
    await page.getByRole("alert").filter({ hasText: "Order unavailable" }).waitFor();
    assert.deepEqual(await rowIds(), ["legacy", "新渠道"], "failed saves retain the previous order");
    failOrder = false;
    await dragProvider("新渠道", "legacy");
    await page.waitForFunction(() => document.querySelector('nav [data-provider-id]')?.dataset.providerId === "新渠道");
    assert.deepEqual(providerOrder, ["新渠道", "legacy"]);
    assert.equal(await overview("新渠道").isVisible(), true, "dragging does not change the selected channel");
    assert.deepEqual(scope.effectiveDefault, { provider: "legacy", modelId: "old" }, "channel reordering preserves an available explicit default");
    assert.equal(await page.locator('.model-default-badge').count(), 0, "the selected non-default channel does not gain a badge");
    for (const configuredDefault of [null, { provider: "offline", modelId: "unavailable" }]) {
      scope.configuredDefault = configuredDefault;
      scope.effectiveDefault = { provider: "新渠道", modelId: "ready" };
      await page.reload();
      await page.locator('[data-model-id="ready"] .model-default-badge').waitFor();
      assert.equal(await page.getByRole("button", { name: "当前默认 ready", exact: true }).isDisabled(), true, "an unavailable explicit preference does not make the effective default clickable");
      failOrder = true;
      await dragProvider("legacy", "新渠道");
      await page.getByRole("alert").filter({ hasText: "Order unavailable" }).waitFor();
      assert.equal(await page.locator('[data-model-id="ready"] .model-default-badge').count(), 1, "a failed reorder preserves the effective default badge");
      failOrder = false;
      await dragProvider("legacy", "新渠道");
      await page.waitForFunction(() => document.querySelector('nav [data-provider-id]')?.dataset.providerId === "legacy" && !document.querySelector('[data-model-id="ready"] .model-default-badge'));
      assert.deepEqual(scope.effectiveDefault, { provider: "legacy", modelId: "old" });
      assert.deepEqual(scope.configuredDefault, configuredDefault, "fallback does not replace the stored preference");
      assert.equal(await overview("新渠道").isVisible(), true, "scope refresh preserves the selected channel");
      await dragProvider("新渠道", "legacy");
      await page.locator('[data-model-id="ready"] .model-default-badge').waitFor();
      assert.deepEqual(scope.effectiveDefault, { provider: "新渠道", modelId: "ready" }, "repeated reordering refreshes the fallback badge without reloading");
    }
    await page.reload();
    await overview("新渠道").waitFor();
    assert.deepEqual(await rowIds(), ["新渠道", "legacy"], "saved order survives reload");
    manyModels = true;
    if (process.env.MODEL_DISCOVERY_SCREENSHOT) await page.screenshot({ path: process.env.MODEL_DISCOVERY_SCREENSHOT.replace(/\.png$/, "-page.png") });
    await page.getByRole("button", { name: /一键识别可用模型/ }).click();
    await imports.waitFor();
    const longBody = imports.locator('[class*="__dialogBody"]');
    if (process.env.MODEL_DISCOVERY_SCREENSHOT) await page.screenshot({ path: process.env.MODEL_DISCOVERY_SCREENSHOT });
    assert.ok((await imports.boundingBox()).height <= 601, "many models do not expand the dialog to full screen");
    assert.ok((await imports.boundingBox()).width <= 641, "discovery uses a compact dialog");
    assert.ok(await longBody.evaluate(el => el.scrollHeight > el.clientHeight), "long results overflow a scrollable body");
    const fixedSearch = await imports.getByRole("searchbox").boundingBox();
    const fixedFooter = await imports.getByRole("button", { name: "添加所选模型" }).boundingBox();
    await imports.getByRole("checkbox", { name: /extra-119/ }).scrollIntoViewIfNeeded();
    assert.ok(await longBody.evaluate(el => el.scrollTop > 0), "the last model is reachable by scrolling");
    assert.deepEqual(await imports.getByRole("searchbox").boundingBox(), fixedSearch, "search stays visible while the list scrolls");
    assert.deepEqual(await imports.getByRole("button", { name: "添加所选模型" }).boundingBox(), fixedFooter, "actions stay visible while the list scrolls");
    await imports.getByRole("searchbox").fill("extra-119");
    await imports.getByRole("checkbox", { name: "全选当前结果", exact: true }).uncheck();
    await imports.getByRole("searchbox").fill("extra-1");
    const extraOne = imports.locator('[class*="__importRow"]').filter({ has: page.getByRole("checkbox", { name: "Model 1 extra-1", exact: true }) });
    assert.equal(await extraOne.getByRole("checkbox").isChecked(), true, "selecting filtered results preserves other selections");
    assert.equal(await imports.getByRole("checkbox", { name: /extra-119/ }).isChecked(), false);
    assert.equal(await imports.getByRole("checkbox", { name: "全选当前结果", exact: true }).evaluate(el => el.indeterminate), true);
    await extraOne.getByLabel("上下文窗口").fill("64000");
    await extraOne.getByLabel("最大输出 Token").fill("8000");
    await imports.getByRole("searchbox").fill("not-a-model");
    await imports.getByText("没有匹配的模型", { exact: true }).waitFor();
    assert.equal(await imports.getByRole("checkbox", { name: "全选当前结果", exact: true }).isDisabled(), true);
    await imports.getByRole("searchbox").fill("extra-1");
    assert.equal(await extraOne.getByLabel("最大输出 Token").inputValue(), "8000", "search preserves edited limits");
    await imports.getByRole("searchbox").fill("");
    for (const viewport of [{ width: 390, height: 844 }, { width: 800, height: 420 }]) {
      await page.setViewportSize(viewport);
      await longBody.evaluate(el => { el.scrollTop = 0; });
      assert.ok(await imports.evaluate(dialog => {
        const box = dialog.getBoundingClientRect(), body = dialog.querySelector('[class*="__importBody"]');
        const bounds = body.getBoundingClientRect();
        return box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
          && body.scrollWidth <= body.clientWidth
          && [...body.querySelectorAll('input')].every(input => { const r = input.getBoundingClientRect(); return r.left >= bounds.left && r.right <= bounds.right; });
      }), "dialog and parameter fields fit narrow and short viewports without horizontal overflow");
      await imports.getByRole("checkbox", { name: /extra-119/ }).scrollIntoViewIfNeeded();
      assert.ok(await longBody.evaluate(el => el.scrollTop > 0));
      if (process.env.MODEL_DISCOVERY_SCREENSHOT) {
        await longBody.evaluate(el => { el.scrollTop = 0; });
        await page.screenshot({ path: process.env.MODEL_DISCOVERY_SCREENSHOT.replace(/\.png$/, `-${viewport.width}.png`) });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await imports.getByRole("button", { name: "取消" }).click();
    manyModels = false;
    assert.ok(await page.evaluate(() => window.changes > 0));
    await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: "新渠道", exact: true }).waitFor();
    await page.getByRole("button", { name: "测试模型 ready", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "测试通过" }).waitFor();
    assert.equal(tests, 1);
    const readyRow = page.locator('[data-model-id="ready"]');
    assert.equal(await readyRow.getByRole("button", { name: "测试模型 ready", exact: true }).getAttribute("title"), "测试连接");
    assert.equal(await readyRow.locator('[class*="__modelLine"] > :last-child').getAttribute("role"), "switch");
    assert.deepEqual(await readyRow.locator('[class*="__contextBadge"]').allInnerTexts(), ["32K", "视觉"]);
    // Prepare a different effective default before exercising this row's actual
    // mutation; automatic defaults are now deliberately disabled as well.
    scope.configuredDefault = { provider: "legacy", modelId: "old" };
    scope.effectiveDefault = { provider: "legacy", modelId: "old" };
    await page.reload();
    await readyRow.getByRole("button", { name: "设为默认模型 ready", exact: true }).click();
    await readyRow.locator('.model-default-badge').waitFor();
    assert.deepEqual(scope.configuredDefault, { provider: "新渠道", modelId: "ready" });
    if (process.env.MODEL_DEFAULT_SCREENSHOT) await page.screenshot({ path: process.env.MODEL_DEFAULT_SCREENSHOT });
    const dragHandle = readyRow.getByRole("button", { name: /长按拖动/ });
    const dragStart = await dragHandle.boundingBox();
    const dragEnd = await page.locator('[data-model-id="catalog"]').boundingBox();
    await page.mouse.move(dragStart.x + 20, dragStart.y + dragStart.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(dragEnd.x + 20, dragEnd.y + dragEnd.height / 2);
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('[data-model-id]')?.getAttribute('data-model-id') === 'catalog');
    assert.deepEqual(config.providers["新渠道"].models.map(m => m.id), ["catalog", "ready", "missing"], "long-press order is persisted");
    assert.equal(await page.getByRole("button", { name: /设为默认模型/ }).count(), 2, "only non-default configured models offer a default mutation");
    assert.equal(await page.getByRole("button", { name: "当前默认 ready", exact: true }).isDisabled(), true);
    assert.deepEqual(scope.effectiveDefault, { provider: "新渠道", modelId: "ready" }, "reordering does not replace the explicit default");
    assert.equal(await page.locator('[data-model-id="ready"] .model-default-badge').textContent(), "默认");
    await page.getByRole("button", { name: "编辑模型配置 ready", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "编辑模型配置" });
    await edit.getByLabel("显示名称").waitFor({ state: "hidden" });
    await edit.getByLabel("支持图片输入").waitFor({ state: "visible", timeout: 3000 });
    await edit.getByLabel("支持深度思考").waitFor({ state: "visible", timeout: 3000 });
    const probe = edit.locator("[data-limit-probe]");
    assert.equal(await probe.count(), 1);
    const testModel = probe.getByRole("button", { name: "测试模型" });
    assert.equal(await edit.getByRole("button", { name: "测试电脑视觉" }).count(), 0);
    assert.ok(await testModel.evaluate(el => getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)" && parseFloat(getComputedStyle(el).borderWidth) > 0));
    await probe.getByText(/可能计费/).waitFor();
    await probe.getByText(/最多发送 6 次请求/).waitFor();
    assert.deepEqual(limitProbes, [], "displaying the cost warning never sends a request");
    await testModel.click();
    await probe.getByText(/不支持图片输入，已跳过电脑视觉/).waitFor();
    assert.deepEqual(visionProbes, []);
    await probe.getByText(/32000 → 65536/).waitFor();
    await probe.getByText(/4096 → 8192/).waitFor();
    const field = key => probe.locator(`[data-probe-field="${key}"]`);
    assert.equal(await field("reasoning").isDisabled(), true);
    assert.equal(await field("image").isChecked(), false);
    await field("image").check();
    await field("tools").check();
    assert.deepEqual(limitProbes, [["新渠道", "ready"]]);
    assert.equal(await edit.getByRole("spinbutton", { name: "上下文窗口", exact: true }).inputValue(), "32000");
    await probe.getByRole("button", { name: "应用探测值" }).click();
    assert.equal(await edit.getByLabel("支持图片输入").isChecked(), false);
    assert.match(await probe.locator("[data-tool-acceptance]").innerText(), /接口接受/);
    assert.equal(await edit.getByLabel("上下文窗口").inputValue(), "65536");
    assert.equal(await edit.getByLabel("最大输出 Token").inputValue(), "8192");
    assert.equal(await edit.getByText("来自探测", { exact: true }).count(), 2);
    assert.equal(config.providers["新渠道"].models.find(m => m.id === "ready").contextWindow, 32000, "applying values only changes the draft");
    await edit.getByRole("button", { name: "重置表单" }).click();
    assert.equal(await edit.getByLabel("支持图片输入").isChecked(), true);
    assert.equal(await probe.locator("[data-tool-acceptance]").count(), 0);
    assert.equal(await edit.getByLabel("上下文窗口").inputValue(), "32000");
    assert.equal(await edit.getByText("来自探测", { exact: true }).count(), 0);
    assert.equal(await edit.locator('details[class*="__advanced"]').evaluate(node => node.open), false);
    await edit.getByLabel("支持图片输入").check();
    await edit.getByLabel("支持深度思考").check();
    await edit.getByText("高级配置", { exact: true }).click();
    const savesBeforeInvalidEdit = savedBodies.length;
    await edit.getByLabel("上下文窗口").fill("300000");
    await edit.getByLabel("最大输出 Token").fill("300000");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await edit.getByRole("alert").filter({ hasText: "最大输出必须小于上下文长度" }).waitFor();
    assert.equal(savedBodies.length, savesBeforeInvalidEdit, "invalid edit never reaches PUT");
    await edit.getByLabel("上下文窗口").fill("32000");
    await edit.getByLabel("最大输出 Token").fill("4096");
    await edit.getByLabel("显示名称").fill("Ready renamed");
    await edit.getByLabel("支持图片输入").check();
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await edit.waitFor({ state: "detached" });
    assert.deepEqual(config.providers["新渠道"].models.find(m => m.id === "ready").input, ["text", "image"]);
    assert.equal(config.providers["新渠道"].models.find(m => m.id === "ready").reasoning, true);
    await page.getByRole("button", { name: "编辑模型配置 ready", exact: true }).click();
    assert.equal(await edit.getByLabel("支持图片输入").isChecked(), true);
    assert.equal(await edit.getByLabel("支持深度思考").isChecked(), true);
    assert.equal(await edit.locator('details[class*="__advanced"]').evaluate(node => node.open), false);
    await edit.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: "备用渠道", exact: true }).click();
    await page.getByRole("button", { name: "编辑模型配置 old" }).click();
    assert.equal(await edit.getByLabel("支持图片输入").isChecked(), false, "editing a legacy model uses its existing capabilities");
    assert.equal(await edit.getByLabel("支持深度思考").isChecked(), false);
    await edit.getByLabel("上下文窗口").fill("16000");
    await edit.getByLabel("最大输出 Token").fill("4000");
    await edit.getByRole("button", { name: "保存", exact: true }).click();
    await edit.waitFor({ state: "detached" });
    assert.deepEqual(config.providers.legacy.models[0].compat, initialLegacy.models[0].compat);
    assert.deepEqual(config.providers.legacy.models[0].cost, initialLegacy.models[0].cost);
    await addProvider().click();
    await page.locator("summary").filter({ hasText: "选择服务商" }).click();
    await page.getByRole("button", { name: /Fixture API/ }).click();
    const apiKey = page.getByPlaceholder("sk-…");
    await apiKey.fill("fixture-key");
    const beforeAuth = await page.evaluate(() => window.changes);
    await apiKey.locator("../..").getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(previous => window.changes > previous, beforeAuth);
    assert.equal(configured, true, "credential changes immediately refresh the chat catalogue");
    await page.getByRole("button", { name: "设为默认模型 fixture-model", exact: true }).click();
    await page.locator('[data-model-id="fixture-model"] .model-default-badge').waitFor();
    assert.equal(await page.getByRole("button", { name: "当前默认 fixture-model", exact: true }).isDisabled(), true);
    assert.deepEqual(scope.configuredDefault, { provider: "fixture", modelId: "fixture-model" }, "built-in authenticated models can also be defaults");
    await renameChannel.click();
    await channelName.fill("内置渠道");
    await channelName.press("Enter");
    await overview("内置渠道").waitFor();
    assert.ok(configured && !Object.hasOwn(config.providers, "fixture"), "a built-in rename keeps the original authentication path");
    assert.deepEqual(scope.configuredDefault, { provider: "fixture", modelId: "fixture-model" });
    await page.getByRole("button", { name: "移除渠道", exact: true }).click();
    await page.getByRole("dialog", { name: "移除渠道" }).getByRole("button", { name: "移除渠道", exact: true }).click();
    await page.locator('nav [data-provider-id="fixture"]').waitFor({ state: "detached" });
    assert.equal(configured, true, "removing a channel preserves its credential");
    assert.deepEqual(scope.removedProviders, ["fixture"]);
    assert.equal(await page.getByRole("navigation", { name: "服务商" }).getByRole("button", { name: "内置渠道", exact: true }).count(), 0);
    await addProvider().click();
    await page.locator("summary").filter({ hasText: "选择服务商" }).click();
    await page.getByRole("button", { name: "内置渠道 恢复渠道", exact: true }).click();
    await page.getByRole("button", { name: "删除配置", exact: true }).click();
    await page.getByRole("dialog", { name: "删除配置" }).getByRole("button", { name: "删除配置", exact: true }).click();
    await page.locator('nav [data-provider-id="fixture"]').waitFor({ state: "detached" });
    assert.equal(configured, false, "explicit credential removal still deletes the stored credential");
    await addProvider().click();
    await page.getByRole("button", { name: /创建自定义供应商/ }).click();
    await page.getByLabel("供应商名称").fill("手动渠道");
    await page.getByLabel("Base URL", { exact: true }).fill("https://manual.test/v1");
    await addProvider().click();
    await page.getByRole("dialog", { name: "放弃未保存的修改？" }).getByRole("button", { name: "取消" }).click();
    assert.equal(await page.getByLabel("供应商名称").inputValue(), "手动渠道", "cancelled navigation retains connection draft");
    failDiscovery = true;
    await page.getByRole("button", { name: /一键识别可用模型/ }).click();
    await page.getByRole("alert").filter({ hasText: "获取模型失败" }).waitFor();
    await page.getByRole("button", { name: "添加模型", exact: true }).click();
    const manual = page.getByRole("dialog", { name: "添加模型", exact: true });
    const manualId = manual.getByLabel("模型 ID", { exact: true });
    const manualProbe = manual.locator("[data-limit-probe]");
    assert.equal(await manualProbe.getByRole("button", { name: "测试模型" }).isDisabled(), true);
    const imageSupport = manual.getByLabel("支持图片输入");
    const reasoning = manual.getByLabel("支持深度思考");
    assert.equal(await imageSupport.isChecked(), true, "manual models default to supporting image input");
    assert.equal(await reasoning.isChecked(), true, "manual models default to supporting reasoning");
    await imageSupport.uncheck();
    await reasoning.uncheck();
    await manualId.fill("manual-draft");
    assert.equal(await imageSupport.isChecked(), false, "changing the model ID preserves an explicit opt-out");
    assert.equal(await reasoning.isChecked(), false);
    await manual.getByRole("button", { name: "重置表单", exact: true }).click();
    await manualId.fill("manual-model");
    assert.equal(await imageSupport.isChecked(), true, "reset restores the defaults, which survive entering the ID");
    assert.equal(await reasoning.isChecked(), true);
    await manual.getByLabel("上下文窗口").fill("16000");
    await manual.getByLabel("最大输出 Token").fill("2000");
    const combined = manualProbe.getByRole("button", { name: "测试模型" });
    acceptImages = true;
    await combined.click();
    await manualProbe.getByText(/已通过合成图定位/).waitFor();
    assert.deepEqual(visionProbes, [["手动渠道", "manual-model"]]);
    holdVision = Promise.withResolvers();
    const startedVision = page.waitForRequest(request => request.url().endsWith("/api/models-config/test") && request.postDataJSON().computerVisionProbe);
    await combined.click();
    await startedVision;
    await manualProbe.getByRole("button", { name: "取消探测" }).click();
    holdVision.resolve();
    acceptImages = false;
    await combined.click();
    await manualProbe.getByText(/不支持图片输入，已跳过电脑视觉/).waitFor();
    assert.equal(await manualProbe.getByText(/已通过合成图定位/).count(), 0, "a cancelled check cannot overwrite the next selection");
    assert.equal(visionProbes.length, 2);
    await manualProbe.getByText(/2000 → 8192/).waitFor();
    await manualProbe.locator('[data-probe-field="maxTokens"]').uncheck();
    await manualProbe.locator('[data-probe-field="tools"]').check();
    assert.deepEqual(limitProbes, [["新渠道", "ready"], ...Array(3).fill(["手动渠道", "manual-model"])]);
    await manualProbe.getByRole("button", { name: "应用探测值" }).click();
    assert.equal(await manual.getByLabel("最大输出 Token").inputValue(), "2000", "unchecked limits remain unchanged");
    assert.equal(await imageSupport.isChecked(), true, "unchecked rejection cannot override user choice");
    assert.equal(await reasoning.isChecked(), true, "unknown evidence cannot override user choice");
    assert.equal(await manual.getByLabel("上下文窗口").inputValue(), "65536");
    await manual.getByLabel("最大输出 Token").fill("2048");
    assert.equal(await manual.getByText("来自探测", { exact: true }).count(), 1, "a manual edit removes just that field's probe source");
    assert.equal(await manual.locator('details[class*="__advanced"]').evaluate(node => node.open), false);
    await manual.getByRole("button", { name: "保存", exact: true }).waitFor();
    failRestore = true;
    await manual.getByRole("button", { name: "保存", exact: true }).click();
    await manual.waitFor({ state: "detached" });
    assert.equal(config.providers["手动渠道"].models[0].id, "manual-model");
    assert.equal(config.providers["手动渠道"].models[0].toolCalling, true);
    assert.equal(config.providers["手动渠道"].models[0].contextWindow, 65536);
    assert.equal(config.providers["手动渠道"].models[0].maxTokens, 2048);
    assert.equal(Object.hasOwn(config.providers["手动渠道"].models[0], "limitsMeta"), false);
    assert.deepEqual(config.providers["手动渠道"].models[0].input, ["text", "image"]);
    assert.equal(config.providers["手动渠道"].models[0].reasoning, true);
    await page.getByRole("status").filter({ hasText: "部分模型无法启用" }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    config.providers["新供应商"] = { api: "openai-completions", models: [] };
    config.providers["新供应商-1"] = { api: "openai-completions", models: [] };
    await page.reload();
    await page.getByRole("heading", { name: "模型配置" }).waitFor();
    await addProvider().click();
    await page.getByRole("button", { name: /创建自定义供应商/ }).click();
    assert.equal(await page.getByLabel("供应商名称").inputValue(), "新供应商-2", "default name skips all occupied suffixes");
    await baseUrl.click();
    await assertBaseUrlFocus(10);
    await baseUrl.fill("https://suffix.test/v1");
    await page.getByRole("button", { name: "保存连接", exact: true }).click();
    await channelDirectory.click();
    await page.locator('nav [data-provider-id="新供应商-2"]').waitFor();
    assert.ok(config.providers["新供应商-2"], "generated name saves without a collision");
    await page.evaluate(() => localStorage.setItem("pi-locale", "en"));
    await page.reload();
    await page.getByRole("heading", { name: "Model Configuration" }).waitFor();
    assert.deepEqual(errors, []);
});

test("visual model test sends only on request and keeps results scoped to the tested selection", { timeout: 60000 }, async t => {
  const { page, errors } = await createModelsBrowserFixture(t, `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {I18nProvider} from '@/hooks/useI18n';
    import {VisionAgentDetail} from '@/components/models-config/VisionAgentDetail';
    createRoot(document.getElementById('root')).render(<I18nProvider><VisionAgentDetail /></I18nProvider>);`);
  const requests = [];
  const models = ["first", "second"].map(modelId => ({ provider: "fixture", modelId, name: modelId }));
  const sent = Promise.withResolvers();
  const reply = Promise.withResolvers();
  await page.route(fixtureUrl + "api/vision-agent", async route => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { models, config: { enabled: false, provider: null, modelId: null } } });
    requests.push({ method: request.method(), body: request.postDataJSON() });
    if (requests.length === 1) {
      sent.resolve();
      await reply.promise;
      return route.fulfill({ json: { ok: true, latencyMs: 42, observation: "Image received." } });
    }
    return route.fulfill({ status: 500, json: { ok: false, error: "Piora 内置测试图解码失败，请向开发者反馈此问题。" } });
  });
  await page.goto(fixtureUrl);
  const selector = page.getByRole("combobox", { name: "多模态识别模型" });
  const testButton = page.getByRole("button", { name: "实测视觉模型" });
  assert.ok(await testButton.isDisabled());
  await selector.selectOption(JSON.stringify(["fixture", "first"]));
  assert.deepEqual(requests, []);
  await testButton.click();
  await sent.promise;
  assert.ok(await selector.isDisabled());
  assert.ok(await page.getByRole("button", { name: "正在发送测试图片…" }).isDisabled());
  reply.resolve();
  await page.getByRole("status").filter({ hasText: "视觉链路可用（42ms） · Image received." }).waitFor();
  await selector.selectOption(JSON.stringify(["fixture", "second"]));
  assert.equal(await page.getByRole("status").count(), 0);
  await testButton.click();
  await page.getByRole("alert").filter({ hasText: "Piora 内置测试图解码失败" }).waitFor();
  await selector.selectOption(JSON.stringify(["fixture", "first"]));
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.deepEqual(requests, models.map(({ provider, modelId }) => ({ method: "POST", body: { enabled: false, provider, modelId } })));
  assert.deepEqual(errors, []);
});

test("a renamed provider appears in AI model pickers while stored selections and inference keep the original ID", { timeout: 60000 }, async (t) => {
  const { page, errors } = await createModelsBrowserFixture(t, `
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { I18nProvider } from "@/hooks/useI18n";
    import { ModelsExperience } from "@/components/ModelsExperience";
    import { PromptsSettingsPage } from "@/components/settings/PromptsSettingsPage";
    import { InputPredictionSettings } from "@/components/settings/InputPredictionSettings";
    import { ReplySuggestionsSettings } from "@/components/ReplySuggestionsSettings";
    import { ShellModelSelect } from "@/components/workspace/ShellModelSelect";

    function Fixture() {
      const [showModels, setShowModels] = useState(false);
      const [shellModel, setShellModel] = useState(null);
      return <I18nProvider>
        <button type="button" onClick={() => setShowModels((show) => !show)}>
          {showModels ? "指令与提示词" : "返回模型配置"}
        </button>
        <ShellModelSelect value={shellModel} onChange={setShellModel} />
        {showModels ? <ModelsExperience embedded onClose={() => {}} /> : <>
          <PromptsSettingsPage open systemPrompt={null} onSystemPromptSaved={() => {}} />
          <InputPredictionSettings />
          <ReplySuggestionsSettings compact />
        </>}
      </I18nProvider>;
    }
    createRoot(document.getElementById("root")).render(<Fixture />);
  `);
  const provider = "新供应商";
  const displayName = "12345";
  const modelId = "fixture-model";
  const modelRef = { provider, modelId };
  const selectedValue = JSON.stringify(modelRef);
  const configuredModel = { id: modelId, name: "Fixture Model", contextWindow: 32000, maxTokens: 4096 };
  const providerNames = {};
  const writes = [];
  const optimizations = [];
  await page.route(`${fixtureUrl}api/**`, async (route) => {
    const request = route.request();
    switch (new URL(request.url()).pathname) {
      case "/api/models-config":
        return route.fulfill({ json: { providers: {
          [provider]: { baseUrl: "https://provider.invalid/v1", api: "openai-completions", models: [configuredModel] },
        } } });
      case "/api/models/provider-names":
        if (request.method() === "PATCH") {
          const change = request.postDataJSON();
          writes.push(change);
          providerNames[change.provider] = change.name;
          return route.fulfill({ json: { name: change.name } });
        }
        return route.fulfill({ json: { names: providerNames } });
      case "/api/models/scope":
        return route.fulfill({ json: {
          models: [{ ...configuredModel, provider, enabled: true }],
          warnings: [], removedProviders: [], effectiveDefault: modelRef,
        } });
      case "/api/models":
        return route.fulfill({ json: {
          models: {},
          modelList: [
            { ...configuredModel, provider, providerName: providerNames[provider] },
            { id: "other", name: "Other Model", provider: "unchanged-provider" },
          ],
          defaultModel: modelRef,
        } });
      case "/api/models/provider-order":
        return route.fulfill({ json: { providers: [provider] } });
      case "/api/system-prompt":
        return route.fulfill({ json: {
          templates: [], selectorVisible: true, defaultTemplateId: null, maxPromptLength: 100000, maxNameLength: 80,
        } });
      case "/api/prompts/optimize":
        optimizations.push(request.postDataJSON());
        return route.fulfill({ json: { optimizedPrompt: "Fixture optimized prompt" } });
      default:
        return route.fulfill({ json: { providers: [] } });
    }
  });

  await page.goto(fixtureUrl);
  const optimizer = page.getByRole("combobox", { name: "文案优化模型", exact: true });
  const title = page.getByRole("combobox", { name: "标题生成模型", exact: true });
  const shell = page.getByRole("combobox", { name: "Shell 使用的模型", exact: true });
  const oldLabel = `Fixture Model · ${provider}`;
  const newLabel = `Fixture Model · ${displayName}`;
  const optionText = (select, value) => select.locator(`option[value=${JSON.stringify(value)}]`).textContent();
  assert.deepEqual(await optimizer.selectOption({ label: oldLabel }), [selectedValue]);
  assert.deepEqual(await title.selectOption({ label: oldLabel }), [selectedValue]);
  assert.deepEqual(await shell.selectOption({ label: oldLabel }), [`${provider}/${modelId}`]);

  const prediction = () => page.getByRole("dialog", { name: "下一轮输入预测", exact: true });
  await page.getByRole("button", { name: "配置输入预测" }).click();
  const predictionModel = () => prediction().getByRole("combobox", { name: "预测模型" });
  assert.deepEqual(await predictionModel().selectOption({ label: `${provider} / Fixture Model` }), [JSON.stringify([provider, modelId])]);
  await prediction().getByRole("button", { name: "关闭", exact: true }).click();

  await page.getByRole("button", { name: "返回模型配置" }).click();
  await page.locator(`[data-provider-id="${provider}"]`).click();
  await page.getByRole("heading", { name: provider, exact: true }).getByRole("button", { name: provider, exact: true }).dblclick();
  const nameField = page.getByRole("textbox", { name: "渠道名称", exact: true });
  await nameField.fill(displayName);
  await nameField.press("Enter");
  await page.getByRole("heading", { name: displayName, exact: true }).waitFor();
  assert.deepEqual(writes, [{ provider, name: displayName }]);

  await shell.locator("option").filter({ hasText: newLabel }).waitFor({ state: "attached" });
  assert.equal(await shell.inputValue(), `${provider}/${modelId}`, "an open Shell picker refreshes its display without clearing the selection");
  await page.getByRole("button", { name: "指令与提示词", exact: true }).click();
  for (const select of [optimizer, title]) {
    await select.locator("option").filter({ hasText: newLabel }).waitFor({ state: "attached" });
    assert.equal(await select.inputValue(), selectedValue);
    assert.equal(await select.locator("option").filter({ hasText: oldLabel }).count(), 0);
  }
  await optimizer.locator("option").filter({ hasText: "Other Model · unchanged-provider" }).waitFor({ state: "attached" });

  await page.getByRole("button", { name: "配置输入预测" }).click();
  assert.deepEqual(await predictionModel().selectOption({ label: `${displayName} / Fixture Model` }), [JSON.stringify([provider, modelId])]);
  await prediction().getByRole("button", { name: "关闭", exact: true }).click();
  const reply = page.getByRole("combobox", { name: "提取模型", exact: true });
  await reply.locator(`optgroup[label="${displayName}"]`).waitFor({ state: "attached" });
  assert.equal(await optionText(reply, selectedValue), "Fixture Model");

  await page.locator('[data-settings-id="conversation.systemPrompt"]').getByRole("button", { name: "编辑…" }).click();
  const editor = page.getByRole("dialog", { name: "系统提示词", exact: true });
  await editor.getByRole("button", { name: "新建模板", exact: true }).click();
  const editorModel = editor.getByRole("combobox", { name: "文案优化模型", exact: true });
  const editorLabel = `${newLabel}/${modelId}`;
  await editorModel.locator("option").filter({ hasText: editorLabel }).waitFor({ state: "attached" });
  assert.equal(await editorModel.inputValue(), selectedValue);
  assert.equal(await editorModel.locator('option[value=""]').textContent(), `使用默认模型 · ${displayName}/${modelId}`);
  await editor.getByText(`本次优化使用：${displayName}/${modelId}`, { exact: true }).waitFor();
  await editor.getByLabel("自定义系统提示词", { exact: true }).fill("Keep the test task precise.");
  await editor.getByRole("button", { name: "AI 优化", exact: true }).click();
  await editor.getByText("Fixture optimized prompt", { exact: true }).waitFor();
  assert.deepEqual(optimizations.map(({ provider, modelId }) => ({ provider, modelId })), [modelRef]);
  assert.deepEqual(errors, []);
});
