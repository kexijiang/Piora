import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import sharp from "sharp";

async function compileFixture(dir) {
  const require = createRequire(import.meta.url);
  const { webpack } = require("next/dist/compiled/webpack/webpack.js");
  const repo = resolve(import.meta.dirname, "../..");
  const loader = join(dir, "typescript.cjs");
  const entry = join(dir, "entry.tsx");

  await writeFile(loader, `
    const ts = require(${JSON.stringify(require.resolve("typescript"))});
    module.exports = source => ts.transpileModule(source, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
  `);

  await writeFile(entry, `
    import { useState } from "react";
    import { createPortal } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { BackgroundBootstrap } from "@/components/BackgroundBootstrap";
    import { useBackground } from "@/hooks/useBackground";
    import { useCharacterDirectorState } from "@/hooks/useCharacterDirectorState";
    import { publishAgentThemeMood, resetAgentThemeMoodStore } from "@/lib/appearance/agent-mood-store";

    function Fixture() {
      const { setBuiltin, preference, setMotionEnabled } = useBackground();
      const [phase, setPhase] = useState("idle");
      const [showSettings, setShowSettings] = useState(false);
      useCharacterDirectorState(true, phase);

      return <>
        <div style={{ position: "relative", zIndex: 2, display: "flex", gap: 6, flexWrap: "wrap", padding: 8 }}>
          <button onClick={() => setBuiltin("character-gemini-prism")}>Gemini Prism</button>
          <button onClick={() => setBuiltin("character-gpt-cloud")}>GPT Cloud</button>
          <button onClick={() => setBuiltin("character-whale-abyss")}>Whale Abyss</button>
          <button onClick={() => setBuiltin("character-whale-tide")}>Whale Tide</button>
          <button onClick={() => setBuiltin("character-kimi-moon")}>Kimi Moon</button>
          <button onClick={() => setBuiltin("character-ernie-garden")}>Ernie Garden</button>
          <button onClick={() => setBuiltin("character-claude-rainlight")}>Claude Rainlight</button>
          <button onClick={() => setBuiltin("character-grok-eclipse")}>Grok Eclipse</button>
          <button onClick={() => setMotionEnabled(preference.motionEnabled === false)}>Toggle animation</button>
          <button onClick={() => {
            setPhase("working_tools");
            publishAgentThemeMood({
              currentActivity: { status: "running", sessionId: "s1", event: { key: "run-1", kind: "started" } },
              runningTasks: [{ id: "s1", runtime: "running", runningSubagentCount: 3 }],
              activeSessionId: "s1",
            });
          }}>Start running</button>
          <button onClick={() => {
            setPhase("idle");
            resetAgentThemeMoodStore();
          }}>Reset idle</button>
          <button onClick={() => setShowSettings(v => !v)}>Toggle settings</button>
        </div>
        {showSettings ? createPortal(
          <div className="settings-backdrop" style={{ position: "fixed", inset: 0, zIndex: 5 }}>
            <button style={{ position: "relative", zIndex: 2 }} onClick={() => setShowSettings(false)}>Close settings</button>
          </div>,
          document.body,
        ) : null}
        <BackgroundBootstrap />
      </>;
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
    module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: loader }] },
  });

  await new Promise((finish, reject) => compiler.run((error, stats) => {
    compiler.close((closeError) => {
      if (error || closeError) reject(error || closeError);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else finish();
    });
  }));
}

async function meanRgbDelta(first, second) {
  const [a, b] = await Promise.all([first, second].map((buf) => sharp(buf).removeAlpha().raw().toBuffer()));
  assert.equal(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

test("Three.js character wallpaper preserves artwork framing and renders six scene families", { timeout: 180000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "piora-three-wallpaper-"));
  let browser;
  try {
    await compileFixture(dir);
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
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });

    const origin = "http://three-wallpaper.test";
    const css = (await Promise.all(
      ["theme-backgrounds.css", "character-themes.css"].map((file) =>
        readFile(new URL("../../app/" + file, import.meta.url), "utf8")),
    )).join("\n");

    const responsePaths = new Map();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && /THREE\.WebGLProgram|Shader Error/.test(message.text())) errors.push(message.text());
    });
    page.on("response", (response) => {
      responsePaths.set(new URL(response.url()).pathname, response.status());
    });

    await page.route(origin + "/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html>
            <meta charset="utf-8">
            <style>:root{--bg:#1B1B39;--bg-panel:#2A2C50}html,body{margin:0;width:100%;height:100%}${css}</style>
            <div id="root" class="app-shell"></div>
            <script src="/fixture.js"></script>`,
        });
      }
      if (pathname.endsWith(".js")) {
        return route.fulfill({ contentType: "text/javascript", path: join(dir, basename(pathname)) });
      }
      if (pathname.startsWith("/themes/")) {
        const asset = new URL("../../public" + pathname, import.meta.url);
        const body = await readFile(asset).catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (body) {
          const contentType = pathname.endsWith(".png") ? "image/png" : "image/webp";
          return route.fulfill({ contentType, body });
        }
      }
      return route.fulfill({ status: 404 });
    });

    await page.goto(origin + "/?threeWallpaperDebug=1");

    // 1. Reduced motion shows static Gemini Prism with zero Three.js canvas
    const [webpResp] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/themes/character-backgrounds/gemini-prism.webp") && response.ok()),
      page.getByRole("button", { name: "Gemini Prism" }).click(),
    ]);
    assert.equal(await webpResp.finished(), null);
    await page.waitForFunction(() =>
      getComputedStyle(document.body, "::before").backgroundImage.includes("gemini-prism.webp"));
    await page.evaluate(async () => {
      const img = new Image();
      img.src = "/themes/character-backgrounds/gemini-prism.webp";
      await img.decode();
    });
    const canvas = page.locator('canvas[data-character-background="character-gemini-prism"][data-three-wallpaper="true"]');
    await canvas.waitFor({ state: "detached" });

    // Capture static regions: face (centered at [1251, 238] -> ~[957, 182] in 1280x720)
    // and palm star (centered at [1120, 321] -> ~[857, 246])
    const faceClip = { x: 925, y: 125, width: 110, height: 110 };
    const starClip = { x: 775, y: 165, width: 155, height: 155 };
    const staticFace = await page.screenshot({ clip: faceClip, animations: "disabled" });
    const staticStar = await page.screenshot({ clip: starClip, animations: "disabled" });

    // 2. Enable motion -> mounts Three.js flagship stage without touching legacy motion/*.png atlas
    responsePaths.clear();
    await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const readyGemini = page.locator('canvas[data-character-background="character-gemini-prism"][data-three-wallpaper="true"][data-ready="true"]');
    await readyGemini.waitFor({ state: "visible" });
    assert.equal(await readyGemini.getAttribute("data-three-tier"), "flagship-3d");
    assert.equal(await readyGemini.getAttribute("data-focus-x"), "0.8");
    assert.equal(responsePaths.has("/themes/character-backgrounds/motion/gemini-prism.png"), false, "no legacy 2D warp atlas fetched");

    const snap0 = await page.evaluate(() => window.__pioraThreeWallpaperDebug?.snapshot());
    assert.ok(snap0);
    assert.deepEqual(snap0.effectIds, [
      "backdrop-plane",
      "aurora-ribbons",
      "starfield-nebula",
      "water-shimmer",
      "prism-star-rig",
      "floating-shards",
      "ambient-motes",
      "cursor-stardust",
    ]);

    // Frame 0 crop parity check before 3D effects fade in
    const restFace = await page.screenshot({ clip: faceClip, animations: "disabled" });
    const restDelta = await meanRgbDelta(staticFace, restFace);

    // Advance elapsed time into steady active 3D stage and inspect both regions
    await page.evaluate(() => window.__pioraThreeWallpaperDebug?.setElapsedForTest?.(2.4));
    const activeFace = await page.screenshot({ clip: faceClip, animations: "disabled" });
    const activeStar = await page.screenshot({ clip: starClip, animations: "disabled" });
    const faceDelta = await meanRgbDelta(staticFace, activeFace);
    const starDelta = await meanRgbDelta(staticStar, activeStar);
    t.diagnostic(`Gemini Prism restDelta=${restDelta.toFixed(2)}, faceDelta=${faceDelta.toFixed(2)}, starDelta=${starDelta.toFixed(2)}`);

    // Optional visual capture for manual inspection during dev verification
    if (process.env.PIORA_THREE_SCREENSHOT_DIR) {
      await mkdir(process.env.PIORA_THREE_SCREENSHOT_DIR, { recursive: true });
      await page.evaluate(() => {
        document.documentElement.style.setProperty("--app-background-overlay", "0%");
      });
      await page.screenshot({ path: join(process.env.PIORA_THREE_SCREENSHOT_DIR, "gemini-idle.png") });
    }

    assert.ok(restDelta < 3.0, `frame 0 matches static crop cleanly (restDelta=${restDelta.toFixed(2)})`);
    assert.ok(faceDelta < 18.0, `head breathes/tilts gently as a rigid unit without smearing (delta=${faceDelta.toFixed(2)})`);
    assert.ok(starDelta > 4.0, `3D prism star, magic circle, and rings animate visibly over palm (delta=${starDelta.toFixed(2)})`);

    // 3. AI mood reaction: running with 3 subagents energizes the stage & lights companion starlets
    await page.getByRole("button", { name: "Start running" }).click();
    await page.evaluate(() => {
      for (let i = 0; i < 16; i++) window.__pioraThreeWallpaperDebug?.setElapsedForTest?.(2.5 + i * 0.12);
    });
    const runningSnap = await page.evaluate(() => window.__pioraThreeWallpaperDebug?.snapshot());
    assert.ok(runningSnap.energy > 0.65, `running raises energy (${runningSnap.energy})`);
    assert.ok(runningSnap.companionCount > 1.5, `subagents activate companion starlets (${runningSnap.companionCount})`);
    if (process.env.PIORA_THREE_SCREENSHOT_DIR) {
      await page.screenshot({ path: join(process.env.PIORA_THREE_SCREENSHOT_DIR, "gemini-running.png") });
    }

    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hasFocus");
      window.dispatchEvent(new Event("focus"));
    });
    await page.mouse.click(905, 282);
    await page.waitForFunction(() => window.__pioraThreeWallpaperDebug?.snapshot().greetSpin > 0);
    const frameCount = await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      window.dispatchEvent(new Event("blur"));
      return window.__pioraThreeWallpaperDebug.snapshot().framesDrawn;
    });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)));
    assert.equal(await page.evaluate(() => window.__pioraThreeWallpaperDebug.snapshot().framesDrawn), frameCount);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hasFocus");
      window.dispatchEvent(new Event("focus"));
    });
    await page.waitForFunction((previous) => window.__pioraThreeWallpaperDebug?.snapshot().framesDrawn > previous, frameCount);

    // 4. Settings backdrop handoff moves the live Three.js canvas cleanly into .settings-backdrop
    await page.getByRole("button", { name: "Toggle settings" }).click();
    await page.waitForFunction(() =>
      Boolean(document.querySelector(".settings-backdrop > canvas[data-three-wallpaper='true']")));
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.waitForFunction(() =>
      Boolean(document.querySelector("body > canvas[data-three-wallpaper='true']")));

    // 5. Switch across other migrated character themes covering distinct visual personalities
    for (const [label, id, expectedEffects] of [
      ["GPT Cloud", "character-gpt-cloud", ["backdrop-plane", "aurora-ribbons", "floating-shards", "ambient-motes", "cursor-stardust"]],
      ["Whale Abyss", "character-whale-abyss", ["backdrop-plane", "aurora-ribbons", "water-shimmer", "floating-bubbles", "ambient-motes", "cursor-stardust"]],
      ["Whale Tide", "character-whale-tide", ["backdrop-plane", "aurora-ribbons", "water-shimmer", "floating-bubbles", "ambient-motes", "cursor-stardust"]],
      ["Kimi Moon", "character-kimi-moon", ["backdrop-plane", "aurora-ribbons", "starfield-nebula", "orbital-halo", "floating-shards", "ambient-motes", "cursor-stardust"]],
      ["Claude Rainlight", "character-claude-rainlight", ["backdrop-plane", "aurora-ribbons", "rain-streaks", "ambient-motes", "cursor-stardust"]],
      ["Grok Eclipse", "character-grok-eclipse", ["backdrop-plane", "aurora-ribbons", "starfield-nebula", "orbital-halo", "floating-shards", "ambient-motes", "cursor-stardust"]],
      ["Ernie Garden", "character-ernie-garden", ["backdrop-plane", "aurora-ribbons", "floating-petals", "ambient-motes", "cursor-stardust"]],
    ]) {
      responsePaths.clear();
      await page.getByRole("button", { name: label }).click();
      const target = page.locator(`canvas[data-character-background="${id}"][data-three-wallpaper="true"][data-ready="true"]`);
      await target.waitFor({ state: "visible" });
      assert.equal(await target.getAttribute("data-three-tier"), "ambient-3d");
      assert.equal(await target.getAttribute("data-focus-x"), "0.8");
      const snap = await page.evaluate(() => window.__pioraThreeWallpaperDebug?.snapshot());
      assert.equal(snap?.presetId, id);
      assert.deepEqual(snap?.effectIds, expectedEffects);
      assert.equal(await page.locator("video.character-background-performance").count(), 0);
      assert.equal([...responsePaths.keys()].some(path => path.includes("/performances/")), false, id);
      assert.equal(
        [...responsePaths.keys()].some((p) => p.includes("/motion/")),
        false,
        `${id} does not load legacy 2D warp atlas`,
      );
    }

    // Context loss reveals the original artwork until the existing stage can draw again.
    await page.getByRole("button", { name: "Gemini Prism" }).click();
    await readyGemini.waitFor({ state: "visible" });
    await readyGemini.evaluate(element => {
      window.wallpaperContextLoss = element.getContext("webgl2").getExtension("WEBGL_lose_context");
      window.wallpaperContextLoss.loseContext();
    });
    await readyGemini.waitFor({ state: "detached" });
    assert.match(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage), /gemini-prism\.webp/);
    await page.evaluate(() => window.wallpaperContextLoss.restoreContext());
    await readyGemini.waitFor({ state: "visible" });

    // Toggling animation off cleanly disposes and removes the Three.js canvas.
    await page.getByRole("button", { name: "Toggle animation" }).click();
    await page.locator('canvas[data-three-wallpaper="true"]').waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
