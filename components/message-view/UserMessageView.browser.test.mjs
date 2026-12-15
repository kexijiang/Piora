import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { projectHistoryPayload } from "../../lib/read-runtime/history-payload.mjs";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");
const url = "https://user-message.test/";
const long = [
  "请检查今天的验收记录，补齐需要复测的场景。",
  "",
  "## 本次核对项",
  ...Array.from({ length: 24 }, (_, index) => `${index + 1}. 核对场景 ${index + 1} 的操作步骤、预期表现和实际结果。`),
  "",
  "最后附上通过的检查和待处理项。",
].join("\n");
const wrapped = "This paragraph wraps as the chat column narrows and keeps its original text. ".repeat(16) + "https://example.test/notes";
const deferred = Array.from({ length: 24 }, (_, index) => `历史消息正文，第 ${index + 1} 行`).join("\n");
const saved = { role: "user", content: `历史消息开头\n${"这是历史消息的中间部分。".repeat(1000)}\n历史消息结尾` };
const projected = projectHistoryPayload({ type: "message", id: "saved", message: saved }, { deferPayloads: true }).message;

test("user message previews follow the rendered lines and expand in place", { timeout: 90_000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-user-message-"));
  let browser;
  t.after(async () => {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.match(path.basename(directory), /^piora-user-message-/);
    await rm(directory, { recursive: true, force: true });
  });
  const loader = path.join(directory, "loader.cjs");
  const cssLoader = path.join(directory, "styles.cjs");
  const entry = path.join(directory, "entry.tsx");
  await writeFile(loader, `const ts=require(${JSON.stringify(require.resolve("typescript"))});
    module.exports=source=>ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;`);
  await writeFile(cssLoader, `
    module.exports = source => "export default " + JSON.stringify(
      Object.fromEntries([...source.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(match => [match[1], match[1]])));
  `);
  await writeFile(entry, `
    import {createRoot} from "react-dom/client";
    import {I18nProvider} from "@/hooks/useI18n";
    import {UserMessageView} from "@/components/message-view/UserMessageView";
    const timestamp = Date.now();
    const user = (content, extra = {}) => ({role:"user", content, timestamp, ...extra});
    const session = "fixture";
    createRoot(document.getElementById("root")).render(<I18nProvider>
      <div id="chat-scroll-container" className="overflow-y-auto">
        <main className="chat-column">
          <section id="short"><UserMessageView message={user("我会先复查验收记录。")}/></section>
          <section id="long"><UserMessageView message={user(${JSON.stringify(long)})}/></section>
          <p>我会按场景逐项核对，并汇总复测结果。</p>
          <section id="wrapped"><UserMessageView message={user(${JSON.stringify(wrapped)})}/></section>
          <section id="deferred"><UserMessageView sessionId={session} entryId="old" message={user("历史消息预览", {deferredContent:true})}/></section>
          <section id="saved"><UserMessageView sessionId={session} entryId="saved" message={${JSON.stringify(projected)}}/></section>
          <section id="failed-image"><UserMessageView message={user("请解释这张图", {
            sendError: "The selected model is text-only", sendErrorCode: "MODEL_IMAGE_UNSUPPORTED",
            sendErrorDetails: { provider:"fixture", modelId:"text-only", modelName:"Text model", imageCount:1 }
          })} onOpenModels={target=>{window.imageModelTarget=target}} onRetryWithoutImages={async()=>{window.removedImages=true}}
            modelList={[{provider:"fixture",id:"text-only",name:"Text model",supportsImages:false},
              {provider:"fixture",id:"image-model",name:"Vision model",supportsImages:true}]}
            onSelectModel={async(provider,id)=>{window.picked=[provider,id];return new Promise(resolve=>window.finishSwitch=resolve)}}
            onRetry={async()=>{window.retried=true}}/></section>
        </main>
      </div>
    </I18nProvider>);
  `);
  const compiler = webpack({
    mode: "development", target: "web", devtool: false, entry,
    output: { path: directory, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@": repo } },
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: loader },
      { test: /\.module\.css$/, use: cssLoader },
    ] },
  });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => {
    if (error || stats.hasErrors()) reject(error ?? new Error(stats.toString({ all: false, errors: true })));
    else resolve();
  })));

  const css = (await readFile(path.join(repo, "node_modules/tailwindcss/preflight.css"), "utf8"))
    + (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "")
    + await readFile(path.join(repo, "components/settings/SettingsPrimitives.module.css"), "utf8")
    + await readFile(path.join(repo, "components/ActionNotice.module.css"), "utf8")
    + await readFile(path.join(repo, "components/chat-input/ImageUnsupportedNotice.module.css"), "utf8");
  const bundle = await readFile(path.join(directory, "bundle.js"));
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 880 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("pi-locale", "zh-CN");
    window.piDesktop = { clipboard: { writeText: async value => { window.copiedText = value; } } };
  });
  let fetches = 0;
  let savedFetches = 0;
  await page.route(`${url}**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/sessions/fixture/entries/old/prompt-material") {
      fetches++;
      return fetches === 1
        ? route.fulfill({ status: 503, json: { error: "暂时无法载入正文" } })
        : route.fulfill({ json: { content: deferred } });
    }
    if (pathname === "/api/sessions/fixture/entries/saved/payload") {
      savedFetches++;
      return route.fulfill({ json: { message: saved } });
    }
    if (pathname === "/bundle.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}
      #chat-scroll-container{height:100vh;overflow:auto;overflow-anchor:none;padding:24px 16px}
      </style><div id="root"></div><script src="/bundle.js"></script></html>` });
  });
  await page.goto(url);

  const longRow = page.locator("#long");
  const longText = longRow.locator(".user-message-text");
  const showMore = row => row.getByRole("button", { name: "显示更多", exact: true });
  const showLess = row => row.getByRole("button", { name: "收起", exact: true });
  await showMore(longRow).waitFor();
  assert.equal(await page.getByText("我会先复查验收记录。", { exact: true }).count(), 1);
  assert.equal(await showMore(page.locator("#short")).count(), 0);
  assert.equal(await showMore(page.locator("#wrapped")).count(), 0);
  assert.equal(await longText.textContent(), long.split("\n").slice(0, 18).join("\n"));
  const placement = await showMore(longRow).evaluate(button => ({
    width: button.offsetWidth,
    bubbleWidth: button.parentElement.offsetWidth,
    border: getComputedStyle(button).borderTopWidth,
    previous: button.previousElementSibling.textContent,
    targetExists: Boolean(document.getElementById(button.getAttribute("aria-controls"))),
  }));
  assert.ok(placement.width < placement.bubbleWidth / 2);
  assert.equal(placement.border, "0px");
  assert.equal(placement.previous, "…");
  assert.equal(placement.targetExists, true);

  const screenshotDir = process.env.PIORA_USER_MESSAGE_SCREENSHOT_DIR;
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: path.join(screenshotDir, "collapsed.png") });
  }
  const topBefore = (await longText.boundingBox()).y;
  await showMore(longRow).click();
  await showLess(longRow).waitFor();
  assert.equal(await showLess(longRow).getAttribute("aria-expanded"), "true");
  assert.equal(await longText.textContent(), long);
  assert.equal(await longRow.locator(".message-user-ellipsis").count(), 0);
  assert.ok(Math.abs((await longText.boundingBox()).y - topBefore) <= 2, "the visible start keeps its reading position");
  if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "expanded.png") });
  await showLess(longRow).click();
  await showMore(longRow).waitFor();
  assert.equal(await longText.textContent(), long.split("\n").slice(0, 18).join("\n"));
  await showMore(longRow).hover();
  await longRow.getByTitle("复制消息", { exact: true }).click();
  await page.waitForFunction(expected => window.copiedText === expected, long);

  await page.setViewportSize({ width: 390, height: 880 });
  const wrappedRow = page.locator("#wrapped");
  const wrappedText = wrappedRow.locator(".user-message-text");
  await showMore(wrappedRow).waitFor();
  assert.equal(await wrappedRow.getByRole("link").count(), 0);
  const visualLines = await wrappedText.evaluate(text => text.offsetHeight / Number.parseFloat(getComputedStyle(text).lineHeight));
  assert.ok(Math.abs(visualLines - 18) < 0.1, `the narrow preview shows 18 rendered lines, got ${visualLines}`);
  assert.equal(await wrappedRow.locator(".message-user-preview-probe").textContent(), "");
  await showMore(wrappedRow).press("Enter");
  assert.equal(await wrappedText.textContent(), wrapped);
  assert.equal(await wrappedRow.getByRole("link", { name: "https://example.test/notes" }).count(), 1);
  await showLess(wrappedRow).click();
  await showMore(wrappedRow).waitFor();
  await page.setViewportSize({ width: 1100, height: 880 });
  await showMore(wrappedRow).waitFor({ state: "detached" });
  assert.equal(await wrappedText.textContent(), wrapped);

  const deferredRow = page.locator("#deferred");
  assert.equal(fetches, 0);
  await showMore(deferredRow).click();
  await deferredRow.getByRole("alert").filter({ hasText: "暂时无法载入正文" }).waitFor();
  assert.equal(await showMore(deferredRow).getAttribute("aria-expanded"), "false");
  await showMore(deferredRow).click();
  await showLess(deferredRow).waitFor();
  assert.equal(await deferredRow.locator(".user-message-text").textContent(), deferred);
  await showLess(deferredRow).click();
  await showMore(deferredRow).click();
  await showLess(deferredRow).waitFor();
  assert.equal(fetches, 2, "reopening uses the recovered text");

  const savedRow = page.locator("#saved");
  assert.equal(savedFetches, 0);
  const savedPreview = await savedRow.locator(".user-message-text").textContent();
  assert.match(savedPreview, /^历史消息开头/);
  assert.doesNotMatch(savedPreview, /…|历史消息结尾/);
  await showMore(savedRow).click();
  await showLess(savedRow).waitFor();
  assert.equal(await savedRow.locator(".user-message-text").textContent(), saved.content);
  assert.equal(savedFetches, 1);

  const failedImage = page.locator("#failed-image").getByRole("alert");
  const openModels = failedImage.getByRole("button", { name: "去模型配置" });
  const removeImage = failedImage.getByRole("button", { name: "移除图片继续发送" });
  const picker = failedImage.getByRole("combobox", { name: "切换支持图片的模型" });
  assert.equal(await failedImage.getAttribute("data-tone"), "info");
  assert.equal(await failedImage.locator("svg").count(), 1);
  assert.equal(await picker.locator("option").count(), 2, "only the placeholder and the vision model are shown");
  assert.equal(await removeImage.evaluate(button => getComputedStyle(button).borderTopWidth), "0px");
  assert.equal(await picker.evaluate(select => getComputedStyle(select).borderTopWidth), "1px");
  assert.notEqual(await openModels.evaluate(button => getComputedStyle(button).backgroundColor),
    await removeImage.evaluate(button => getComputedStyle(button).backgroundColor));
  for (const [width, dark] of [[1100, false], [390, true]]) {
    await page.setViewportSize({ width, height: 880 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
    await failedImage.scrollIntoViewIfNeeded();
    assert.ok(await failedImage.evaluate(card => card.scrollWidth <= card.clientWidth));
    const contrast = await openModels.evaluate(button => {
      function luminance(rgb) {
        const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map(channel => {
          const n = Number(channel) / 255;
          return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        });
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      }
      const style = getComputedStyle(button);
      const [low, high] = [style.backgroundColor, style.color].map(luminance).sort((a, b) => a - b);
      return (high + 0.05) / (low + 0.05);
    });
    assert.ok(contrast >= 4.5, "primary action contrast " + contrast);
    if (screenshotDir) await failedImage.screenshot({ path: path.join(screenshotDir, "image-notice-" + width + ".png") });
  }
  await openModels.click();
  assert.deepEqual(await page.evaluate(() => window.imageModelTarget), {
    provider: "fixture", modelId: "text-only", focus: "imageInput",
  });
  await page.keyboard.press("Tab");
  assert.ok(await picker.evaluate(control => control === document.activeElement && getComputedStyle(control).outlineStyle === "solid"));
  await picker.selectOption({ index: 1 });
  assert.deepEqual(await page.evaluate(() => window.picked), ["fixture", "image-model"]);
  for (const control of [openModels, picker, removeImage]) assert.ok(await control.isDisabled());
  assert.equal(await page.evaluate(() => window.retried), undefined);
  await page.evaluate(() => window.finishSwitch(true));
  await page.waitForFunction(() => window.retried);
  await removeImage.click();
  assert.equal(await page.evaluate(() => window.removedImages), true);
  assert.deepEqual(errors, []);
});
