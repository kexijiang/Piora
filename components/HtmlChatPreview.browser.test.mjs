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

test("chat HTML artifacts and disk HTML files preview in the right panel while explorer opens stay in edit mode", { timeout: 120000 }, async () => {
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
          <MarkdownBody className="markdown-assistant-message" cwd={cwd} isStreaming={streaming} onOpenFile={handleOpenChatFile}>
            {markdown}
          </MarkdownBody>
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

    const diskHtml = "<!doctype html><html><head><title>Disk Report</title></head><body><h1>Hello Disk HTML</h1></body></html>";
    const css = (await Promise.all([
      "app/globals.css",
      "components/FileEditor.module.css",
      "components/FileCodeEditor.css",
      "components/EditorSearch.css",
      "components/file-viewer/HtmlPreviewPane.module.css",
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
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (text) => { window.__copiedHtml = text; } },
        });
        window.EventSource = class { addEventListener() {} close() {} };
      }
    });
    await page.route("http://html-chat-preview.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) {
        return route.fulfill({ contentType: "text/javascript", body: await readFile(path.join(root, path.basename(url.pathname))) });
      }
      if (url.pathname.startsWith("/api/files/")) {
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

    await page.goto("http://html-chat-preview.test/");

    // 1. Standalone HTML code block renders as a clickable artifact card and previews on single click.
    const artifactTrigger = page.locator('[data-html-preview-trigger="card"]');
    await artifactTrigger.waitFor();
    assert.match(await artifactTrigger.textContent(), /季度看板/);
    await artifactTrigger.click();

    const inlineViewer = page.locator('[data-inline-html-viewer="true"]');
    await inlineViewer.waitFor();
    const inlineFrame = inlineViewer.locator("iframe");
    await inlineFrame.waitFor();
    const inlineSandbox = await inlineFrame.getAttribute("sandbox");
    assert.match(inlineSandbox ?? "", /\ballow-scripts\b/);
    assert.doesNotMatch(inlineSandbox ?? "", /\ballow-same-origin\b/);
    assert.match(await inlineFrame.getAttribute("srcdoc") ?? "", /Revenue 120%/);
    await artifactTrigger.click();
    assert.equal(await page.locator('[data-inline-html-viewer="true"]').count(), 1, "repeated clicks reuse the same preview tab");

    // Mobile viewport, copying, downloading, reload, and source view stay available in the memory-only tab.
    await inlineViewer.getByRole("button", { name: "移动端宽度（390px）" }).click();
    assert.equal(await inlineViewer.locator('[data-viewport="mobile"]').count(), 1);
    assert.equal(await inlineViewer.locator(".frameWrap").evaluate((element) => element.getBoundingClientRect().width), 390);
    await inlineViewer.getByRole("button", { name: "复制 HTML" }).click();
    assert.match(await page.evaluate(() => window.__copiedHtml), /Revenue 120%/);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      inlineViewer.getByRole("button", { name: "下载 HTML" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "季度看板.html");
    await inlineFrame.evaluate((frame) => { frame.dataset.reloadCheck = "stale"; });
    await inlineViewer.getByRole("button", { name: "重新加载预览" }).click();
    assert.equal(await inlineViewer.locator("iframe").getAttribute("data-reload-check"), null);
    await page.locator("html").evaluate((element) => element.classList.add("dark"));
    assert.equal(await inlineViewer.locator("iframe").evaluate((frame) => getComputedStyle(frame).backgroundColor), "rgb(255, 255, 255)");
    await inlineViewer.getByRole("button", { name: "自适应宽度" }).click();
    assert.equal(await inlineViewer.locator('[data-viewport="full"]').count(), 1);
    await inlineViewer.getByRole("button", { name: "源代码", exact: true }).click();
    await inlineViewer.locator(".file-source-line").first().waitFor();
    await inlineViewer.getByRole("button", { name: "预览", exact: true }).click();
    await inlineFrame.waitFor();

    // Expand source inline on the artifact card.
    await page.locator('[data-html-artifact-card="true"]').getByRole("button", { name: "查看源码" }).click();
    assert.equal(await page.locator('[data-html-artifact-card="true"] .markdown-code-block').count(), 1);

    // 2. Short inline HTML snippet stays as a CodeBlock with an inline Preview button.
    const snippetPreview = page.locator('[data-html-preview-trigger="inline"]');
    await snippetPreview.waitFor();
    await snippetPreview.click();
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll("#right-panel > div")].find((el) => getComputedStyle(el).display !== "none");
      return visible?.querySelector('[data-inline-html-viewer="true"] iframe')?.getAttribute("srcdoc")?.includes("Inline Snippet");
    });

    // 3. Clicking a bare .html filename in chat opens the disk file directly in preview mode (no editor flash).
    const chatHtmlLink = page.locator("#chat a", { hasText: "report.html" });
    await chatHtmlLink.waitFor();
    await chatHtmlLink.click();
    const activePanel = page.locator("#right-panel > div").filter({ visible: true });
    const rightFrame = activePanel.locator("[data-html-preview-pane='true'] iframe");
    await rightFrame.waitFor();
    assert.equal(await activePanel.locator(".cm-content").count(), 0);
    assert.equal(await activePanel.getByRole("button", { name: "预览", exact: true }).getAttribute("aria-pressed"), "true");
    assert.match(await rightFrame.getAttribute("srcdoc") ?? "", /Hello Disk HTML/);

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

    // 7. Live streaming updates sync to an opened inline HTML preview tab.
    await page.evaluate(() => {
      window.setFixtureCwd(undefined);
      window.setFixtureStreaming(true);
      window.setFixtureMarkdown("```html\n<!doctype html><title>Live Deck</title><h1>Step 1</h1>\n```");
    });
    const liveCard = page.locator('[data-html-preview-trigger="card"]');
    await liveCard.waitFor();
    await liveCard.click();
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll("#right-panel > div")].find((el) => getComputedStyle(el).display !== "none");
      return visible?.querySelector('[data-inline-html-viewer="true"] iframe')?.getAttribute("srcdoc")?.includes("Step 1");
    });
    await page.evaluate(() => {
      window.setFixtureMarkdown("```html\n<!doctype html><title>Live Deck</title><h1>Step 2 Complete</h1>\n```");
      window.setFixtureStreaming(false);
    });
    await page.waitForFunction(() => {
      const visible = [...document.querySelectorAll("#right-panel > div")].find((el) => getComputedStyle(el).display !== "none");
      return visible?.querySelector('[data-inline-html-viewer="true"] iframe')?.getAttribute("srcdoc")?.includes("Step 2 Complete");
    });

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("piora-html-chat-preview-"));
    await rm(root, { recursive: true, force: true });
  }
});
