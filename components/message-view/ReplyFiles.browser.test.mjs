import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");
const landscape = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">
  <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#6154a6"/><stop offset=".65" stop-color="#ffab83"/><stop offset="1" stop-color="#ffe4ab"/></linearGradient>
  <path fill="url(#sky)" d="M0 0h960v600H0z"/><circle cx="600" cy="286" r="104" fill="#ffebbd"/>
  <path fill="#ae6080" d="M0 340 240 175 489 363 785 222 960 298V600H0Z"/>
  <path fill="#554476" d="M0 260 330 409 590 342 740 392 960 307V600H0Z"/>
  <path fill="#27274e" d="M0 410Q355 600 960 378V600H0Z"/>
</svg>`;

test("settled assistant messages collect local deliverables across Markdown blocks and keep inline navigation", { timeout: 120000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "piora-reply-files-"));
  let browser;
  try {
    await writeFile(path.join(directory, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
    await writeFile(path.join(directory, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
    await writeFile(path.join(directory, "entry.tsx"), `
import {createRoot} from "react-dom/client";
import {I18nProvider} from "@/hooks/useI18n";
import {registerAbortHandler,useGlobalKeyboardShortcuts} from "@/hooks/useKeyboardShortcuts";
import {MessageView} from "@/components/MessageView";
import {TurnFileProvider} from "@/components/message-view/TurnFileContext";
import {indexTurnFiles} from "@/lib/file-preview/turn-files";
const root=createRoot(document.getElementById("root"));
window.opened=[];
window.aborts=0;
registerAbortHandler(()=>window.aborts++);
function Shortcuts(){ useGlobalKeyboardShortcuts(); return null; }
const open=(path,options)=>window.opened.push({path,options});
window.show=(texts,props={},files=[])=>{
const history=files.flatMap((path,i)=>[
  {role:"assistant",content:[{type:"toolCall",toolCallId:String(i),toolName:"write",input:{path}}]},
  {role:"toolResult",toolCallId:String(i),isError:false}
]);
const turn=indexTurnFiles([...history,{role:"assistant",content:texts.map(text=>({type:"text",text}))}],props.cwd||"C:/My Project").get(history.length);
root.render(<I18nProvider>
  <Shortcuts/>
  <TurnFileProvider entryId="reply" files={turn}>
  <MessageView sessionId="test-session" entryId="reply" cwd="C:/My Project" onOpenFile={open}
    message={{role:"assistant",provider:"fixture",model:"fixture",timestamp:1,content:texts.map(text=>({type:"text",text}))}} {...props}/>
  </TurnFileProvider>
</I18nProvider>);};`);
    const compiler = webpack({
      mode: "development", target: "web", devtool: false, entry: path.join(directory, "entry.tsx"),
      output: { path: directory, filename: "bundle.js", publicPath: "/" },
      resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules"), "node_modules"], alias: {
        "@": repo,
        // Match next.config.ts so the long-reply worker never imports DOM-only parsers.
        "decode-named-character-reference$": require.resolve("decode-named-character-reference"),
        "hast-util-from-html-isomorphic$": require.resolve("hast-util-from-html-isomorphic"),
      } },
      module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "loader.cjs") }, { test: /\.css$/, use: path.join(directory, "css.cjs") }] },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all: false, errors: true }))) : resolve())));
    const css = (await Promise.all(["node_modules/tailwindcss/preflight.css", "app/globals.css", "components/message-view/ReplyFiles.module.css", "components/ChatContentContextMenu.module.css"]
      .map(file => readFile(path.join(repo, file), "utf8")))).join("\n").replace(/^@import.*$/gm, "");
    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 680, height: 650 }, locale: "zh-CN" });
    const requests = [], errors = [];
    const searches = [];
    let removed = false;
    const releaseSearch = Promise.withResolvers();
    const sunsetMetadata = Promise.withResolvers();
    page.setDefaultTimeout(12000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("pi-locale", "zh-CN"));
    await page.route("http://cards.test/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/file-index") {
        const name = url.searchParams.get("name");
        searches.push([url.searchParams.get("cwd"), name]);
        if (name === "summary.xlsx") await releaseSearch.promise;
        const matches = name === "lost.pdf" ? [] : [{ path: ["summary.xlsx", "moved.svg", "partial.pdf", "preview.png"].includes(name) ? "exports/" + name : name }];
        if (name === "preview.png") {
          matches.push({ path: "exports//preview.png" }, { path: "EXPORTS\\PREVIEW.PNG" });
        }
        return route.fulfill({ json: { matches, truncated: name === "partial.pdf" } });
      }
      if (url.pathname.startsWith("/api/files/")) {
        requests.push(url);
        if (removed && url.pathname.endsWith("result.md")) return route.fulfill({ status: 404, json: { code: "FILE_NOT_FOUND" } });
        if (url.searchParams.get("type") === "read") {
          if (url.pathname.endsWith("broken.png")) return route.fulfill({ contentType: "image/png", body: "invalid" });
          return route.fulfill({ contentType: "image/svg+xml", body: landscape });
        }
        if (url.pathname.endsWith("sunset.svg")) await sunsetMetadata.promise;
        const missing = /\/(lost\.pdf|summary\.xlsx|partial\.pdf|moved\.svg|preview\.png)$/.test(url.pathname) && !url.pathname.includes("/exports/");
        const status = missing || url.pathname.endsWith("package.json.bak") || url.pathname.endsWith("absent.zip") ? 404 : /blocked\.(pdf|png|ts)$/.test(url.pathname) ? 403 : 200;
        const size = url.pathname.endsWith("large.jpg") ? 10 * 1024 * 1024 + 1 : 2048;
        return route.fulfill({ status, json: { size } });
      }
      if (url.pathname.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(directory, path.basename(url.pathname))) });
      if (url.pathname === "/file-icons/material.svg") return route.fulfill({ contentType: "image/svg+xml", body: await readFile(path.join(repo, "public/file-icons/material.svg")) });
      if (url.pathname !== "/") return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}body{padding:24px;background:var(--bg);color:var(--text)}</style><div id="root"></div><script src="/bundle.js"></script></html>` });
    });
    await page.goto("http://cards.test/");
    const show = (texts, props, files) => page.evaluate(args => window.show(...args), [texts, props, files]);
    const opened = path => page.waitForFunction(path => window.opened.at(-1)?.path === path, path);
    const cards = page.locator(".replyCard");
    const description = "统一了字体、配色和页面布局";
    const target = "C:/My Project/绩效自评.pptx";
    const reply = [
      "已完成 [绩效自评.pptx](绩效自评.pptx) 的视觉规范化。",
      `[${description}](file:///c:/My%20Project/绩效自评.PPTX)，并导出 数据.csv 和 [修改说明](说明.md)。`,
    ];
    await show([reply[0]], { isStreaming: true });
    await page.getByRole("link", { name: "绩效自评.pptx" }).waitFor();
    assert.equal(await cards.count(), 0);
    await show(["中间结果 progress.pdf"], { intermediate: true }, ["progress.pdf"]);
    await page.getByRole("link", { name: "progress.pdf" }).waitFor();
    assert.equal(await cards.count(), 0);
    assert.equal(requests.length, 0);

    await show(["示例文件 `report.md` 和 future.pdf 尚未创建。"]);
    await page.getByText("future.pdf", { exact: true }).waitFor();
    assert.equal(await cards.count(), 0);
    assert.equal(await page.getByRole("link").count(), 0);
    assert.equal(requests.length, 0, "a mere mention does not probe the disk");
    assert.equal(searches.length, 0);

    await show(reply, {}, [target, "数据.csv", "说明.md"]);
    await cards.getByText("CSV · 2.0 KB").waitFor();
    if (process.env.PIORA_CARD_SCREENSHOTS) {
      for (const [theme, width] of [["light", 590], ["dark", 590], ["narrow", 350]]) {
        await page.setViewportSize({ width, height: 680 });
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.locator("body").screenshot({ animations: "disabled", path: path.join(process.env.PIORA_CARD_SCREENSHOTS, theme + ".png") });
      }
      await page.setViewportSize({ width: 680, height: 650 });
    }
    assert.equal(await cards.count(), 3);
    const ppt = cards.first();
    assert.equal(await ppt.locator(".replyName").textContent(), "绩效自评.pptx");
    assert.equal(await ppt.locator(".replySubtitle").textContent(), description);
    assert.equal(await ppt.getAttribute("title"), target);
    assert.equal(requests.length, 3);
    assert.ok(requests.every(url => url.search === "?type=meta&sessionId=test-session"));
    const link = page.getByRole("link", { name: "绩效自评.pptx" });
    assert.equal(await link.getAttribute("title"), target);
    await link.click();
    await opened(target);
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), { path: target, options: { sourceSessionId: "test-session" } });
    await page.getByRole("button", { name: "定位到文件卡片「绩效自评.pptx」", exact: true }).first().click();
    assert.equal(await ppt.evaluate(node => node === document.activeElement), true);
    await ppt.getByRole("button", { name: /返回正文/ }).click();
    assert.equal(await link.evaluate(node => node === document.activeElement), true);
    await page.getByRole("button", { name: /定位到文件卡片.*PPTX/ }).click();
    await ppt.getByRole("button", { name: /返回正文/ }).click();
    assert.equal(await page.getByRole("link", { name: description }).evaluate(node => node === document.activeElement), true);
    await ppt.getByRole("button", { name: "预览", exact: true }).click();
    await page.waitForFunction(() => window.opened.at(-1)?.options?.modeHint === "preview");
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), { path: target, options: { sourceSessionId: "test-session", modeHint: "preview" } });
    await ppt.getByRole("button", { name: "文件操作" }).click();
    if (process.env.PIORA_CARD_SCREENSHOTS) {
      await page.locator("body").screenshot({ animations: "disabled", path: path.join(process.env.PIORA_CARD_SCREENSHOTS, "menu.png") });
    }
    await page.getByRole("menuitem", { name: "在 Piora 中预览" }).click();
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), { path: target, options: { sourceSessionId: "test-session", preferBuiltIn: true, modeHint: "preview" } });

    await show(["[很长的输出文件名](reports/" + "annual-report-".repeat(8) + ".html) 和 [lost.pdf](lost.pdf)、blocked.pdf。"], {}, ["blocked.pdf"]);
    await cards.getByText("引用的文件在此路径下不存在。").waitFor();
    await cards.getByText("无权访问此文件。").waitFor();
    assert.equal(await cards.count(), 3);
    assert.deepEqual(searches, [["C:/My Project", "lost.pdf"]], "denied files cannot be substituted");
    await page.setViewportSize({ width: 320, height: 720 });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await cards.first().locator(".replyName").evaluate(node => node.scrollWidth > node.clientWidth));
    await show(["定位 `src/main.ts:12`、guide.md:42、[网页](https://example.org/doc.pdf) 和 `../outside.pdf`。"]);
    await page.getByRole("link", { name: "src/main.ts:12" }).click();
    await page.waitForFunction(() => window.opened.at(-1)?.path === "C:/My Project/src/main.ts:12");
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), "C:/My Project/src/main.ts:12");
    assert.equal(await cards.count(), 0);
    await show(["[查看表格][result]\n\n[result]: docs/Annual%20Sales.xlsx"]);
    await cards.getByText("Annual Sales.xlsx").waitFor();
    await cards.getByRole("button", { name: "预览", exact: true }).click();
    await opened("C:/My Project/docs/Annual Sales.xlsx");
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), "C:/My Project/docs/Annual Sales.xlsx");
    await show(["正文 ".repeat(12000) + "\n\n长回复 ![海报](C:/My%20Project/poster.png) 和 [成品](poster.png)"]);
    await cards.getByText("poster.png").waitFor();
    assert.equal(await cards.locator(".replySubtitle").textContent(), "海报");
    assert.equal(await page.getByRole("img", { name: "海报" }).getAttribute("src"), "/api/files/C%3A/My%20Project/poster.png?type=read&sessionId=test-session");
    assert.equal(await cards.count(), 1);
    const thumb = cards.locator(".replyIcon img");
    const preview = page.locator(".replyImagePreview img");
    assert.equal(await thumb.count(), 0, "offscreen cards wait for visibility");
    await cards.scrollIntoViewIfNeeded();
    await thumb.evaluate(img => img.decode());
    await thumb.hover();
    await preview.waitFor();
    const bounds = await preview.boundingBox();
    assert.ok(bounds.width > 180 && bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.y >= 0 && bounds.y + bounds.height <= 720);
    await page.evaluate(() => window.scrollTo(0, 0));
    await preview.waitFor({ state: "hidden" });

    await page.setViewportSize({ width: 860, height: 550 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await show(["已导出 [山间落日](sunset.svg) 和 [配色说明](palette.md)。"]);
    const imageCard = cards.filter({ hasText: "sunset.svg" });
    await imageCard.locator(".replyName").hover();
    assert.equal(await preview.count(), 0, "wait for metadata even if the pointer is already over the card");
    sunsetMetadata.resolve();
    await imageCard.locator(".replyIcon img").evaluate(img => img.decode());
    const src = "/api/files/C%3A/My%20Project/sunset.svg?type=read&sessionId=test-session";
    assert.equal(await thumb.getAttribute("src"), src);
    assert.equal(await thumb.getAttribute("alt"), "");
    await preview.evaluate(img => img.decode());
    assert.equal(await preview.getAttribute("src"), src);
    assert.equal(await preview.evaluate(img => getComputedStyle(img).pointerEvents), "none");
    const cardBox = await imageCard.boundingBox();
    const hoverBox = await page.locator(".replyImagePreview").boundingBox();
    assert.ok(hoverBox.y >= cardBox.y + cardBox.height || hoverBox.y + hoverBox.height <= cardBox.y ||
      hoverBox.x >= cardBox.x + cardBox.width || hoverBox.x + hoverBox.width <= cardBox.x, "preview leaves the card controls visible");
    if (process.env.PIORA_CARD_SCREENSHOTS) {
      await page.screenshot({ animations: "disabled", path: path.join(process.env.PIORA_CARD_SCREENSHOTS, "image-hover.png") });
    }
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.aborts), 0, "Escape only closes the preview");
    await page.mouse.move(0, 0);
    await thumb.hover();
    await preview.waitFor();
    await imageCard.getByRole("button", { name: "文件操作" }).hover();
    await preview.waitFor({ state: "hidden" });
    await thumb.hover();
    await preview.waitFor();
    await thumb.click();
    await preview.waitFor({ state: "hidden" });
    await opened("C:/My Project/sunset.svg");
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), { path: "C:/My Project/sunset.svg", options: { sourceSessionId: "test-session", modeHint: "preview" } });

    const invalid = page.waitForResponse(response => response.url().includes("broken.png?type=read"));
    await show(["blocked.png、large.jpg、broken.png、[共享图片](file://server/share/remote.png)。"], {}, ["blocked.png", "large.jpg", "broken.png"]);
    await invalid;
    await cards.getByText("无权访问此文件。").waitFor();
    await cards.getByText("JPG · 10.0 MB").waitFor();
    await cards.filter({ hasText: "broken.png" }).locator(".replyIcon img").waitFor({ state: "detached" });
    await cards.filter({ hasText: "broken.png" }).locator(".replyIcon svg").waitFor();
    assert.equal(await cards.locator('.replyIcon [data-file-icon="image"]').count(), 4);
    assert.equal(await thumb.count(), 0);
    assert.ok(!requests.some(url => url.pathname.endsWith("remote.png") ||
      (/\/(blocked\.png|large\.jpg)$/.test(url.pathname) && url.searchParams.get("type") === "read")));

    await show(["[表格](summary.xlsx) 和 [插图](moved.svg) 以及 [partial.pdf](partial.pdf)"]);
    const oldCount = await page.evaluate(() => window.opened.length);
    const sheet = cards.filter({ hasText: "summary.xlsx" });
    await sheet.getByRole("button", { name: "预览", exact: true }).click();
    assert.equal(await page.evaluate(() => window.opened.length), oldCount, "wait for the in-flight recovery before opening");
    releaseSearch.resolve();
    await page.waitForFunction(n => window.opened.length > n, oldCount);
    const actual = "C:/My Project/exports/summary.xlsx";
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), { path: actual, options: { sourceSessionId: "test-session", modeHint: "preview" } });
    assert.equal(await sheet.getAttribute("data-chat-file-path"), actual);
    assert.equal(await sheet.getAttribute("title"), actual);
    assert.equal(searches.filter(([, name]) => name === "summary.xlsx").length, 1);
    await page.getByRole("link", { name: "表格", exact: true }).click();
    await page.waitForFunction(n => window.opened.length === n + 2, oldCount);
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), actual);
    await thumb.evaluate(img => img.decode());
    assert.equal(await thumb.getAttribute("src"), "/api/files/C%3A/My%20Project/exports/moved.svg?type=read&sessionId=test-session");
    await cards.filter({ hasText: "moved.svg" }).getByRole("button", { name: "文件操作" }).click();
    await page.getByRole("menuitem", { name: "在 Piora 中预览" }).click();
    assert.deepEqual(await page.evaluate(() => window.opened.at(-1)), {
      path: "C:/My Project/exports/moved.svg", options: { sourceSessionId: "test-session", preferBuiltIn: true, modeHint: "preview" },
    });
    const partial = cards.filter({ hasText: "partial.pdf" });
    await partial.getByText("选择要打开的文件", { exact: true }).waitFor();
    await partial.getByRole("button", { name: "预览", exact: true }).click();
    await partial.getByRole("button", { name: "exports/partial.pdf", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.opened.length), oldCount + 3, "a truncated search cannot auto-open its first match");
    assert.equal(await cards.locator("[data-error]").count(), 0);
    await show(["[图标](T://polaris_logo//preview-icon.png) [同一张](t:/POLARIS_LOGO/PREVIEW-ICON.PNG) [简写](preview.png)"], { cwd: "T:/" });
    const rootImage = cards.filter({ hasText: "preview-icon.png" });
    await rootImage.locator("img").waitFor();
    assert.equal(await rootImage.getAttribute("data-chat-file-path"), "T:/polaris_logo/preview-icon.png");
    await rootImage.locator(".replyDetails").click();
    await opened("T:/polaris_logo/preview-icon.png");
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), "T:/polaris_logo/preview-icon.png");
    const recovered = cards.filter({ hasText: "preview.png" });
    await recovered.locator("img").waitFor();
    await recovered.getByRole("button", { name: "预览", exact: true }).click();
    await opened("T:/exports/preview.png");
    assert.equal(await page.evaluate(() => window.opened.at(-1).path), "T:/exports/preview.png");
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.locator("[data-error], [role=group]").count(), 0);
    assert.deepEqual(searches.at(-1), ["T:/", "preview.png"]);
    const beforeTools = searches.length;
    const realPath = "D:/交付 项目/result.md";
    await show(["查看 [短名称](result.md) 和 `result.md`，见 result.md:8:4。"], {}, [realPath]);
    await cards.getByText("result.md", { exact: true }).waitFor();
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.getAttribute("data-chat-file-path"), realPath);
    await page.getByRole("link", { name: "短名称" }).click();
    await opened(realPath);
    await page.getByRole("link", { name: "result.md:8:4" }).click();
    await opened(realPath + ":8:4");
    const beforeRemoval = await page.evaluate(() => window.opened.length);
    removed = true;
    await cards.getByRole("button", { name: "预览", exact: true }).click();
    await cards.getByText("引用的文件在此路径下不存在。").waitFor();
    assert.equal(await page.evaluate(() => window.opened.length), beforeRemoval);
    assert.equal(searches.length, beforeTools, "a stale tool path is never replaced with a namesake");
    removed = false;
    await show(["查看 result.md 或 [根目录](./result.md)"], {}, [realPath, "C:/My Project/other/result.md"]);
    await cards.getByText("选择要打开的文件").waitFor();
    assert.equal(await cards.count(), 2, "an explicit path and an ambiguous bare name have distinct cards");
    await page.getByRole("link", { name: "result.md", exact: true }).click();
    const choices = cards.getByRole("group");
    await choices.getByRole("button", { name: realPath }).waitFor();
    assert.equal(await page.evaluate(() => window.opened.length), beforeRemoval);
    await choices.getByRole("button", { name: "other/result.md" }).click();
    await opened("C:/My Project/other/result.md");
    removed = true;
    const selected = page.locator('.replyCard[data-chat-file-path="C:/My Project/other/result.md"] .replyDetails');
    await selected.click();
    await selected.getByText("引用的文件在此路径下不存在。").waitFor();
    const retry = page.waitForResponse(response => response.url().includes("/other/result.md?type=meta"));
    await page.getByRole("link", { name: "result.md", exact: true }).click();
    assert.equal((await retry).status(), 404);
    assert.equal(await choices.count(), 0);
    assert.equal(await page.evaluate(() => window.opened.length), beforeRemoval + 1);
    removed = false;
    await page.getByRole("link", { name: "根目录", exact: true }).click();
    await opened("C:/My Project/result.md");
    assert.equal(searches.length, beforeTools);
    const beforeMissing = await page.evaluate(() => window.opened.length);
    await show(["打包成 `<target>_ut.zip`、`{name}.zip` 或 `*.zip`，查看 `calib_coverage/index.html`。"]);
    assert.equal(await cards.count(), 1);
    await page.getByRole("link", { name: "calib_coverage/index.html" }).waitFor();
    assert.equal(await page.getByRole("link", { name: /\.zip/ }).count(), 0);
    if (process.env.PIORA_ISSUE_SCREENSHOTS) await page.locator(".markdown-assistant-message").first().screenshot({ path: path.join(process.env.PIORA_ISSUE_SCREENSHOTS, "883-template.png") });
    await show(["[压缩包](out/absent.zip)"], { intermediate: true });
    await page.getByRole("link", { name: "压缩包" }).click();
    await page.locator(".reply-file-chip[data-error='fileReference.missing'] [role=status]").waitFor();
    assert.equal(await page.evaluate(() => window.opened.length), beforeMissing, "missing archives cannot reach the native opener");
    await show(["[模板压缩包](out/%3Ctarget%3E_ut.zip) 和 ![模板图片](out/{name}.png)，[网页](https://example.org/a?q=demo.zip)"]);
    await page.getByText(/模板压缩包.*模板图片/).first().waitFor();
    assert.equal(await page.getByRole("link", { name: "模板压缩包" }).count(), 0);
    assert.equal(await page.getByRole("img", { name: "模板图片" }).count(), 0);
    assert.equal(await page.getByRole("link", { name: "网页" }).getAttribute("href"), "https://example.org/a?q=demo.zip");
    await show(["[压缩包](out/absent.zip)"]);
    await cards.getByText("引用的文件在此路径下不存在。").waitFor();
    await page.getByRole("link", { name: "压缩包" }).click();
    await page.waitForFunction(() => document.activeElement?.classList.contains("replyCard"));
    assert.equal(await page.evaluate(() => window.opened.length), beforeMissing);
    assert.equal(searches.length, beforeTools, "missing archives cannot be replaced by a namesake");
    await show(["建议改名为 `D:\\package.json.bak`"]);
    await page.getByRole("link", { name: "D:\\package.json.bak", exact: true }).click();
    await page.locator(".reply-file-chip[data-error='fileReference.missing'] [role=status]").waitFor();
    await show([], { message: { role: "assistant", content: [{ type: "thinking", thinking: "检查 `src/blocked.ts` 和 `src/ok.ts:5`" }] }, isStreaming: true });
    const thinking = page.locator(".markdown-thinking");
    await thinking.getByRole("link", { name: "src/blocked.ts" }).click();
    await thinking.locator("[data-error='fileReference.denied'] [role=status]").waitFor();
    assert.equal(await page.evaluate(() => window.opened.length), beforeMissing);
    await thinking.getByRole("link", { name: "src/ok.ts:5" }).click();
    await page.waitForFunction(() => window.opened.at(-1)?.path === "C:/My Project/src/ok.ts:5");
    assert.equal(requests.at(-1).searchParams.get("sessionId"), "test-session");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.ok(path.resolve(directory).startsWith(path.join(path.resolve(tmpdir()), "piora-reply-files-")));
    await rm(directory, { recursive: true, force: true });
  }
});
