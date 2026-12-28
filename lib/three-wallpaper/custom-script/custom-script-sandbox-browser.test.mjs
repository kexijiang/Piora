import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";
import sharp from "sharp";

const jiti = createJiti(import.meta.url, {
  alias: { "@": new URL("../../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") },
});
const { packThreeRuntimeBuffers } = await jiti.import("./runtime-pack.ts");
const {
  readCustomThreeScriptFromDirectory,
  scanCustomThreeScriptDirectory,
} = await jiti.import("./folder-library.ts");

async function buildPackedThreeRuntime() {
  const build = new URL("../../../node_modules/three/build/", import.meta.url);
  const [coreBytes, moduleBytes] = await Promise.all([
    readFile(new URL("three.core.js", build)),
    readFile(new URL("three.module.js", build)),
  ]);
  return Buffer.from(packThreeRuntimeBuffers(coreBytes, moduleBytes));
}

async function compileSandboxFixture(dir) {
  const require = createRequire(import.meta.url);
  const { webpack } = require("next/dist/compiled/webpack/webpack.js");
  const repo = resolve(import.meta.dirname, "../../..");
  const loader = join(dir, "typescript.cjs");
  const cssLoader = join(dir, "css.cjs");
  const entry = join(dir, "entry.tsx");

  await writeFile(loader, `
    const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = function (source) {
      return ts.transpileModule(source, {
        fileName: this.resourcePath,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText;
    };
  `);

  await writeFile(cssLoader, `
    module.exports = () => "export default new Proxy({}, { get: (_, prop) => String(prop) });";
  `);

  await writeFile(entry, `
    import { useState } from "react";
    import { createPortal } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { BackgroundBootstrap } from "@/components/BackgroundBootstrap";
    import { CustomThreeScriptSettings } from "@/components/CustomThreeScriptSettings";
    import { useBackground } from "@/hooks/useBackground";
    import { I18nProvider } from "@/hooks/useI18n";

    function Fixture() {
      const { setBuiltin, preference, setMotionEnabled } = useBackground();
      const [settings, setSettings] = useState(false);
      return (
        <I18nProvider>
          <div style={{ position: "relative", zIndex: 2, padding: 12 }}>
            <button onClick={() => setBuiltin("character-gemini-prism")}>Select Gemini</button>
            <button onClick={() => setMotionEnabled(preference.motionEnabled === false)}>Toggle motion</button>
            <button onClick={() => setSettings(true)}>Open settings</button>
            <CustomThreeScriptSettings motionEnabled={preference.motionEnabled !== false} />
          </div>
          {settings && createPortal(<div className="settings-backdrop" style={{position:"fixed",inset:0,zIndex:3}}>
            <button style={{position:"relative",zIndex:1}} onClick={() => setSettings(false)}>Close settings</button>
          </div>, document.body)}
          <BackgroundBootstrap />
        </I18nProvider>
      );
    }

    createRoot(document.getElementById("root")).render(<Fixture />);
  `);

  const compiler = webpack({
    mode: "development",
    target: "web",
    devtool: false,
    entry,
    output: { path: dir, filename: "fixture.js", publicPath: "/" },
    resolve: {
      extensions: [".tsx", ".ts", ".js"],
      modules: [join(repo, "node_modules")],
      alias: { "@": repo },
    },
    module: {
      rules: [
        { test: /\.tsx?$/, exclude: /node_modules/, use: loader },
        { test: /\.css$/, use: cssLoader },
      ],
    },
  });

  await new Promise((finish, reject) => compiler.run((error, stats) => {
    compiler.close((closeError) => {
      if (error || closeError) reject(error || closeError);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else finish();
    });
  }));
}

test("sandboxed custom Three.js script runs in opaque-origin Worker, persists across reload, blocks network/DOM/IPC, and terminates hangs", { timeout: 180000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "piora-three-sandbox-"));
  let browser;
  try {
    const [packedRuntime] = await Promise.all([
      buildPackedThreeRuntime(),
      compileSandboxFixture(dir),
    ]);

    browser = await chromium.launch({
      ...(process.env.PIORA_BROWSER_EXECUTABLE
        ? { executablePath: process.env.PIORA_BROWSER_EXECUTABLE }
        : process.platform === "win32"
          ? { channel: "msedge" }
          : {}),
      args: ["--enable-unsafe-swiftshader"],
      headless: true,
    });

    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1100, height: 700 },
      deviceScaleFactor: 1,
      reducedMotion: "no-preference",
    });

    const origin = "http://three-sandbox.test";
    const css = (await Promise.all(
      ["theme-backgrounds.css", "character-themes.css"].map((file) =>
        readFile(new URL("../../../app/" + file, import.meta.url), "utf8")),
    )).join("\n");

    const themeDir = join(dir, "theme-library");
    await mkdir(themeDir, { recursive: true });
    await writeFile(
      join(themeDir, "01-gold-ring.js"),
      `// @title 流金星环\n// @description 测试主题一\nexport default function createEffect(ctx) {
        const { THREE, canvas, width, height, dpr } = ctx;
        const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false });
        renderer.setPixelRatio(dpr || 1);
        renderer.setSize(width, height, false);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, width / Math.max(1, height), 0.1, 20);
        camera.position.z = 5;
        return { update() { renderer.render(scene, camera); } };
      }`,
    );
    await writeFile(
      join(themeDir, "02-jade-wave.js"),
      `// @title 青绿墨浪\n// @description 测试主题二\nexport default function createEffect(ctx) {
        const { THREE, canvas, width, height, dpr } = ctx;
        const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false });
        renderer.setPixelRatio(dpr || 1);
        renderer.setSize(width, height, false);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, width / Math.max(1, height), 0.1, 20);
        camera.position.z = 5;
        return { update() { renderer.render(scene, camera); } };
      }`,
    );

    const hostErrors = [];
    const forbiddenHits = [];
    page.on("pageerror", (err) => hostErrors.push(err.message));

    await page.route("**/*", async (route) => {
      const url = route.request().url();
      if (!url.startsWith(origin)) {
        forbiddenHits.push(url);
        return route.abort("blockedbyclient");
      }
      const parsedUrl = new URL(url);
      const pathname = parsedUrl.pathname;
      if (pathname === "/permission-probe") {
        forbiddenHits.push(url);
        return route.fulfill({ status: 200, contentType: "text/plain", body: "permission probe" });
      }
      if (pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html>
            <meta charset="utf-8">
            <style>:root{color-scheme:dark;--bg:#1B1B39;--bg-panel:#2A2C50;--text:#F0EDFF;--text-muted:#B8B2D8;--border:#3B3E66;--accent:#B7A3F4}html,body{margin:0;width:100%;height:100%}${css}</style>
            <script>
              window.__renderReadyCalls = 0;
              window.piDesktop = {
                fixture: true,
                selectDirectory: async () => ${JSON.stringify(themeDir)},
                notifyStartupRenderReady: () => { window.__renderReadyCalls += 1; },
              };
            </script>
            <div id="root" class="app-shell"></div>
            <script src="/fixture.js"></script>`,
        });
      }
      if (pathname === "/api/backgrounds/custom-scripts") {
        if (route.request().method() === "GET") {
          const directory = parsedUrl.searchParams.get("directory") ?? "";
          const result = await scanCustomThreeScriptDirectory(directory);
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(result) });
        }
        if (route.request().method() === "POST") {
          const body = JSON.parse(route.request().postData() || "{}");
          const result = await readCustomThreeScriptFromDirectory(body.directory ?? "", body.fileName ?? "");
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(result) });
        }
      }
      if (pathname === "/api/backgrounds/three-runtime") {
        return route.fulfill({
          status: 200,
          contentType: "application/octet-stream",
          body: packedRuntime,
        });
      }
      if (pathname.endsWith(".js")) {
        return route.fulfill({ contentType: "text/javascript", path: join(dir, basename(pathname)) });
      }
      if (pathname.startsWith("/themes/")) {
        const asset = new URL("../../../public" + pathname, import.meta.url);
        const body = await readFile(asset).catch(() => null);
        if (body) return route.fulfill({ contentType: "image/webp", body });
      }
      return route.fulfill({ status: 404 });
    });

    await page.goto(origin + "/");

    // Download the example and import it through the same control as a user file.
    await page.getByRole("button", { name: "Select Gemini" }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "下载示例 .js" }).click();
    const download = await downloadPromise;
    const samplePath = join(dir, download.suggestedFilename());
    await download.saveAs(samplePath);
    const fileInput = page.locator('[data-custom-three-settings="true"] input[type="file"]');
    const enableToggle = page.getByRole("checkbox", { name: "启用自定义 Three.js 特效" });
    async function setScriptEnabled(enabled) {
      assert.equal(await enableToggle.isChecked(), !enabled);
      await enableToggle.click();
      // IndexedDB commits the enabled flag before the controlled checkbox updates.
      await page.waitForFunction((expected) =>
        document.querySelector('[data-custom-three-settings] input[type="checkbox"]')?.checked === expected, enabled);
    }
    await fileInput.setInputFiles(samplePath);
    await enableToggle.waitFor();
    const frame = page.locator('iframe[data-custom-three-sandbox="true"]');
    assert.equal(await frame.count(), 0, "imported code runs after explicit enable");
    assert.equal(await enableToggle.isChecked(), false);
    await page.locator('canvas[data-three-wallpaper][data-ready="true"]').waitFor({ state: "visible" });
    const clip = { x: 65, y: 490, width: 64, height: 64 };
    const pixelSample = async () => sharp(await page.screenshot({ clip, animations: "disabled" })).removeAlpha().raw().toBuffer();
    const artworkPixels = await pixelSample();
    await setScriptEnabled(true);
    const sandboxIframe = page.locator('iframe[data-custom-three-sandbox="true"][data-ready="true"]');
    await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await sandboxIframe.getAttribute("sandbox"), "allow-scripts", "iframe sandbox grants ONLY allow-scripts");
    await page.waitForFunction(() =>
      document.querySelector('[data-custom-three-settings="true"]')?.textContent?.includes("沙箱运行中"));
    assert.equal(await sandboxIframe.evaluate(element => element.contentDocument), null);
    const overlayPixels = await pixelSample();
    const delta = overlayPixels.reduce((sum, channel, index) => sum + Math.abs(channel - artworkPixels[index]), 0) / overlayPixels.length;
    assert.ok(delta < 8, `transparent parts of the sandbox preserve the dark artwork (mean RGB delta ${delta.toFixed(2)})`);

    await page.getByRole("button", { name: "Open settings" }).click();
    await page.locator('.settings-backdrop iframe[data-ready="true"]').waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.locator('body > iframe[data-custom-three-sandbox="true"][data-ready="true"]').waitFor({ state: "visible" });

    // 2. Reload page -> restores enabled custom Three.js script automatically
    await page.reload();
    await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });
    assert.equal(await page.locator('[data-custom-three-name="true"]').textContent(), "piora-starlight-prism-sample.js");

    // 3. Explicit disable unmounts sandbox iframe; re-enable mounts it again
    await setScriptEnabled(false);
    await page.locator('iframe[data-custom-three-sandbox="true"]').waitFor({ state: "detached" });
    await setScriptEnabled(true);
    await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await frame.waitFor({ state: "detached" });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await sandboxIframe.waitFor({ state: "visible" });

    // Probe the ordinary APIs a background script should be unable to use.
    const permissionProbe = join(dir, "permission-probe.js");
    await writeFile(permissionProbe, `
      export default async function createEffect(ctx) {
        if (typeof window !== "undefined" || typeof document !== "undefined" || typeof globalThis.piDesktop !== "undefined") {
          throw new Error("Unexpected DOM or desktop bridge access");
        }
        let networkBlocked = false;
        try {
          await fetch("http://three-sandbox.test/permission-probe");
        } catch {
          networkBlocked = true;
        }
        if (!networkBlocked) throw new Error("Unexpected network access");
        throw new Error("ISOLATION_VERIFIED_OK");
      }
    `);
    await fileInput.setInputFiles(permissionProbe);
    await enableToggle.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-custom-three-name="true"]')?.textContent === "permission-probe.js");
    assert.equal(await enableToggle.isChecked(), false, "replacing an active script requires a new opt-in");
    await setScriptEnabled(true);
    const errBox = page.locator('[data-custom-three-error="true"]');
    await errBox.waitFor({ state: "visible", timeout: 15000 });
    assert.match(await errBox.textContent(), /ISOLATION_VERIFIED_OK/);
    assert.deepEqual(forbiddenHits, [], "zero network requests escape sandbox CSP");

    // A stalled initialization leaves the application responsive and is terminated.
    const hangPath = join(dir, "hang.js");
    await writeFile(hangPath, `
      export default function createEffect() {
        return new Promise(() => {});
      }
    `);
    await fileInput.setInputFiles(hangPath);
    await page.waitForFunction(() => document.querySelector('[data-custom-three-name="true"]')?.textContent === "hang.js");
    await setScriptEnabled(true);
    await page.waitForFunction(() =>
      (document.querySelector('[data-custom-three-error="true"]')?.textContent || "").includes("timed out"),
      null,
      { timeout: 22000 },
    );

    // 6. Removing script cleans storage & UI
    await page.getByRole("button", { name: "移除脚本" }).click();
    await page.locator('[data-custom-three-name="true"]').waitFor({ state: "detached" });
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-custom-three-settings] input[type="file"]')?.disabled === false);
    assert.equal(await page.locator('[data-custom-three-name="true"]').count(), 0);
    assert.equal(await frame.count(), 0);

    // 7. Folder theme library: choose folder, switch themes with one click, persist across reload, and report render-ready
    await page.locator('[data-custom-three-choose-folder="true"]').click();
    await page.locator('[data-custom-three-theme-item="01-gold-ring.js"]').waitFor({ state: "visible" });
    await page.locator('[data-custom-three-theme-item="02-jade-wave.js"]').waitFor({ state: "visible" });
    await page.locator('[data-custom-three-theme-item="01-gold-ring.js"]').click();
    try {
      await page.waitForFunction(() => document.querySelector('[data-custom-three-name="true"]')?.textContent === "01-gold-ring.js");
      await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });
    } catch (error) {
      const diagnostics = await page.locator('[data-custom-three-settings="true"]').innerText();
      throw new Error("Folder theme did not reach the sandbox: " + diagnostics, { cause: error });
    }
    await page.locator('[data-custom-three-theme-item="02-jade-wave.js"]').click();
    await page.waitForFunction(() => document.querySelector('[data-custom-three-name="true"]')?.textContent === "02-jade-wave.js");
    await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });
    await page.reload();
    await sandboxIframe.waitFor({ state: "visible", timeout: 15000 });
    await page.locator('[data-custom-three-theme-item="02-jade-wave.js"][data-active="true"]').waitFor({ state: "visible" });
    await page.waitForFunction(() => window.__renderReadyCalls >= 1 && document.documentElement.dataset.pioraRenderReady === "true");

    assert.deepEqual(hostErrors, [], "main host stayed completely error-free");
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
