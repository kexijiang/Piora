import sharp from "sharp";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

async function verifyCustomArtwork(page) {
  const details = page.locator(".appearance-custom-details");
  const card = page.locator('[data-appearance-look="custom"]');
  const open = async () => { if (!(await details.evaluate(el => el.open))) await details.locator("summary").click(); };
  const checkPreview = async () => {
    await card.waitFor();
    const image = await card.locator("span").first().evaluate(async node => {
      const src = getComputedStyle(node).backgroundImage.slice(5, -2);
      if (!src.startsWith("blob:")) return null;
      const img = new Image();
      img.src = src;
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    });
    assert.deepEqual(image, [84, 52]);
  };
  await open();
  const pick = name => details.locator('input[type=color][name=' + name + ']');
  const upload = async (color, theme) => {
    const buffer = await sharp({ create: { width: 84, height: 52, channels: 3, background: color } }).png().toBuffer();
    await details.locator('input[type=file]').setInputFiles({ name: theme + ".png", mimeType: "image/png", buffer });
    await page.waitForFunction(id => document.querySelector(".appearance-custom-details select")?.value === id &&
      document.querySelector("[data-custom-palette]:not([disabled]) input[type=color]") &&
      document.querySelector(".appearance-custom-details").textContent.includes(id + ".png"), theme);
    assert.equal(await details.locator("input[type=color]").count(), 4);
  };
  await upload("#14205c", "dark");
  const blue = await pick("accent").inputValue();
  const previous = await page.evaluate(() => document.documentElement.style.getPropertyValue("--app-background-image").slice(5, -2));
  assert.match(previous, /^blob:/);
  await upload("#ffb4db", "light");
  assert.equal(await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    return image.decode().then(() => false, () => true);
  }, previous), true, "a replaced custom image no longer owns an active object URL");
  const pink = await pick("accent").inputValue();
  assert.notEqual(pink, blue);
  await pick("accent").fill("#ee0088");
  await details.getByText("重新取色").click();
  await page.waitForFunction(v => document.querySelector("[data-custom-palette] [name=accent]")?.value === v, pink);
  await details.getByText("恢复默认配色").click();
  assert.equal(await pick("accent").count(), 0);
  await details.getByText("重新取色").click();
  await pick("accent").fill("#bc1358");
  await details.getByRole("textbox", { name: "风格名称" }).fill("粉色测试");
  const other = page.locator('[data-appearance-look="character-gpt-ivory"]');
  await other.click();
  await details.getByText("保存为一键风格").click();
  await checkPreview();
  assert.equal(await card.getAttribute("aria-checked"), "false");
  await card.click();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--accent") === "#bc1358");
  await other.click();
  await checkPreview();
  await page.reload();
  await checkPreview();
  await open();
  assert.equal(await pick("accent").inputValue(), "#bc1358");
  await card.click();
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--accent") === "#bc1358");
  await details.getByText("删除保存").click();
  assert.equal(await card.count(), 0);
}

async function verifyThemeColors(page) {
  const editor = page.locator("[data-theme-palette]");
  const card = id => page.locator('[data-appearance-look="' + id + '"]');
  const picker = name => editor.locator('input[type=color][name="' + name + '"]');
  const change = (name, color) => picker(name).evaluate((el, next) => {
    el.value = next;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, color);
  const rootColor = token => page.evaluate(token => getComputedStyle(document.documentElement).getPropertyValue(token).trim().toLowerCase(), token);
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("pi-background:v1")));
  const reset = editor.getByRole("button", { name: "恢复默认配色" });
  await card("character-glm-ink").click();
  const original = await saved();
  assert.equal(await picker("accent").inputValue(), "#92b0d8");
  for (const [key, token, color] of [
    ["accent", "--accent", "#feae77"], ["bg", "--bg", "#141f2f"], ["panel", "--bg-panel", "#24334b"], ["text", "--text", "#fff5ec"],
  ]) {
    await change(key, color);
    assert.equal(await rootColor(token), color);
    assert.equal(await card("character-glm-ink").locator('[data-swatch="' + key + '"]').evaluate(el => el.style.backgroundColor),
      await picker(key).evaluate(el => { const s = document.createElement("span"); s.style.backgroundColor = el.value; return s.style.backgroundColor; }));
  }
  assert.equal(await rootColor("--btn-primary-bg"), "#feae77");
  if (process.env.PIORA_PALETTE_SCREENSHOT_DIR) {
    await editor.scrollIntoViewIfNeeded();
    await page.locator(".settings-embedded-surface").evaluate(el => el.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: path.join(process.env.PIORA_PALETTE_SCREENSHOT_DIR, "palette.png"), animations: "disabled" });
  }
  await card("nordic").click();
  assert.notEqual(await rootColor("--accent"), "#feae77");
  await change("accent", "#235ac0");
  await card("glacier-motion").click();
  assert.notEqual(await rootColor("--accent"), "#235ac0", "shared Nordic UI themes keep distinct artwork palettes");
  await card("character-glm-ink").click();
  await page.reload();
  await page.locator('[data-theme-palette="character-glm-ink"]:enabled').waitFor();
  assert.equal(await rootColor("--accent"), "#feae77");
  assert.equal(await picker("panel").inputValue(), "#24334b");
  await reset.click();
  assert.equal(await rootColor("--accent"), "#92b0d8");
  assert.equal(await rootColor("--text"), "#ecf1fa");
  assert.equal(await picker("panel").inputValue(), "#232d3b");
  assert.equal(await reset.isDisabled(), true);
  const { themeColors, ...untouched } = await saved();
  assert.deepEqual(untouched, original, "palette reset preserves artwork, blur, overlays and toggles");
  assert.deepEqual(themeColors, { "nordic:nordic-ice": { accent: "#235ac0" } });
  await card("nordic").click();
  assert.equal(await picker("accent").inputValue(), "#235ac0");
  await page.locator('[data-theme-id="dark"]').click();
  assert.notEqual(await rootColor("--accent"), "#235ac0");
  await page.locator('[data-theme-id="nordic"]').click();
  assert.equal(await rootColor("--accent"), "#235ac0");
  await reset.click();
  assert.equal((await saved()).themeColors, undefined);
  await card("codex").click();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() === "#91a89a");
  assert.equal(await picker("accent").inputValue(), "#91a89a", "the picker reflects the lazily loaded Dream stylesheet");
  await change("accent", "#e06040");
  assert.equal(await rootColor("--accent"), "#e06040");
  assert.equal(await rootColor("--btn-primary-bg"), "#e06040");
  await reset.click();
  assert.equal(await picker("accent").inputValue(), "#91a89a");
}

test("appearance tabs preserve drafts, reveal search targets and preview transparency during dragging", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-appearance-ui-"));
  let browser;
  try {
    await writeFile(path.join(root, "ts.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(root, "css.cjs"), `const path=require('node:path');module.exports=function(s){const prefix=path.basename(this.resourcePath).replace(/\\W/g,'')+'_';const names={};const css=s.replace(/:global\\(([^)]+)\\)|\\.([a-zA-Z][\\w-]*)/g,(m,g,n)=>g||'.'+(names[n]=prefix+n));return 'const el=document.createElement("style");el.textContent='+JSON.stringify(css)+';document.head.append(el);export default '+JSON.stringify(names)}`);
    await writeFile(path.join(root, "markdown.tsx"), `export const LazyMarkdownBody=({children})=><div>{children}</div>;`);
    await writeFile(path.join(root, "entry.tsx"), `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {I18nProvider} from '@/hooks/useI18n';
import {SettingsDialog} from '@/components/SettingsDialog';
import {AppearanceSettings} from '@/components/AppearanceSettings';
import {CharacterBackgroundMotion} from '@/components/CharacterBackgroundMotion';
function App() {
  const [active, setActive] = React.useState('appearance');
  const [brokenWallpaper, setBrokenWallpaper] = React.useState(false);
  window.mountBrokenWallpaper = () => setBrokenWallpaper(true);
  return <I18nProvider>
    {brokenWallpaper && <CharacterBackgroundMotion preset={{id:'character-whale-tide',asset:'/missing-character-wallpaper.webp'}} />}
    <SettingsDialog open onClose={()=>{}} onOpenOnboarding={()=>{}} activeKey={active} onActiveKeyChange={setActive} sections={{appearance:<AppearanceSettings/>}} conversation={{systemPrompt:null,onSystemPromptSaved(){},notificationEnabled:false,notificationCapability:'unsupported',onNotificationToggle(){}}} desktop={{available:false,globalShortcutEnabled:false,onGlobalShortcutToggle(){}}}/>
  </I18nProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);`);
    const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js", publicPath: "http://appearance-ui.test/" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: { "@": repo } }, plugins: [new webpack.NormalModuleReplacementPlugin(/^\.\/LazyMarkdownBody$/, path.join(root, "markdown.tsx"))], module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "ts.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve())));
    browser = await chromium.launch({ ...(process.platform === "win32" ? { channel: "msedge" } : {}), headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, locale: "zh-CN", reducedMotion: "reduce" });
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    const globals = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@(?:import|source) .*$/gm, "") + await readFile(path.join(repo, "app/theme-backgrounds.css"), "utf8") + await readFile(path.join(repo, "app/character-themes.css"), "utf8") + await readFile(path.join(repo, "app/flagship-themes.css"), "utf8");
    const paletteCss = await readFile(path.join(repo, "app/theme-colors.css"), "utf8");
    await page.route("http://appearance-ui.test/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) await route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      else if (url.pathname === "/themes/codex-dream-skin/skin.css") await route.fulfill({ contentType: "text/css", body: await readFile(path.join(repo, "public", url.pathname.slice(1))) });
      else if (url.pathname.startsWith("/api/")) await route.fulfill({ json: {} });
      else if (url.pathname === "/") await route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${globals}${paletteCss}*{box-sizing:border-box}body{margin:0;font-family:system-ui}</style><div id="root"></div><script src="/bundle.js"></script></html>` });
      else { try { await route.fulfill({ body: await readFile(path.join(repo, "public", url.pathname.slice(1))) }); } catch { await route.fulfill({ status: 404 }); } }
    });
    await page.goto("http://appearance-ui.test/");
    const tab = name => page.getByRole("tab", { name, exact: true });
    await tab("主题与配色").waitFor();
    await page.getByRole("heading", { name: "外观与界面", exact: true }).waitFor();
    async function measureInPane(control) {
      await control.waitFor();
      return control.evaluate(async element => {
        // The sidebar reclamps on the next frame after a viewport resize.
        // Read both rectangles in one layout so they share the same sidebar width.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const pane = element.closest(".settings-content").getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return { pane: pane.toJSON(), bounds: bounds.toJSON() };
      });
    }
    async function assertAppearanceFillsPane() {
      const { pane, bounds: surface } = await measureInPane(page.locator(".settings-embedded-surface"));
      assert.ok(Math.abs(surface.x - pane.x) <= 1 && Math.abs(surface.width - pane.width) <= 1,
        `Appearance uses ${surface.width}px of the ${pane.width}px detail pane`);
    }
    await page.screenshot({ path: path.join(repo, ".verification/appearance-theme.png") });
    await assertAppearanceFillsPane();
    const nav = page.locator('.settings-navigation');
    const detail = page.locator(".settings-content");
    const guideRow = detail.locator('[data-settings-id="general.onboarding"]');
    async function measureDetail(control) {
      const { pane, bounds } = await measureInPane(control);
      const left = bounds.x - pane.x;
      const right = pane.x + pane.width - bounds.x - bounds.width;
      assert.ok(Math.abs(left - right) <= 2, `Settings gutters should balance (${left}px and ${right}px)`);
      return { width: bounds.width, left, right };
    }
    await nav.getByTestId("settings-general").click();
    const normal = await measureDetail(guideRow);
    await page.setViewportSize({ width: 1920, height: 1032 });
    const maximized = await measureDetail(guideRow);
    assert.ok(maximized.width >= normal.width + 300 && maximized.right < 160,
      "maximizing allows the actual settings rows to use the previously empty space");
    await page.setViewportSize({ width: 2560, height: 1080 });
    const ultrawide = await measureDetail(guideRow);
    assert.equal(ultrawide.width, maximized.width, "ultrawide windows keep the readable row length");
    await nav.getByTestId("settings-appearance").click();
    const appearance = await measureDetail(detail.getByRole("tablist"));
    assert.ok(Math.abs(appearance.width - ultrawide.width) <= 2 && Math.abs(appearance.left - ultrawide.left) <= 2,
      "embedded and ordinary pages share the content edges");
    await page.setViewportSize({ width: 1440, height: 950 });
    const navIcons = await nav.locator('svg[data-settings-icon]').evaluateAll(icons => icons.map(icon => {
      const box = icon.getBoundingClientRect();
      const glyph = icon.getBBox();
      return { width: box.width, height: box.height, glyphWidth: glyph.width, glyphHeight: glyph.height, stroke: icon.getAttribute('stroke-width') };
    }));
    assert.ok(navIcons.length > 0);
    for (const icon of navIcons) {
      assert.equal(icon.width, 18);
      assert.equal(icon.height, 18);
      assert.equal(icon.stroke, '1.7');
      assert.ok(icon.glyphWidth > 0 && icon.glyphHeight > 0, 'each settings icon renders its outline');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await assertAppearanceFillsPane();
    const directory = nav.getByRole('button', { name: '设置目录' });
    await directory.click();
    assert.equal(await directory.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.settings-content').isVisible(), false);
    await nav.getByTestId('settings-appearance').click();
    assert.equal(await directory.getAttribute('aria-expanded'), 'false');
    assert.ok(await page.getByRole("tabpanel").evaluate(el => el.scrollWidth <= el.clientWidth + 1),
      "theme choices fit inside the narrow panel");
    await page.setViewportSize({ width: 1440, height: 950 });
    assert.equal(await page.getByRole("tabpanel").count(), 1);
    // Exercise the actual settings component, palette CSS and shared background store.
    const { createJiti } = await import("jiti");
    const { CHARACTER_THEMES } = await createJiti(import.meta.url).import("./character-themes.ts");
    assert.equal(await page.locator('[data-appearance-look^="piora-whale-"]').count(), 0);
    assert.equal(await page.locator('[data-theme-id^="piora-whale-"]').count(), 0);
    assert.equal(await page.locator('.appearance-custom-details option[value^="piora-whale-"]').count(), 0);
    const moreThemesButton = page.locator('section[data-settings-id="appearance.theme"] button[aria-expanded]');
    await moreThemesButton.click();
    assert.equal(await page.locator('[data-theme-id^="piora-whale-"]').count(), 0);
    await moreThemesButton.click();
    const characterCards = page.locator('[data-appearance-look^="character-"]');
    assert.equal(await characterCards.count(), 28);
    const firstRow = await Promise.all([0, 1, 2, 3].map(index => characterCards.nth(index).boundingBox()));
    assert.ok(firstRow.every(card => card.width >= 210 && card.width <= 320 && card.height <= 220 && Math.abs(card.y - firstRow[0].y) <= 1),
      "the desktop gallery shows at least four compact previews per row");
    assert.equal(await characterCards.first().locator("..").evaluate(element => getComputedStyle(element).overflowY), "visible",
      "the settings panel owns scrolling through the full gallery");
    assert.equal(await page.getByRole("heading", { name: "角色主题 28", exact: true }).count(), 1);
    const chuhua = page.getByRole("button", { name: "出画", exact: true });
    await chuhua.click();
    assert.equal(await chuhua.getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByText(/点击聊天区空白处或等任务完成/).count(), 1);
    assert.deepEqual(await characterCards.evaluateAll(cards => cards.map(card => card.dataset.appearanceLook)), [
      "character-chuhua-whale", "character-chuhua-phoenix", "character-chuhua-sword",
      "character-chuhua-eclipse", "character-chuhua-train", "character-chuhua-spring",
    ]);
    const rows = await characterCards.evaluateAll(cards => {
      const firstY = cards[0].getBoundingClientRect().top;
      return cards.map(card => Math.abs(card.getBoundingClientRect().top - firstY) < 1);
    });
    assert.deepEqual(rows, [true, true, true, false, false, false], "the six artworks fill two balanced desktop rows");
    if (process.env.PIORA_THREE_SCREENSHOT_DIR) {
      await mkdir(process.env.PIORA_THREE_SCREENSHOT_DIR, { recursive: true });
      const group = chuhua.locator("../..");
      await group.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
      await group.screenshot({ path: path.join(process.env.PIORA_THREE_SCREENSHOT_DIR, "chuhua-picker.png"), animations: "disabled" });
    }
    await page.getByRole("button", { name: "全部角色", exact: true }).click();
    for (const look of CHARACTER_THEMES) {
      const card = page.locator(`[data-appearance-look="${look.id}"]`);
      await card.click();
      await page.waitForFunction(id => document.documentElement.dataset.theme === id && document.documentElement.dataset.appBackgroundPreset === id, look.id);
      assert.equal(await card.getAttribute("aria-pressed"), "true");
      await card.locator("img").evaluate(img => img.decode());
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), look.isDark);
      assert.deepEqual(await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem("pi-background:v1"));
        return [saved.sidebarOverlay, saved.filePanelOverlay];
      }), [36, 42]);
      const color = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--text").trim());
      assert.equal(color, look.colors.text);
      const readingSurfaces = await page.evaluate(() => {
        const wrapper = document.createElement("div");
        wrapper.innerHTML = '<div class="message-answer-block"><div class="markdown-assistant-message">正文</div></div><div class="message-assistant-blocks"><div class="markdown-assistant-message">流式正文</div></div>';
        document.body.append(wrapper);
        const actual = [...wrapper.querySelectorAll('.markdown-assistant-message')].map(answer => {
          const style = getComputedStyle(answer);
          return { background: style.backgroundColor, paddingLeft: style.paddingLeft, paddingTop: style.paddingTop };
        });
        wrapper.remove();
        return actual;
      });
      assert.deepEqual(readingSurfaces, Array(2).fill({ background: 'rgba(0, 0, 0, 0)', paddingLeft: '0px', paddingTop: '8px' }), `${look.id} keeps wallpaper visible with the standard answer spacing`);
      const glassAlpha = await page.evaluate(() => {
        const panel = document.createElement('span');
        panel.className = 'app-floating-panel';
        document.body.append(panel);
        const value = getComputedStyle(panel).backgroundColor;
        panel.remove();
        // CSS color-mix serializes as color(srgb ... / alpha) in Chromium.
        return Number(value.match(/\/\s*([\d.]+)\)/)?.[1] ?? 1);
      });
      assert.ok(glassAlpha > 0 && glassAlpha < .9, `${look.id} floating panels transmit the wallpaper`);
    }
    await page.locator('[data-character-group="seed"]').click();
    assert.equal(await page.locator('[data-appearance-look^="character-"]').count(), 2);
    await page.locator('[data-appearance-look="character-seed-scarf"]').click();
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "character-seed-scarf" && document.documentElement.dataset.appBackgroundPreset === "character-seed-scarf");
    await page.locator('[data-character-group="seed"]').click();
    await page.locator('[data-appearance-look="character-seed-scarf"] img').evaluate(img => img.decode());
    await mkdir(path.join(repo, ".verification"), { recursive: true });
    assert.equal(await page.locator('[data-character-group="seed"]').getAttribute("aria-pressed"), "true");
    await page.screenshot({ path: path.join(repo, ".verification/doubao-theme-integrated.png"), animations: "disabled" });
    await page.locator('[data-character-group="whale"]').click();
    assert.equal(await page.locator('[data-appearance-look^="character-"]').count(), 3);
    await page.locator('[data-appearance-look="character-whale-abyss"]').click();
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "character-whale-abyss" && document.documentElement.dataset.appBackgroundPreset === "character-whale-abyss");
    await page.getByRole("button", { name: "恢复切换前外观", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light" && document.documentElement.dataset.appBackgroundActive !== "true");
    // A prior built-in look, including all manual tuning values, survives variant browsing.
    await page.locator('[data-appearance-look="ivory"]').click();
    const prior = await page.evaluate(() => ({ theme: localStorage.getItem("pi-theme:v1"), background: localStorage.getItem("pi-background:v1") }));
    await page.locator('[data-character-group="gpt"]').click();
    await page.locator('[data-appearance-look="character-gpt-ivory"]').click();
    await page.locator('[data-appearance-look="character-gpt-orbit"]').click();
    await page.getByRole("button", { name: "恢复切换前外观", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => ({ theme: localStorage.getItem("pi-theme:v1"), background: localStorage.getItem("pi-background:v1") })), prior);
    await page.locator('[data-appearance-look="character-gpt-ivory"]').click();
    await mkdir(path.join(repo, ".verification"), { recursive: true });
    await page.locator('[data-character-group="gpt"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(repo, ".verification/character-themes-integrated.png") });
    await page.setViewportSize({ width: 700, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.getByRole("button", { name: "恢复切换前外观", exact: true }).click();
    await page.locator("summary").filter({ hasText: "自定义" }).click();
    await page.locator('.appearance-custom-details input[type="file"]').setInputFiles(path.join(repo, "public/themes/character-backgrounds/whale-tide.webp"));
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "custom");
    const customPrior = await page.evaluate(() => localStorage.getItem("pi-background:v1"));
    await page.locator('[data-appearance-look="character-gpt-orbit"]').click();
    await page.getByRole("button", { name: "恢复切换前外观", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundSource === "custom");
    assert.equal(await page.evaluate(() => localStorage.getItem("pi-background:v1")), customPrior, "character themes retain the custom image and its tuning");
    const customName = page.getByRole("textbox", { name: "风格名称", exact: true });
    await customName.fill("保留我的草稿");
    await tab("字体").click();
    await tab("字体").press("End");
    assert.equal(await tab("透明度").getAttribute("aria-selected"), "true");
    const slider = page.getByRole("slider", { name: "界面透明度", exact: true });
    const number = page.getByRole("spinbutton", { name: "透明度百分比", exact: true });
    assert.equal(await number.inputValue(), "0", "a fresh installation starts opaque");
    const composer = page.locator('[class*="_previewComposer"]');
    const search = page.locator('[class*="_previewSearch"]');
    const surfaces = async () => Promise.all([composer, search].map(locator => locator.evaluate(el => getComputedStyle(el).backgroundImage)));
    await number.fill("0");
    const opaque = await surfaces();
    const opaqueImage = await composer.screenshot();
    const bounds = await slider.boundingBox();
    await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2); await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * .7, bounds.y + bounds.height / 2, { steps: 8 });
    assert.ok(Number(await slider.inputValue()) > 60, "the slider updates before releasing the pointer");
    const translucent = await surfaces();
    assert.notEqual(translucent[0], opaque[0]); assert.notEqual(translucent[1], opaque[1]);
    assert.equal(await composer.evaluate(el => getComputedStyle(el).opacity), "1", "text remains fully opaque");
    await page.mouse.up();
    assert.notDeepEqual(await composer.screenshot(), opaqueImage, "the rendered preview visibly changes");
    await number.fill("100");
    assert.notDeepEqual(await surfaces(), translucent);
    await number.fill("70");
    assert.ok(await page.getByRole("tabpanel").evaluate(el => el.scrollHeight <= el.clientHeight + 2), "preview and slider fit together at desktop size");
    await mkdir(path.join(repo, ".verification"), { recursive: true });
    await page.screenshot({ path: path.join(repo, ".verification/appearance-transparency.png") });
    await tab("主题与配色").click();
    assert.equal(await customName.inputValue(), "保留我的草稿");
    const searchSettings = page.getByRole("textbox", { name: "搜索设置…", exact: true });
    await searchSettings.fill("透明度");
    const searchContent = page.getByRole("textbox", { name: "搜索设置", exact: true });
    const results = page.getByRole("region", { name: "设置搜索结果" });
    await results.waitFor();
    assert.equal(await searchContent.inputValue(), "透明度");
    assert.equal(await page.getByTestId("settings-general").isVisible(), true, "search leaves the settings directory available");
    const region = await results.elementHandle();
    await page.waitForFunction(element => {
      const pane = element.closest('.settings-content[data-settings-page="search"]');
      const content = pane?.firstElementChild;
      const title = content?.querySelector("h2");
      const input = content?.querySelector("input");
      if (!content || !title || !input) return false;
      const left = element.getBoundingClientRect().left;
      const titleLeft = title.getBoundingClientRect().left;
      const inputLeft = input.getBoundingClientRect().left;
      const expectedInset = Math.min(86, Math.max(26, innerWidth * .0535));
      return Math.abs(left - pane.getBoundingClientRect().left - expectedInset) <= 2 &&
        Math.abs(titleLeft - left) <= 2 && inputLeft >= titleLeft && inputLeft - titleLeft < 45 &&
        content.scrollLeft === 0 && content.scrollTop === 0;
    }, region, { timeout: 10_000 }).catch(async error => {
      const layout = await results.evaluate(element => {
        const pane = element.closest(".settings-content");
        const content = pane.firstElementChild;
        return {
          viewport: innerWidth,
          paneLeft: pane.getBoundingClientRect().left,
          resultsLeft: element.getBoundingClientRect().left,
          titleLeft: content.querySelector("h2").getBoundingClientRect().left,
          inputLeft: content.querySelector("input").getBoundingClientRect().left,
          scrollLeft: content.scrollLeft,
          scrollTop: content.scrollTop,
        };
      });
      throw new Error(`Search content geometry ${JSON.stringify(layout)}`, { cause: error });
    });
    await region.dispose();
    await page.getByRole("button", { name: "清空搜索", exact: true }).click();
    assert.equal(await searchSettings.inputValue(), "");
    assert.equal(await results.count(), 0);
    assert.equal(await searchSettings.evaluate(el => document.activeElement === el), true);
    await searchSettings.fill("指间日蚀");
    await results.getByRole("button").filter({ hasText: "角色主题" }).click();
    await page.locator('[data-settings-id="appearance.characters"]:focus').waitFor();
    assert.equal(await tab("主题与配色").getAttribute("aria-selected"), "true");
    await searchSettings.fill("透明度");
    await results.getByRole("button").filter({ hasText: "界面透明度" }).click();
    await slider.waitFor();
    await assertAppearanceFillsPane();
    assert.equal(await tab("透明度").getAttribute("aria-selected"), "true");
    assert.equal(await number.inputValue(), "70");
    await page.reload(); await tab("透明度").click();
    await page.waitForFunction(() => document.documentElement.dataset.interfaceTransparency === "70");
    await tab("主题与配色").click();
    await page.locator('[data-theme-id="dark"]').click();
    await tab("透明度").click();
    await number.fill("0"); const darkOpaque = await surfaces();
    assert.notDeepEqual(darkOpaque, opaque, "dark theme uses its own surface tint");
    await number.fill("70"); assert.notDeepEqual(await surfaces(), darkOpaque);
    await page.screenshot({ path: path.join(repo, ".verification/appearance-transparency-dark.png") });
    await page.setViewportSize({ width: 700, height: 900 });
    await assertAppearanceFillsPane();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(repo, ".verification/appearance-transparency-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.getByRole("tabpanel").getByRole("button", { name: "恢复默认", exact: true }).click();
    // The root attribute changes synchronously; the controlled number draft
    // catches up in a React effect. Wait for both before reading the UI.
    await page.waitForFunction(input => document.documentElement.dataset.interfaceTransparency === "0" && input.value === "0", await number.elementHandle());
    assert.equal(await number.inputValue(), "0");
    assert.equal(await slider.inputValue(), "0");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("pi-interface-transparency:v1")).transparency), 0);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
    assert.notEqual((await surfaces())[0], "none", "a saved manual choice takes precedence over the system preference");
    await page.evaluate(() => localStorage.removeItem("pi-interface-transparency:v1"));
    await page.reload(); await tab("透明度").click();
    await page.getByText(/系统已启用“减少透明效果”/).waitFor();
    assert.equal((await surfaces())[0], "none");
    await number.fill("40");
    assert.notEqual((await surfaces())[0], "none", "moving the control explicitly enables transparency");
    assert.equal(await page.getByText(/系统已启用“减少透明效果”/).isVisible(), false);
    // Prepare a saved beta.69 preference, then let the real background hook
    // hydrate it on reload. No theme card is clicked to trigger this upgrade.
    await page.evaluate(() => {
      localStorage.setItem('pi-background:v1', JSON.stringify({ schemaVersion: 1, source: 'builtin', presetId: 'character-whale-tide', overlay: 64, blur: 0, sidebarOverlay: 82, filePanelOverlay: 86 }));
      localStorage.removeItem('pi-background:character-overlay-v2');
    });
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.appBackgroundPreset === 'character-whale-tide'
      && document.documentElement.style.getPropertyValue('--app-background-sidebar-overlay') === '36%');
    assert.deepEqual(await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('pi-background:v1'));
      return [saved.sidebarOverlay, saved.filePanelOverlay, localStorage.getItem('pi-background:character-overlay-v2')];
    }), [36, 42, '1']);
    await tab("主题与配色").click();
    const language = page.locator('[data-settings-id="language"]').getByRole("combobox");
    for (const locale of ["en", "zh-CN"]) {
      await language.selectOption(locale);
      await page.waitForFunction(value => document.documentElement.lang === value &&
        document.querySelector('[data-settings-id="language"] select')?.value === value, locale);
      assert.equal(await language.inputValue(), locale);
    }
    await verifyThemeColors(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const [warning] = await Promise.all([
      page.waitForEvent("console", { predicate: message => message.type() === "warning" &&
        message.text().includes("Failed to mount dynamic character wallpaper (character-whale-tide)") }),
      page.evaluate(() => window.mountBrokenWallpaper()),
    ]);
    assert.match(await warning.args()[1].evaluate(error => error.message), /decode/i,
      "the wallpaper warning preserves the actual asset decoding error");
    await verifyCustomArtwork(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true });
  }
});
