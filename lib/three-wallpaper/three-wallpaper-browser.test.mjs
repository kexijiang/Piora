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

  await writeFile(cssLoader, String.raw`
    module.exports = source => {
      const classes = {};
      const css = source.replace(/:global\(([^)]+)\)|\.([a-zA-Z][\w-]*)/g, (_, global, name) =>
        global || "." + (classes[name] = "fixture-character-looks-" + name));
      return 'const style = document.createElement("style"); style.textContent = ' + JSON.stringify(css)
        + '; document.head.append(style); export default ' + JSON.stringify(classes) + ';';
    };
  `);

  await writeFile(entry, `
    import { useState } from "react";
    import { createPortal } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { BackgroundBootstrap } from "@/components/BackgroundBootstrap";
    import { ThemePaletteEditor } from "@/components/ThemePaletteEditor";
    import { CharacterThemeLooks } from "@/components/CharacterThemeLooks";
    import { NewSessionLauncher } from "@/components/NewSessionLauncher";
    import { useBackground } from "@/hooks/useBackground";
    import { useCharacterDirectorState } from "@/hooks/useCharacterDirectorState";
    import { useTheme } from "@/hooks/useTheme";
    import { I18nProvider } from "@/hooks/useI18n";
    import { publishAgentThemeMood, resetAgentThemeMoodStore } from "@/lib/appearance/agent-mood-store";

    function Fixture() {
      const { setBuiltin, preference, setMotionEnabled } = useBackground();
      const [phase, setPhase] = useState("idle");
      const [settings, setSettings] = useState(null);
      const [launcher, setLauncher] = useState(false);
      useCharacterDirectorState(true, phase);
      useTheme();

      return <>
        <div data-wallpaper-fixture-controls style={{ position: "relative", zIndex: 2, display: "flex", gap: 6, flexWrap: "wrap", padding: 8 }}>
          <button onClick={() => setBuiltin("character-gemini-prism")}>Gemini Prism</button>
          <button onClick={() => setBuiltin("character-gpt-cloud")}>GPT Cloud</button>
          <button onClick={() => setBuiltin("character-whale-abyss")}>Whale Abyss</button>
          <button onClick={() => setBuiltin("character-whale-tide")}>Whale Tide</button>
          <button onClick={() => setBuiltin("character-kimi-moon")}>Kimi Moon</button>
          <button onClick={() => setBuiltin("character-ernie-garden")}>Ernie Garden</button>
          <button onClick={() => setBuiltin("character-claude-rainlight")}>Claude Rainlight</button>
          <button onClick={() => setBuiltin("character-grok-eclipse")}>Grok Eclipse</button>
          <button aria-pressed={preference.motionEnabled !== false} onClick={() => setMotionEnabled(preference.motionEnabled === false)}>Toggle animation</button>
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
          <button onClick={() => {
            setPhase("idle");
            publishAgentThemeMood({
              currentActivity: { status: "idle", sessionId: "s1", event: { key: "done-1", kind: "completed" } },
              runningTasks: [],
              activeSessionId: "s1",
            });
          }}>Finish task</button>
          <button onClick={() => setSettings("empty")}>Toggle settings</button>
          <button onClick={() => setSettings("characters")}>Open character themes</button>
          <button onClick={() => setLauncher(v => !v)}>Toggle launcher</button>
        </div>
        {launcher && (
          <div className="workspace-main" style={{ position: "fixed", inset: 0 }}>
            <style>{".workspace-main *{box-sizing:border-box}"}</style>
            <NewSessionLauncher>
              <div data-composer-variant="launcher" style={{ height: 142 }} />
            </NewSessionLauncher>
          </div>
        )}
        {settings ? createPortal(
          <div className="settings-backdrop" style={{ position: "fixed", inset: 0, zIndex: 5 }}>
            <div style={{ position: "relative", zIndex: 2, boxSizing: "border-box", padding: 8, maxHeight: "100%", overflow: "auto" }}>
              <button onClick={() => setSettings(null)}>Close settings</button>
              {settings === "characters" && <><ThemePaletteEditor /><CharacterThemeLooks /></>}
            </div>
          </div>,
          document.body,
        ) : null}
        <BackgroundBootstrap />
      </>;
    }

    createRoot(document.getElementById("root")).render(<I18nProvider><Fixture /></I18nProvider>);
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
    module: { rules: [
      { test: /\.tsx?$/, exclude: /node_modules/, use: loader },
      { test: /\.module\.css$/, use: cssLoader },
    ] },
  });

  await new Promise((finish, reject) => compiler.run((error, stats) => {
    compiler.close((closeError) => {
      if (error || closeError) reject(error || closeError);
      else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else finish();
    });
  }));
}

async function meanRgbDelta(first, second, region) {
  const [a, b] = await Promise.all([first, second].map((frame) => {
    const pixels = sharp(frame).removeAlpha();
    if (region) pixels.extract(region);
    return pixels.raw().toBuffer();
  }));
  assert.equal(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function withCharacterPage(run) {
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

    await run(page, responsePaths);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("Three.js character wallpaper preserves artwork framing and renders six scene families", { timeout: 180000 }, async (t) =>
  withCharacterPage(async (page, responsePaths) => {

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
    const toggleAnimation = page.getByRole("button", { name: "Toggle animation" });
    const allCanvases = page.locator('canvas[data-three-wallpaper="true"]');
    await toggleAnimation.click();
    await allCanvases.waitFor({ state: "detached" });
  }));

async function verifyLiveAccent(page, selector) {
  const canvas = page.locator(selector);
  const node = await canvas.elementHandle();
  const color = page.locator('[data-theme-palette] input[name="accent"]');
  const change = value => color.evaluate((el, next) => {
    el.value = next;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  // Sample the transparent effects layer directly so a CSS-only tint cannot pass.
  const redBias = () => node.evaluate(el => {
    if (!el.isConnected) throw new Error("Recoloring replaced the wallpaper canvas");
    const data = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    let bias = 0;
    for (let i = 0; i < data.length; i += 16) bias += (data[i] - data[i + 1]) * data[i + 3];
    return bias;
  });
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    window.dispatchEvent(new Event("blur"));
  });
  try {
    // Chromium may move a read-heavy canvas to software after repeated pixel
    // reads. Establish the reference on the same backend as the reset frame.
    await redBias();
    await redBias();
    await page.evaluate(() => window.__pioraThreeWallpaperDebug.setElapsedForTest(2.5));
    const original = await redBias();
    await change("#ff0000");
    const red = await redBias();
    await change("#00ff00");
    assert.ok(red > original && original > await redBias(), "the same idle frame follows the selected glow color");
    await page.locator("[data-theme-palette] button").click();
    assert.equal(await redBias(), original, "reset restores the authored colors on the same canvas");
  } finally {
    await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event("focus")); });
    await node.dispose();
  }
}

async function sampleChuhuaLayer(page, advanceFrames = 0) {
  return page.locator("body > canvas[data-chuhua-wallpaper]").evaluate((canvas, frames) => {
    for (let i = 0; i < frames; i++) window.__pioraThreeWallpaperDebug.setElapsedForTest(2 + i * 0.05);
    const ctx = canvas.getContext("2d");
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let visible = 0;
    let opacity = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 18) visible++;
      opacity += pixels[i];
    }
    return { visible, opacity };
  }, advanceFrames);
}

async function checkEclipseFraming(page, size) {
  await page.setViewportSize(size);
  const stage = page.locator("body > canvas[data-chuhua-wallpaper]");
  await page.waitForFunction(() => {
    const debug = window.__pioraThreeWallpaperDebug.snapshot();
    return debug.viewportWidth === innerWidth + 64 && debug.viewportHeight === innerHeight + 64;
  });
  const result = await stage.evaluate(canvas => {
    const css = getComputedStyle(document.body, "::before");
    const { a, d, e, f } = canvas.getContext("2d").getTransform();
    const w = parseFloat(css.width), h = parseFloat(css.height);
    const k = Math.max(w / 1672, h / 941);
    const fx = parseFloat(css.backgroundPositionX) / 100;
    const fy = parseFloat(css.backgroundPositionY) / 100;
    // Project the center of the painted eclipse using the CSS crop and the actual canvas transform.
    const x = 944 * k + (w - 1672 * k) * fx;
    const y = 439 * k + (h - 941 * k) * fy;
    const bounds = canvas.getBoundingClientRect();
    const eyeX = bounds.left + (1416 * a + e) * bounds.width / canvas.width;
    const discLeft = bounds.left + (872 * a + e) * bounds.width / canvas.width;
    return {
      eyeMargin: innerWidth - eyeX,
      discLeft,
      dx: Math.abs(x - (944 * a + e) * w / canvas.width),
      dy: Math.abs(y - (439 * d + f) * h / canvas.height),
      pixels: canvas.width * canvas.height,
    };
  });
  assert.ok(result.dx < 1 && result.dy < 1, `painted and moving eclipse stay aligned: ${JSON.stringify(result)}`);
  assert.ok(result.eyeMargin >= 50 && result.discLeft >= 20, "the right eye and the disc stay inside the viewport");
  assert.ok(result.pixels <= 1_600_000, "resizing honors the canvas pixel budget");
  if (process.env.PIORA_THREE_SCREENSHOT_DIR) {
    await page.screenshot({ path: join(process.env.PIORA_THREE_SCREENSHOT_DIR, `eclipse-${size.width}.png`), animations: "disabled" });
  }
}

test("Chuhua cards preserve framing, react to clicks and completions, and restore motion preferences", { timeout: 180000 }, async (t) =>
  withCharacterPage(async (page, responsePaths) => {
    const button = name => page.getByRole("button", { name, exact: true });
    const canvases = page.locator("canvas[data-character-background]");
    const directory = process.env.PIORA_THREE_SCREENSHOT_DIR;
    if (directory) await mkdir(directory, { recursive: true });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    for (const scene of ["whale", "phoenix", "sword", "eclipse", "train", "spring"]) {
      const id = "character-chuhua-" + scene;
      const selector = `canvas[data-chuhua-wallpaper="${scene}"][data-character-background="${id}"][data-ready="true"]`;
      await button("Open character themes").click();
      await page.locator('[data-character-group="chuhua"]').click();
      const card = page.locator(`[data-appearance-look="${id}"]`);
      await card.locator("img").evaluate(img => img.decode());
      await card.click();
      await page.locator(".settings-backdrop > " + selector).waitFor({ state: "visible" });
      assert.equal(await card.getAttribute("aria-pressed"), "true");
      if (scene === "whale") await verifyLiveAccent(page, selector);
      await button("Close settings").click();
      await page.locator("body > " + selector).waitFor({ state: "visible" });
      assert.equal(await canvases.count(), 1, "the settings and chat surfaces share a single stage");
      assert.equal(responsePaths.get(`/themes/character-backgrounds/chuhua-${scene}.webp`), 200);
      await page.waitForFunction(() => window.__pioraThreeWallpaperDebug?.snapshot().framesDrawn > 2);
      const snapshot = await page.evaluate(() => window.__pioraThreeWallpaperDebug.snapshot());
      assert.equal(snapshot.tier, "canvas-2d");
      assert.deepEqual(snapshot.effectIds, ["chuhua-" + scene]);

      // Freeze automatic playback, then sample the same number of frames per scene.
      await page.evaluate(() => {
        Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
        window.dispatchEvent(new Event("blur"));
      });
      const first = await sampleChuhuaLayer(page);
      const idle = await sampleChuhuaLayer(page, 8);
      assert.ok(idle.visible > 10 && idle.visible < snapshot.canvasWidth * snapshot.canvasHeight / 3);
      assert.notEqual(first.opacity, idle.opacity, scene + " has visible ambient motion");
      await page.mouse.click(310, 370);
      const cue = await sampleChuhuaLayer(page, 22);
      t.diagnostic(`${scene} visible pixels, idle ${idle.visible}, cue ${cue.visible}`);
      assert.ok(cue.opacity > idle.opacity * 1.1, scene + " shows its own cue on a blank-area click");
      if (directory) {
        await page.evaluate(() => document.querySelector("[data-wallpaper-fixture-controls]").style.visibility = "hidden");
        await page.screenshot({ path: join(directory, "chuhua-" + scene + ".png"), animations: "disabled" });
      }
      if (scene === "eclipse") {
        await checkEclipseFraming(page, { width: 760, height: 940 });
        await checkEclipseFraming(page, { width: 2400, height: 900 });
        await checkEclipseFraming(page, { width: 1280, height: 720 });
      }
      await page.evaluate(() => document.querySelector("[data-wallpaper-fixture-controls]").style.removeProperty("visibility"));
      if (scene === "train") {
        await sampleChuhuaLayer(page, 52);
        await button("Start running").click();
        const running = await sampleChuhuaLayer(page, 8);
        await button("Finish task").click();
        const finished = await sampleChuhuaLayer(page, 22);
        assert.ok(finished.opacity > running.opacity * 1.1, "completion brings the paper swallows to life");
        await button("Finish task").click();
        const continued = await sampleChuhuaLayer(page, 1);
        assert.ok(continued.opacity > running.opacity * 1.1, "a duplicate completion does not restart the cue");
        await button("Reset idle").click();
      }
      await page.evaluate(() => {
        Reflect.deleteProperty(document, "hasFocus");
        window.dispatchEvent(new Event("focus"));
      });
    }

    // The empty launcher frees the center of the artwork. A conversation restores
    // the reading gradient, even when the wallpaper itself hasn't changed.
    const wash = () => page.evaluate(() => getComputedStyle(document.body, "::after").maskImage);
    const readingImage = await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage);
    await button("Toggle launcher").click();
    const prompt = page.locator('[data-composer-variant="launcher"]');
    await prompt.waitFor({ state: "visible" });
    const box = await prompt.boundingBox();
    const { height } = page.viewportSize();
    assert.ok(box.y > height * 0.6 && box.y + box.height <= height, "the prompt stays below the subject");
    assert.match(await wash(), /linear-gradient/);
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage), readingImage);
    await button("Toggle launcher").click();
    await prompt.waitFor({ state: "detached" });
    assert.equal(await wash(), "none");
    assert.equal(await page.evaluate(() => getComputedStyle(document.body, "::before").backgroundImage), readingImage);

    const finalId = "character-chuhua-spring";
    const checkStill = async () => {
      await page.waitForFunction(id => {
        const { theme, appBackgroundPreset } = document.documentElement.dataset;
        return theme === id && appBackgroundPreset === id &&
          getComputedStyle(document.body, "::before").backgroundImage.includes("chuhua-spring.webp");
      }, finalId);
      await canvases.waitFor({ state: "detached" });
    };
    await page.emulateMedia({ reducedMotion: "reduce" });
    await checkStill();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const spring = page.locator('body > canvas[data-chuhua-wallpaper="spring"][data-ready="true"]');
    await spring.waitFor({ state: "visible" });
    await button("Toggle animation").click();
    await checkStill();
    await page.reload();
    await checkStill();
    assert.equal(await button("Toggle animation").getAttribute("aria-pressed"), "false");
    await button("Toggle animation").click();
    await spring.waitFor({ state: "visible" });
    await page.reload();
    await spring.waitFor({ state: "visible" });
    assert.equal(await canvases.count(), 1);
  }));
