import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "..");

test("chat HTML cards open a Mermaid-style modal dialog while disk HTML links preview in the right panel", { timeout: 120000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-html-chat-preview-"));
  let browser;
  try {
    await writeFile(
      path.join(root, "loader.cjs"),
      `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
    );
    await writeFile(
      path.join(root, "css.cjs"),
      'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))',
    );
    await writeFile(
      path.join(root, "stubs.tsx"),
      'export const useTheme=()=>({isDark:false});',
    );
    await writeFile(
      path.join(root, "entry.tsx"),
      `import React, { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { MarkdownBody } from "@/components/MarkdownBody";
import { TurnFileProvider } from "@/components/message-view/TurnFileContext";
import { FileViewer } from "@/components/FileViewer";
import { HtmlPreviewProvider, type InlineHtmlPreviewPayload } from "@/components/file-viewer/HtmlPreviewProvider";
import { InlineHtmlViewer } from "@/components/file-viewer/InlineHtmlViewer";
import type { Tab } from "@/components/TabBar";
import { shouldDefaultChatFileToPreview } from "@/lib/file-preview/html-preview";
import { openFileTab, updateInlineHtmlTab } from "@/lib/file-tabs";
import { resolveFileReferenceTarget } from "@/lib/file-references";

function Fixture() {
  const [markdown, setMarkdown] = useState([
    "报告已生成：report.html，可直接点击查看。",
    "带行号引用：[report source](report.html:1)。",
    "新文件行号引用：[fresh source](fresh-line.html:1)。",
    "",
    "\`\`\`html",
    "<!doctype html>",
    "<html><head><title>季度看板</title></head><body><h1>Revenue 120%</h1></body></html>",
    "\`\`\`",
    "",
    "\`\`\`html",
    "<button class=\\"cta\\">Inline Snippet</button>",
    "\`\`\`",
  ].join("\\n"));
  const [streaming, setStreaming] = useState(false);
  const [cwd, setCwd] = useState<string | undefined>("/project");
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const openDiskFile = useCallback((filePath: string, options?: { modeHint?: "diff" | "preview"; line?: number }) => {
    const id = "file:" + filePath;
    setTabs((prev) => openFileTab(prev, {
      id,
      label: filePath.split("/").pop() || filePath,
      filePath,
      cwd: "/project",
    }, options));
    setActiveId(id);
  }, []);

  const handleOpenChatFile = useCallback((rawPath: string) => {
    const ref = resolveFileReferenceTarget(rawPath, "/project");
    if (!ref) return;
    openDiskFile(ref.filePath, {
      modeHint: shouldDefaultChatFileToPreview(ref.filePath, ref.line) ? "preview" : undefined,
      line: ref.line,
    });
  }, [openDiskFile]);

  const openHtmlPreview = useCallback((payload: InlineHtmlPreviewPayload) => {
    setTabs((prev) => updateInlineHtmlTab(prev, payload, true));
    setActiveId(payload.id);
  }, []);

  const syncHtmlPreview = useCallback((payload: InlineHtmlPreviewPayload) => {
    setTabs((prev) => updateInlineHtmlTab(prev, payload, false));
  }, []);

  (window as unknown as Record<string, unknown>).setFixtureMarkdown = setMarkdown;
  (window as unknown as Record<string, unknown>).setFixtureStreaming = setStreaming;
  (window as unknown as Record<string, unknown>).setFixtureCwd = setCwd;
  (window as unknown as Record<string, unknown>).openFromExplorer = (filePath: string) => openDiskFile(filePath);
  (window as unknown as Record<string, unknown>).openFromChat = (rawPath: string) => handleOpenChatFile(rawPath);

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const activePreviewId = activeTab?.kind === "inline-html" ? activeTab.id : null;
  const openPreviewIds = new Set(tabs.filter((tab) => tab.kind === "inline-html").map((tab) => tab.id));

  return (
    <HtmlPreviewProvider openHtmlPreview={openHtmlPreview} syncHtmlPreview={syncHtmlPreview} openPreviewIds={openPreviewIds} activePreviewId={activePreviewId}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", height: "100%" }}>
        <div id="chat" style={{ overflow: "auto", padding: 16 }}>
          <TurnFileProvider files={new Map([["report.html", ["/project/report.html"]]])}>
          <MarkdownBody className="markdown-assistant-message" cwd={cwd} isStreaming={streaming} onOpenFile={handleOpenChatFile}>
            {markdown}
          </MarkdownBody>
          </TurnFileProvider>
        </div>
        <div id="right-panel" style={{ position: "relative", borderLeft: "1px solid #ccc", minHeight: 0, height: "100%" }}>
          {tabs.map((tab) => {
            const selected = tab.id === activeId;
            return (
              <div key={tab.id} style={{ position: "absolute", inset: 0, display: selected ? "block" : "none" }}>
                {tab.kind === "inline-html" ? (
                  <InlineHtmlViewer title={tab.label} content={tab.inlineHtml ?? ""} displayModeKey={tab.displayModeKey} active={selected} />
                ) : (
                  <FileViewer
                    filePath={tab.filePath}
                    cwd={tab.cwd}
                    initialDisplayMode={tab.initialDisplayMode}
                    displayModeKey={tab.displayModeKey}
                    revealLine={tab.revealLine}
                    revealKey={tab.revealKey}
                    active={selected}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </HtmlPreviewProvider>
  );
}

createRoot(document.getElementById("root")!).render(<I18nProvider><Fixture /></I18nProvider>);`,
    );

    const compiler = webpack({
      mode: "development",
      target: "web",
      devtool: false,
      entry: path.join(root, "entry.tsx"),
      output: { path: root, filename: "bundle.js", publicPath: "/" },
      resolve: {
        extensions: [".tsx", ".ts", ".js"],
        modules: [path.join(repo, "node_modules"), "node_modules"],
        alias: { "@/hooks/useTheme": path.join(root, "stubs.tsx"), "@": repo },
      },
      module: {
        rules: [
          { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") },
          { test: /\.css$/, use: path.join(root, "css.cjs") },
        ],
      },
    });
    await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => (
      error || stats.hasErrors() ? reject(error || new Error(stats.toString({ all: false, errors: true }))) : resolve()
    ))));

    const diskHtml = `<!doctype html><html><head><title>Disk Report</title>
      <link rel="stylesheet" href="样式 表/gcov.css?v=1"></head>
      <body><h1>Hello Disk HTML</h1><h2>覆盖率报告</h2>
        <table><thead><tr><th>目录</th><th>行覆盖率</th><th>已覆盖</th></tr></thead>
        <tbody><tr><td>src / viewer</td><td><img src="emerald.png" width="124" height="16"></td><td>96%</td></tr>
          <tr><td>src / workspace</td><td><img src="子目录/进度%20条.png" width="96" height="16"></td><td>74%</td></tr>
          <tr><td>src / parser</td><td><img src="./emerald.png" width="117" height="16"></td><td>91%</td></tr>
        </tbody></table></body></html>`;
    const requestedAssets = [];
    const css = (await Promise.all([
      "app/globals.css",
      "components/FileEditor.module.css",
      "components/FileCodeEditor.css",
      "components/EditorSearch.css",
      "components/file-viewer/HtmlPreviewPane.module.css",
      "components/file-viewer/HtmlPreviewDialog.module.css",
      "components/file-viewer/HtmlExportActions.module.css",
      "components/file-viewer/HtmlCodeBlock.module.css",
    ].map((file) => readFile(path.join(repo, file), "utf8"))))
      .join("\n")
      .replace(/:global\(([^)]+)\)/g, "$1")
      .replace(/^@import.*$/gm, "");

    browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true });
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      if (window === window.top) {
        localStorage.setItem("pi-locale", "zh-CN");
        const ClipboardItemClass = window.ClipboardItem;
        window.ClipboardItem = class extends ClipboardItemClass {
          constructor(items) {
            super(items);
            window.__copyUsesPromise = items["image/png"] instanceof Promise;
          }
        };
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => { window.__copiedHtml = text; },
            write: async (items) => {
              window.__copyHasActivation = navigator.userActivation.isActive;
              if (window.__rejectClipboard) throw new DOMException("Fixture clipboard denied", "NotAllowedError");
              const first = items[0];
              const blob = await first.getType("image/png");
              window.__copiedPngSize = blob.size;
              window.__copiedPngType = blob.type;
            },
          },
        });
        window.EventSource = class { addEventListener() {} close() {} };
      }
    });
    const pngFixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0aUAAAAASUVORK5CYII=", "base64");
    let waitForExport;
    let respondStatus;
    await page.route("https://html-chat-preview.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) {
        return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      }
      if (url.pathname === "/api/html-preview/export") {
        const body = JSON.parse(route.request().postData() || "{}");
        if (waitForExport) await waitForExport;
        if (respondStatus) return route.fulfill({ status: respondStatus, json: { error: "Fixture export unavailable" } });
        if (body.format === "png") {
          return route.fulfill({
            status: 200,
            contentType: "image/png",
            headers: { "X-Piora-Export-Width": String(body.width || 1120) },
            body: pngFixture,
          });
        }
        return route.fulfill({
          status: 200,
          contentType: "image/svg+xml; charset=utf-8",
          headers: {
            "X-Piora-Svg-Kind": "foreign-object",
            "X-Piora-Svg-Warnings": "foreign-object",
          },
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="400"><foreignObject width="390" height="400"></foreignObject></svg>',
        });
      }
      if (url.pathname.startsWith("/api/files/")) {
        const asset = url.searchParams.get("htmlAsset");
        if (asset) {
          requestedAssets.push(asset);
          if (asset === "样式 表/gcov.css") return route.fulfill({ body: `
            body {font:15px system-ui;margin:32px;color:#223c56}
            h1 {font-size:18px;color:#396681} h2 {font-size:26px}
            table {border-collapse:collapse;width:100%} td,th {text-align:left;padding:14px 8px}
            th {background:#e7eff6} td {border-bottom:1px solid #dce6ed}
            img {background-image:url("../glass.png");filter:brightness(0) saturate(100%) invert(58%) sepia(87%) saturate(360%) hue-rotate(113deg);border-radius:4px}
          `, contentType: "application/octet-stream" });
          if (["emerald.png", "glass.png", "子目录/进度 条.png"].includes(asset)) {
            return route.fulfill({ body: pngFixture, contentType: "application/octet-stream" });
          }
          return route.fulfill({ status: 404 });
        }
        return route.fulfill({ json: { content: diskHtml, language: "html", size: diskHtml.length, version: "v1", mtime: "2026-12-09T00:00:00Z" } });
      }
      if (url.pathname.startsWith("/api/")) {
        return route.fulfill({ json: { supported: false } });
      }
      if (url.pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta charset="utf-8"><style>${css}html,body,#root{height:100%;margin:0}</style><div id="root"></div><script src="/bundle.js"></script>`,
        });
      }
      return route.fulfill({ status: 404, body: "" });
    });

    await page.goto("https://html-chat-preview.test/");

    // 1. Standalone HTML code block renders as a clickable artifact card and opens a modal dialog on click.
    const artifactTrigger = page.locator('[data-html-preview-trigger="card"]');
    await artifactTrigger.waitFor();
    assert.match(await artifactTrigger.textContent(), /季度看板/);
    await artifactTrigger.click();

    const dialog = page.locator('dialog[open][data-html-preview-dialog="true"]');
    await dialog.waitFor();
    assert.equal(await page.locator('[data-inline-html-viewer="true"]').count(), 0, "default click opens the modal without crowding the right panel");
    const dialogFrame = dialog.locator("iframe");
    await dialogFrame.waitFor();
    const dialogSandbox = await dialogFrame.getAttribute("sandbox");
    assert.equal(dialogSandbox, "allow-scripts");
    assert.match(await dialogFrame.getAttribute("srcdoc") ?? "", /Revenue 120%/);

    // Dragging an edge handle resizes the centered dialog smoothly even over the iframe without closing it.
    const beforeResize = await dialog.boundingBox();
    assert.equal(await dialog.locator("[data-html-resize-handle]").count(), 8);
    const eastHandle = await dialog.locator('[data-html-resize-handle="e"]').boundingBox();
    await page.mouse.move(eastHandle.x + eastHandle.width / 2, eastHandle.y + eastHandle.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('dialog[open] iframe')).pointerEvents === "none");
    await page.mouse.move(eastHandle.x + eastHandle.width / 2 - 40, eastHandle.y + eastHandle.height / 2, { steps: 5 });
    await page.mouse.up();
    const afterResize = await dialog.boundingBox();
    assert.ok(afterResize.width < beforeResize.width - 20, `expected east drag to shrink width (${beforeResize.width} -> ${afterResize.width})`);
    assert.equal(await dialog.count(), 1, "finishing a resize drag must keep the dialog open");
    assert.equal(await dialogFrame.evaluate((frame) => getComputedStyle(frame).pointerEvents), "auto");
    const corner = await dialog.locator('[data-html-resize-handle="se"]').boundingBox();
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(1198, 758, { steps: 6 });
    await page.mouse.up();
    assert.equal(await dialog.count(), 1, "releasing a corner resize over the backdrop keeps the dialog open");

    // Maximize/restore, mobile viewport, copy, download, reload, dark mode canvas, and source view work inside the dialog.
    await dialog.getByRole("button", { name: "最大化预览窗口" }).click();
    assert.equal(await dialog.getAttribute("data-maximized"), "true");
    await dialog.getByRole("button", { name: "还原预览窗口" }).click();
    assert.equal(await dialog.getAttribute("data-maximized"), null);

    await dialog.getByRole("button", { name: "移动端宽度（390px）" }).click();
    assert.equal(await dialog.locator('[data-viewport="mobile"]').count(), 1);
    assert.equal(await dialog.locator(".frameWrap").evaluate((element) => element.getBoundingClientRect().width), 390);
    await dialog.getByRole("button", { name: "复制 HTML" }).click();
    assert.match(await page.evaluate(() => window.__copiedHtml), /Revenue 120%/);

    // 1-click Copy PNG uses the active 390px viewport width and writes image/png to clipboard.
    let releasePng;
    waitForExport = new Promise((resolve) => { releasePng = resolve; });
    const [copyPngReq] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith("/api/html-preview/export") && req.method() === "POST"),
      dialog.getByRole("button", { name: "复制图片（PNG）" }).click(),
    ]);
    assert.deepEqual(JSON.parse(copyPngReq.postData() || "{}").width, 390);
    assert.deepEqual(await page.evaluate(() => ({
      usesPromise: window.__copyUsesPromise,
      hasActivation: window.__copyHasActivation,
      copied: window.__copiedPngSize,
    })), { usesPromise: true, hasActivation: true, copied: undefined });
    releasePng();
    waitForExport = undefined;
    await page.waitForFunction(() => (window.__copiedPngSize || 0) > 0);
    assert.equal(await page.evaluate(() => window.__copiedPngType), "image/png");

    // Export dropdown opens above the Top-Layer dialog and supports PNG, SVG (with notice), and HTML downloads.
    const exportTrigger = dialog.getByRole("button", { name: "导出预览" });
    const exportMenu = dialog.locator('[data-html-export-menu="true"]');
    await exportTrigger.press("ArrowUp");
    await exportMenu.locator('[data-html-export-item="html"]:focus').waitFor();
    await page.keyboard.press("Home");
    await exportMenu.locator('[data-html-export-item="png"]:focus').waitFor();
    await page.keyboard.press("ArrowDown");
    await exportMenu.locator('[data-html-export-item="svg"]:focus').waitFor();
    await page.keyboard.press("Escape");
    await exportMenu.waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 1);
    assert.equal(await exportTrigger.evaluate((button) => button === document.activeElement), true);

    await exportTrigger.click();
    await exportMenu.waitFor();
    assert.equal(await exportMenu.evaluate((menu) => menu.parentElement.tagName), "DIALOG");
    const [pngDownload] = await Promise.all([
      page.waitForEvent("download"),
      exportMenu.getByRole("menuitem", { name: "导出 PNG（整页长图）" }).click(),
    ]);
    assert.equal(pngDownload.suggestedFilename(), "季度看板.png");

    await dialog.getByRole("button", { name: "导出预览" }).click();
    await exportMenu.waitFor();
    const [svgDownload] = await Promise.all([
      page.waitForEvent("download"),
      exportMenu.getByRole("menuitem", { name: "导出 SVG（保留 CSS/SMIL 动画）" }).click(),
    ]);
    assert.equal(svgDownload.suggestedFilename(), "季度看板.svg");
    const svgNotice = dialog.getByRole("status").filter({ hasText: "SVG 已导出" });
    await svgNotice.waitFor();
    await dialog.locator('[data-in-dialog="true"]').getByRole("button", { name: "关闭" }).click();

    await dialog.getByRole("button", { name: "导出预览" }).click();
    await exportMenu.waitFor();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      exportMenu.getByRole("menuitem", { name: "下载 HTML" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "季度看板.html");

    respondStatus = 429;
    await exportTrigger.click();
    await exportMenu.locator('[data-html-export-item="png"]').click();
    const exportFailure = dialog.getByRole("status").filter({ hasText: "已有两项导出正在运行" });
    await exportFailure.waitFor();
    await dialog.locator('[data-in-dialog="true"]').getByRole("button", { name: "关闭" }).click();
    respondStatus = undefined;

    await page.evaluate(() => { window.__rejectClipboard = true; });
    await dialog.locator('[data-html-export-action="copy-png"]').click();
    await dialog.getByRole("status").filter({ hasText: "导出失败" }).waitFor();
    await page.evaluate(() => { window.__rejectClipboard = false; });
    await dialogFrame.evaluate((frame) => { frame.dataset.reloadCheck = "stale"; });
    await dialog.getByRole("button", { name: "重新加载预览" }).click();
    assert.equal(await dialog.locator("iframe").getAttribute("data-reload-check"), null);
    await page.locator("html").evaluate((element) => element.classList.add("dark"));
    assert.equal(await dialog.locator("iframe").evaluate((frame) => getComputedStyle(frame).backgroundColor), "rgb(255, 255, 255)");
    await dialog.getByRole("button", { name: "自适应宽度" }).click();
    assert.equal(await dialog.locator('[data-viewport="full"]').count(), 1);
    await dialog.getByRole("button", { name: "源代码", exact: true }).click();
    await dialog.locator(".file-source-line").first().waitFor();
    await dialog.getByRole("button", { name: "预览", exact: true }).click();
    await dialog.locator("iframe").waitFor();

    // Pressing Escape closes the dialog and restores focus to the card trigger.
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-html-preview-trigger")), "card");

    await artifactTrigger.click();
    await dialog.waitFor();
    await page.mouse.click(4, 4);
    await dialog.waitFor({ state: "detached" });
    assert.equal(await artifactTrigger.evaluate((button) => button === document.activeElement), true);

    // Reopening the dialog and docking into the side panel closes the modal and reuses the right-panel InlineHtmlViewer.
    await artifactTrigger.click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "在右侧面板预览" }).click();
    await dialog.waitFor({ state: "detached" });

    const inlineViewer = page.locator('[data-inline-html-viewer="true"]');
    await inlineViewer.waitFor();
    const inlineFrame = inlineViewer.locator("iframe");
    await inlineFrame.waitFor();
    assert.equal(await inlineFrame.getAttribute("sandbox"), "allow-scripts");
    await inlineViewer.getByRole("button", { name: "导出预览" }).click();
    const viewerMenu = page.locator('body > [data-html-export-menu="true"]');
    await viewerMenu.waitFor();
    await page.keyboard.press("Escape");
    await viewerMenu.waitFor({ state: "detached" });
    assert.match(await inlineFrame.getAttribute("srcdoc") ?? "", /Revenue 120%/);

    // Expand source inline on the artifact card.
    await page.locator('[data-html-artifact-card="true"]').getByRole("button", { name: "查看源码" }).click();
    assert.equal(await page.locator('[data-html-artifact-card="true"] .markdown-code-block').count(), 1);

    // 2. Short inline HTML snippet stays as a CodeBlock whose Preview button opens the modal dialog.
    const snippetPreview = page.locator('[data-html-preview-trigger="inline"]');
    await snippetPreview.waitFor();
    await snippetPreview.click();
    await dialog.waitFor();
    assert.match(await dialog.locator("iframe").getAttribute("srcdoc") ?? "", /Inline Snippet/);
    await dialog.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached" });

    // 3. Clicking a bare .html filename in chat opens the disk file directly in preview mode (no editor flash).
    const chatHtmlLink = page.locator("#chat a", { hasText: "report.html" });
    await chatHtmlLink.waitFor();
    await chatHtmlLink.click();
    const activePanel = page.locator("#right-panel > div").filter({ visible: true });
    // The previous inline preview also has an iframe until the file check finishes.
    await activePanel.locator(".file-viewer-path").filter({ hasText: /^report\.html$/ }).waitFor();
    const rightFrame = activePanel.locator("[data-html-preview-pane='true'] iframe");
    await rightFrame.waitFor();
    assert.equal(await activePanel.locator(".cm-content").count(), 0);
    assert.equal(await activePanel.getByRole("button", { name: "预览", exact: true }).getAttribute("aria-pressed"), "true");
    assert.match(await rightFrame.getAttribute("srcdoc") ?? "", /Hello Disk HTML/);
    assert.equal(await rightFrame.getAttribute("sandbox"), "allow-scripts");
    const report = rightFrame.contentFrame();
    await report.locator("tbody img").first().waitFor();
    await report.locator("tbody img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
    assert.deepEqual(await report.locator("tbody img").evaluateAll(images => images.map(image => image.naturalWidth)), [1, 1, 1]);
    assert.match(await report.locator("tbody img").first().evaluate(image => getComputedStyle(image).backgroundImage), /data:image\/png/);
    assert.equal(await report.locator("body").evaluate(body => getComputedStyle(body).color), "rgb(34, 60, 86)");
    assert.deepEqual(requestedAssets.sort(), ["emerald.png", "glass.png", "子目录/进度 条.png", "样式 表/gcov.css"].sort());
    if (process.env.PIORA_HTML_PREVIEW_SCREENSHOT) {
      await activePanel.screenshot({ path: process.env.PIORA_HTML_PREVIEW_SCREENSHOT });
    }

    // 4. Switching the open .html tab to edit mode and clicking the chat link again switches back to preview.
    await activePanel.getByRole("button", { name: "直接编辑文件", exact: true }).click();
    await activePanel.locator(".cm-scroller").waitFor();
    await chatHtmlLink.click();
    await rightFrame.waitFor();
    assert.equal(await activePanel.getByRole("button", { name: "预览", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await activePanel.locator(".cm-content").count(), 0, "reopening from chat switches without showing the editor");

    // 5. Opening a disk .html file from the File Explorer stays in edit mode by default.
    await page.evaluate(() => window.openFromExplorer("/project/explorer-only.html"));
    const visiblePanel = page.locator("#right-panel > div").filter({ visible: true });
    await visiblePanel.locator(".cm-scroller").waitFor();
    assert.equal(await visiblePanel.getByRole("button", { name: "直接编辑文件", exact: true }).getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-inline-html-viewer="true"] iframe').count(), 0, "inactive preview tabs stop running their sandboxes");

    // 6. A line suffix opens source/editor mode instead of preview.
    await page.getByRole("link", { name: "report source", exact: true }).click();
    await page.waitForFunction(() => {
      const panel = [...document.querySelectorAll("#right-panel > div")].find((element) => element.style.display === "block");
      return panel?.querySelector('button[aria-label="源代码"]')?.getAttribute("aria-pressed") === "true";
    });
    const locatedSource = await page.locator("#right-panel").evaluate((root) => {
      const panel = [...root.children].find((element) => element.style.display === "block");
      return {
        sourcePressed: panel?.querySelector('button[aria-label="源代码"]')?.getAttribute("aria-pressed"),
        previewCount: panel?.querySelectorAll("[data-html-preview-pane]").length,
        lines: [...(panel?.querySelectorAll(".file-source-line") ?? [])].map((line) => line.getAttribute("data-line-number")),
        sourceText: panel?.querySelector(".file-source-view")?.textContent,
      };
    });
    assert.equal(locatedSource.sourcePressed, "true");
    assert.equal(locatedSource.previewCount, 0);
    assert.ok(locatedSource.lines.includes("1"));
    assert.match(locatedSource.sourceText ?? "", /<!doctype html>/);

    // Re-clicking report.html without line clears revealLine and returns to preview.
    await chatHtmlLink.click();
    await visiblePanel.locator("[data-html-preview-pane='true'] iframe").waitFor();
    assert.equal(await visiblePanel.getByRole("button", { name: "预览", exact: true }).getAttribute("aria-pressed"), "true");

    await page.getByRole("link", { name: "fresh source", exact: true }).click();
    await page.waitForFunction(() => {
      const panel = [...document.querySelectorAll("#right-panel > div")].find((element) => element.style.display === "block");
      return panel?.querySelector(".file-viewer-path")?.textContent === "fresh-line.html"
        && panel.querySelector('button[aria-label="源代码"]')?.getAttribute("aria-pressed") === "true";
    });
    const freshLineMode = await page.locator("#right-panel").evaluate((root) => {
      const panel = [...root.children].find((element) => element.style.display === "block");
      return {
        sourcePressed: panel?.querySelector('button[aria-label="源代码"]')?.getAttribute("aria-pressed"),
        previewCount: panel?.querySelectorAll("[data-html-preview-pane]").length,
        lines: [...(panel?.querySelectorAll(".file-source-line") ?? [])].map((line) => line.getAttribute("data-line-number")),
      };
    });
    assert.equal(freshLineMode.sourcePressed, "true");
    assert.equal(freshLineMode.previewCount, 0);
    assert.ok(freshLineMode.lines.includes("1"));

    // 7. Live streaming updates sync into the open HTML preview modal dialog.
    await page.evaluate(() => {
      window.setFixtureCwd(undefined);
      window.setFixtureStreaming(true);
      window.setFixtureMarkdown("```html\n<!doctype html><title>Live Deck</title><h1>Step 1</h1>\n```");
    });
    const liveCard = page.locator('[data-html-preview-trigger="card"]');
    await liveCard.waitFor();
    await liveCard.click();
    await dialog.waitFor();
    await page.waitForFunction(() => (
      document.querySelector('dialog[open][data-html-preview-dialog="true"] iframe')?.getAttribute("srcdoc")?.includes("Step 1")
    ));
    await page.evaluate(() => {
      window.setFixtureMarkdown("```html\n<!doctype html><title>Live Deck</title><h1>Step 2 Complete</h1>\n```");
      window.setFixtureStreaming(false);
    });
    await page.waitForFunction(() => (
      document.querySelector('dialog[open][data-html-preview-dialog="true"] iframe')?.getAttribute("srcdoc")?.includes("Step 2 Complete")
    ));
    await dialog.getByRole("button", { name: "关闭" }).click();
    await dialog.waitFor({ state: "detached" });

    // The Electron renderer path keeps long PNGs binary, fits the toolbar at narrow sizes,
    // and cancels a pending export when the dialog is dismissed.
    await page.evaluate(() => {
      window.piDesktop = { clipboard: { writeImage: async (bytes) => {
        window.__desktopPng = { typed: bytes instanceof Uint8Array, length: bytes.length, prefix: [...bytes.subarray(0, 4)] };
      } } };
      document.documentElement.style.setProperty("--text-xs", "18px");
    });
    await page.setViewportSize({ width: 320, height: 480 });
    await liveCard.click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "最大化预览窗口" }).click();
    const narrowBounds = await dialog.boundingBox();
    assert.equal(narrowBounds.y, 36);
    assert.ok(narrowBounds.y + narrowBounds.height <= 480);
    const closeButton = dialog.getByRole("button", { name: "关闭", exact: true });
    const closeBounds = await closeButton.boundingBox();
    assert.ok(closeBounds.x + closeBounds.width <= 320);
    await dialog.locator('[data-html-export-action="copy-png"]').click();
    await page.waitForFunction(() => window.__desktopPng?.typed);
    assert.deepEqual(await page.evaluate(() => window.__desktopPng), { typed: true, length: pngFixture.length, prefix: [137, 80, 78, 71] });
    await page.evaluate(() => { window.__desktopPng = null; });
    let releaseCanceled;
    waitForExport = new Promise((resolve) => { releaseCanceled = resolve; });
    const aborted = page.waitForEvent("requestfailed", { predicate: (request) => request.url().endsWith("/api/html-preview/export") });
    try {
      await Promise.all([
        page.waitForRequest((request) => request.url().endsWith("/api/html-preview/export")),
        dialog.locator('[data-html-export-action="copy-png"]').click(),
      ]);
      await closeButton.click();
      await dialog.waitFor({ state: "detached" });
      await aborted;
      assert.equal(await page.evaluate(() => window.__desktopPng), null);
    } finally {
      releaseCanceled();
      waitForExport = undefined;
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("piora-html-chat-preview-"));
    await rm(root, { recursive: true, force: true });
  }
});
