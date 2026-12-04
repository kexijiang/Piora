import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import JSZip from "jszip";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack.js");
const repo = path.resolve(import.meta.dirname, "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": repo } });
const { parsePptxBuffer } = await jiti.import(path.join(repo, "lib/file-preview/pptx-parser.ts"));

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function buildFixturePreview() {
  const zip = new JSZip();
  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
    <p:sldId id="257" r:id="rId2"/>
  </p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`,
  );
  zip.file("ppt/media/banner.png", TINY_PNG);
  zip.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:bg><p:bgPr><a:gradFill>
      <a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst>
      <a:lin ang="0"/>
    </a:gradFill></p:bgPr></p:bg>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="10972800" cy="952500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3600" b="1"/><a:t>右侧面板 PPT 预览测试</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="3" name="Banner" descr="Fixture banner"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg"/><a:srcRect l="25000" r="25000"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="609600" y="1800000"/><a:ext cx="2400000" cy="1400000"/></a:xfrm></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );
  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/banner.png"/>
  <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`,
  );
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp>
    <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
    <p:txBody><a:bodyPr/><a:p><a:r><a:t>第一页演讲备注内容</a:t></a:r></a:p></p:txBody>
  </p:sp></p:spTree></p:cSld>
</p:notes>`,
  );
  zip.file(
    "ppt/slides/slide2.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<p:sld show="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Slide2Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="10972800" cy="952500"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200" b="1"/><a:t>第二页：数据表格</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="Tbl"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="609600" y="1800000"/><a:ext cx="6000000" cy="1800000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tblPr firstRow="1"/>
            <a:tblGrid><a:gridCol w="3000000"/><a:gridCol w="3000000"/></a:tblGrid>
            <a:tr h="900000">
              <a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:p><a:r><a:t>指标结果</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc hMerge="1"/>
            </a:tr>
            <a:tr h="900000">
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>首屏渲染</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>通过</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );
  const buf = await zip.generateAsync({ type: "nodebuffer" });
  return parsePptxBuffer(buf, "deck.pptx");
}

test("DocumentViewer renders PPTX slides responsively with scroll/slide modes, keyboard navigation, zoom, and speaker notes", { timeout: 120000 }, async () => {
  const preview = await buildFixturePreview();
  const directory = await mkdtemp(path.join(tmpdir(), "piora-pptx-viewer-"));
  let browser;
  try {
    await writeFile(
      path.join(directory, "ts.cjs"),
      `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`,
    );
    await writeFile(
      path.join(directory, "css.cjs"),
      `module.exports=function(s){const prefix=require('node:path').basename(this.resourcePath).replace(/\\W/g,'_');const names=Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],prefix+'_'+m[1]]));const css=s.replace(/\\.([a-zA-Z][\\w-]*)/g,(_,n)=>'.'+names[n]);return 'const style=document.createElement("style");style.textContent='+JSON.stringify(css)+';document.head.append(style);export default '+JSON.stringify(names)}`,
    );
    await writeFile(
      path.join(directory, "entry.tsx"),
      `
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { I18nProvider } from "@/hooks/useI18n";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { DocumentViewer } from "@/components/file-viewer/MediaViewers";
import { CHAT_MIN_WIDTH_WITH_RIGHT_PANEL, getRightPanelMaxWidth, isRightPanelOverlayViewport, RIGHT_PANEL_MAX_WIDTH, RIGHT_PANEL_MIN_WIDTH, WORKSPACE_MIN_WIDTH } from "@/lib/panel-layout";

function SplitPanel() {
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const overlay = isRightPanelOverlayViewport(viewportWidth);
  const widthRef = useRef(560);
  const getMaxWidth = useCallback(() => getRightPanelMaxWidth({
    viewportWidth: window.innerWidth, sidebarOpen: true, sidebarWidth: 260,
  }), []);
  const panel = useResizablePanel({
    ariaLabel: "Resize file panel", cssVariable: "--right-panel-width",
    defaultWidth: 560, getMaxWidth, widthRef,
    growthDirection: "left", minWidth: RIGHT_PANEL_MIN_WIDTH, maxWidth: RIGHT_PANEL_MAX_WIDTH, storageKey: "fixture-ppt-panel-width",
  });
  return <div className="app-shell desktop-chrome" style={{ position: "relative", display: "flex", height: "100dvh", overflow: "hidden", boxSizing: "border-box",
    "--workspace-min-width": (overlay ? WORKSPACE_MIN_WIDTH : CHAT_MIN_WIDTH_WITH_RIGHT_PANEL) + "px" }}>
    <header className="desktop-titlebar"></header>
    <aside className="sidebar-container sidebar-open"></aside>
    <main className="workspace-main" style={{ flex: 1 }}></main>
    <div className="panel-resize-handle right-panel-resize-handle" {...panel.separatorProps} />
    <div className={"right-panel-container right-panel-open" + (panel.isResizing ? " right-panel-resizing" : "")} ref={panel.panelRef} />
  </div>;
}

function App() {
  const [active, setActive] = useState(true);
  const [file, setFile] = useState("deck.pptx");
  return (
    <I18nProvider>
      <div style={{ width: "100%", height: "100vh", display: "flex", flexDirection: "column" }}>
        <div>
          <button onClick={() => setActive(!active)}>Toggle preview tab</button>
          <button onClick={() => setFile("portrait.ppt")}>Open portrait deck</button>
          <input aria-label="Chat composer" defaultValue="draft" />
        </div>
        <div style={{ minHeight: 0, flex: 1, display: active ? "block" : "none" }}>
          <DocumentViewer filePath={"/workspace/slides/" + file} cwd="/workspace" sourceSessionId="fixture-session" active={active} />
        </div>
      </div>
    </I18nProvider>
  );
}
createRoot(document.getElementById("root")!).render(location.search === "?layout" ? <SplitPanel /> : <App />);
`,
    );

    const compiler = webpack({
      mode: "development",
      target: "web",
      devtool: false,
      entry: path.join(directory, "entry.tsx"),
      output: { path: directory, filename: "bundle.js" },
      resolve: {
        extensions: [".tsx", ".ts", ".js"],
        modules: ["node_modules", path.join(repo, "node_modules")],
        alias: { "@": repo },
      },
      module: {
        rules: [
          { test: /\.tsx?$/, exclude: /node_modules/, use: path.join(directory, "ts.cjs") },
          { test: /\.css$/, use: path.join(directory, "css.cjs") },
        ],
      },
    });

    await new Promise((resolve, reject) =>
      compiler.run((error, stats) =>
        compiler.close(() =>
          error || stats.hasErrors()
            ? reject(error || new Error(stats.toString({ all: false, errors: true })))
            : resolve(),
        ),
      ),
    );

    const css = (await readFile(path.join(repo, "app/globals.css"), "utf8")).replace(/^@import.*$/gm, "");
    browser = await chromium.launch({
      channel: process.platform === "win32" ? "msedge" : "chromium",
      headless: true,
    });

    const page = await browser.newPage({ viewport: { width: 920, height: 760 } });
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem("pi-locale", "zh-CN");
      window.watchSources = [];
      window.canceledPreviews = [];
      const fetch = window.fetch.bind(window);
      window.fetch = (url, options) => {
        if (String(url).includes("type=preview")) {
          options.signal.addEventListener("abort", () => window.canceledPreviews.push(String(url)), { once: true });
        }
        return fetch(url, options);
      };
      class FakeEventSource {
        listeners = new Map();
        closed = false;
        constructor(url) {
          this.url = url;
          window.watchSources.push(this);
          setTimeout(() => this.emit("connected", "{}"), 10);
        }
        addEventListener(type, cb) {
          const list = this.listeners.get(type) ?? [];
          list.push(cb);
          this.listeners.set(type, list);
        }
        emit(type, data) {
          for (const cb of this.listeners.get(type) ?? []) cb({ data });
        }
        close() { this.closed = true; }
      }
      window.EventSource = FakeEventSource;
    });

    let releaseRefresh;
    const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
    await page.route("https://ppt-viewer.test/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(".js")) {
        return route.fulfill({
          contentType: "text/javascript",
          body: await readFile(path.join(directory, path.basename(url.pathname))),
        });
      }
      if (url.pathname.startsWith("/api/files/")) {
        const type = url.searchParams.get("type");
        if (type === "meta") {
          return route.fulfill({
            json: {
              size: 4096,
              language: "powerpoint",
              mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              previewKind: "pptx",
            },
          });
        }
        if (type === "preview") {
          assert.equal(url.searchParams.get("sessionId"), "fixture-session");
          if (url.pathname.endsWith("/portrait.ppt")) {
            return route.fulfill({ json: {
              ...preview, fileName: "portrait.ppt", format: "ppt", slideWidth: 96, slideHeight: 5376,
              warnings: ["legacyPptTextMode"], slides: [
                { index: 1, background: { kind: "solid", color: "#fff" }, elements: [], notes: "" },
              ],
            } });
          }
          if (url.searchParams.has("v")) {
            await refreshGate;
            return route.fulfill({ json: preview }).catch(() => {});
          }
          return route.fulfill({ json: preview });
        }
      }
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><style>${css}</style><div id="root"></div><script src="/bundle.js"></script>`,
      });
    });

    await page.goto("https://ppt-viewer.test/");
    await page.locator('[data-ppt-viewer="true"]').waitFor();
    await page.locator('[data-ppt-slide-card="1"]').waitFor();

    // Scroll mode displays both slides with content, embedded image, and table
    assert.equal(await page.locator("[data-ppt-slide-card]").count(), 2);
    assert.ok(await page.getByText("右侧面板 PPT 预览测试").isVisible());
    assert.ok(await page.getByText("第二页：数据表格").isVisible());
    assert.ok(await page.getByText("首屏渲染").isVisible());
    assert.equal(await page.locator("td").filter({ hasText: "指标结果" }).getAttribute("colspan"), "2");
    const hiddenNotice = page.getByText("已隐藏", { exact: true });
    assert.ok(await hiddenNotice.isVisible());
    await page.evaluate(() => document.documentElement.style.setProperty("--text-xs", "17px"));
    assert.equal(await hiddenNotice.evaluate((el) => getComputedStyle(el).fontSize), "17px");
    await page.evaluate(() => document.documentElement.style.removeProperty("--text-xs"));
    const background = await page.locator('[data-ppt-slide-canvas="1"]').evaluate((el) => getComputedStyle(el).backgroundImage);
    assert.match(background, /linear-gradient\(90deg, rgb\(255, 0, 0\) 0%, rgb\(0, 0, 255\) 100%\)/);

    await page.waitForFunction(() => {
      const img = document.querySelector('[data-ppt-slide-card="1"] img');
      return img?.complete && img.naturalWidth > 0;
    });
    const image = page.locator('[data-ppt-slide-card="1"] img');
    assert.equal(await image.evaluate((el) => el.style.width), "200%", "the image is scaled to its visible crop");

    // Responsive fit-to-width scaling when right panel narrows
    const wideFrameW = await page.locator('[data-ppt-slide-frame="1"]').evaluate((el) => el.getBoundingClientRect().width);
    await page.setViewportSize({ width: 480, height: 760 });
    await page.waitForFunction(
      (prevW) => {
        const el = document.querySelector('[data-ppt-slide-frame="1"]');
        return el && el.getBoundingClientRect().width < prevW - 200;
      },
      wideFrameW,
    );
    const narrowFrameW = await page.locator('[data-ppt-slide-frame="1"]').evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(narrowFrameW <= 460 && narrowFrameW >= 360, `narrow slide width ${narrowFrameW} should fit cleanly`);

    // Switch to single-slide mode and navigate with button + keyboard
    await page.setViewportSize({ width: 920, height: 760 });
    await page.getByRole("button", { name: "逐页翻看", exact: true }).click();
    assert.equal(await page.locator("[data-ppt-slide-card]").count(), 1);
    assert.equal(await page.locator('[data-ppt-slide-card="1"]').count(), 1);

    await page.getByRole("button", { name: "下一页", exact: true }).click();
    assert.equal(await page.locator('[data-ppt-slide-card="2"]').count(), 1);

    const composer = page.getByRole("textbox", { name: "Chat composer" });
    await composer.focus();
    await composer.press("ArrowLeft");
    assert.equal(await page.locator('[data-ppt-slide-card="2"]').count(), 1, "typing outside the viewer keeps the slide selected");
    await page.locator("[data-ppt-stage]").focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator('[data-ppt-slide-card="1"]').count(), 1);

    // Toggle speaker notes
    assert.equal(await page.locator('[data-ppt-slide-notes="1"]').count(), 0);
    await page.getByRole("button", { name: "演讲者备注" }).click();
    await page.locator('[data-ppt-slide-notes="1"]').waitFor();
    assert.match(await page.locator('[data-ppt-slide-notes="1"]').textContent(), /第一页演讲备注内容/);

    // Zoom in / fit width
    const initialZoom = await page.locator('[data-ppt-zoom-label="true"]').textContent();
    await page.getByRole("button", { name: "放大", exact: true }).click();
    const zoomedIn = await page.locator('[data-ppt-zoom-label="true"]').textContent();
    assert.notEqual(zoomedIn, initialZoom);
    await page.getByRole("button", { name: "适应宽度", exact: true }).click();
    assert.equal(await page.locator('[data-ppt-zoom-label="true"]').textContent(), initialZoom);

    const refreshing = page.waitForRequest((req) => req.url().includes("type=preview") && req.url().includes("v=1"));
    await page.evaluate(() => window.watchSources.at(-1).emit("change", "{}"));
    await refreshing;
    await page.getByRole("button", { name: "Toggle preview tab" }).click();
    await page.waitForFunction(() => window.watchSources[0].closed && window.canceledPreviews.some((url) => url.includes("v=1")));
    await page.getByRole("button", { name: "Open portrait deck" }).click();
    await page.getByRole("button", { name: "Toggle preview tab" }).click();
    await page.getByText(/旧版 \.ppt/).waitFor();
    releaseRefresh();
    assert.equal(await page.getByText("右侧面板 PPT 预览测试").count(), 0, "an aborted response never replaces the opened deck");
    const blankNotice = page.getByText("空白幻灯片", { exact: true });
    await blankNotice.waitFor();
    await page.evaluate(() => document.documentElement.style.setProperty("--text-base", "22px"));
    assert.equal(await blankNotice.evaluate((el) => getComputedStyle(el).fontSize), "22px", "the blank slide notice follows the app font scale");
    assert.deepEqual(await page.evaluate(() => window.watchSources.filter((source) => !source.closed).map((source) => new URL(source.url, location.href).pathname)),
      ["/api/files/workspace/slides/portrait.ppt"]);
    await page.setViewportSize({ width: 320, height: 500 });
    await page.getByRole("button", { name: "逐页翻看", exact: true }).click();
    await page.waitForFunction(() => {
      const stage = document.querySelector("[data-ppt-stage]");
      const frame = document.querySelector("[data-ppt-slide-frame]");
      return frame.getBoundingClientRect().height <= stage.clientHeight;
    });
    assert.equal(await page.locator("[data-ppt-stage]").evaluate((stage) => stage.scrollWidth <= stage.clientWidth + 1), true);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("https://ppt-viewer.test/?layout");
    const separator = page.getByRole("separator", { name: "Resize file panel" });
    const sidePanel = page.locator(".right-panel-container");
    for (const [width, expectedMax] of [[1280, 1232], [1440, 888], [1536, 984], [1920, 1368], [3840, 3288]]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction((max) => document.querySelector('[role="separator"]').getAttribute("aria-valuemax") === String(max), expectedMax);
      const handle = await separator.boundingBox();
      assert.ok(handle, "file-panel separator is visible");
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(1, handle.y + handle.height / 2, { steps: 5 });
      await page.mouse.up();
      await page.waitForFunction((max) => Math.abs(document.querySelector(".right-panel-container").getBoundingClientRect().width - max) <= 1, expectedMax);
      const panelBounds = await sidePanel.boundingBox();
      const chatBounds = await page.locator(".workspace-main").boundingBox();
      assert.ok(panelBounds.x >= 0 && panelBounds.x + panelBounds.width <= width);
      assert.ok(chatBounds.width >= (width < 1440 ? 640 : 260));
      assert.equal(await sidePanel.evaluate((el) => getComputedStyle(el).position), width < 1440 ? "absolute" : "static");
    }

    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await browser?.close();
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  }
});
