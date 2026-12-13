import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";

const repositoryRoot = resolve(import.meta.dirname, "..");
const desktopMain = await readFile(join(repositoryRoot, "desktop", "src", "main.ts"), "utf8");
const coordinator = await readFile(join(repositoryRoot, "desktop", "src", "startup-coordinator.ts"), "utf8");
const startup = await createJiti(import.meta.url).import("../desktop/src/startup-scene.ts");
const splashGenerator = await readFile(join(repositoryRoot, "scripts", "generate-portable-splash.ps1"), "utf8");

function readBitmapPixel(buffer, x, y) {
  assert.equal(buffer.toString("ascii", 0, 2), "BM");
  const pixelOffset = buffer.readUInt32LE(10);
  const width = buffer.readInt32LE(18);
  const height = buffer.readInt32LE(22);
  const bitsPerPixel = buffer.readUInt16LE(28);
  assert.equal(bitsPerPixel, 32, "portable splash must stay a 32-bit bitmap");
  assert.ok(x >= 0 && x < width && y >= 0 && y < Math.abs(height));
  const storedY = height > 0 ? height - 1 - y : y;
  const offset = pixelOffset + (storedY * width + x) * 4;
  return [buffer[offset + 2], buffer[offset + 1], buffer[offset]];
}

test("Electron startup cinematic stays local, escapable, muted and motion-aware", () => {
  const document = startup.createStartupDocument({ chinese: true, updated: true, version: '<bad>&"', video: 'data:video/mp4;base64,AA==', poster: 'data:image/jpeg;base64,AA==' });
  assert.equal(startup.STARTUP_SHELL_BACKGROUND, "#e6e9f1");
  assert.match(desktopMain, /import \{ STARTUP_SHELL_BACKGROUND \} from "\.\/startup-scene\.js"/);
  assert.match(desktopMain, /backgroundColor: STARTUP_SHELL_BACKGROUND/);
  assert.match(document, /<meta name="color-scheme" content="light">/);
  assert.ok(document.includes('<meta name="theme-color" content="' + startup.STARTUP_SHELL_BACKGROUND + '">'));
  assert.ok(document.includes(".piora main{background:" + startup.STARTUP_SHELL_BACKGROUND + "}"));
  assert.match(document, /\.piora footer\{[^}]*background:none;text-shadow:none/);
  assert.match(document, /\.piora video\{opacity:0\}/);
  assert.match(document, /\.piora video\.decoded\{opacity:1\}/);
  assert.match(document, /autoplay muted playsinline/);
  assert.match(document, /media-src data:/);
  assert.match(document, /prefers-reduced-motion/);
  assert.match(document, /clip\?\.pause\(\)/);
  assert.doesNotMatch(document, /piora-startup:\/\/continue|location\.href/);
  assert.match(document, /finishStartupIntro/);
  assert.match(document, /&lt;bad&gt;&amp;&quot;/);
  assert.match(document, /更新就绪/);
  assert.match(document, /body\.leaving\{opacity:0/);
  assert.match(coordinator, /playIntro = !portableSmoke/);
  assert.match(coordinator, /!playIntro \|\| !media\.video/);
  assert.match(coordinator, /setTimeout\(finishIntro, STARTUP_MEDIA_TIMEOUT_MS\)/);
  assert.equal(startup.STARTUP_CINEMATIC_MS, 8000);
  assert.equal(startup.STARTUP_MEDIA_TIMEOUT_MS, 10000);
  assert.equal(startup.STARTUP_RENDER_READY_CHANNEL, "pi:startup-render-ready");
  assert.ok(startup.STARTUP_MINIMUM_PLAY_MS >= 1500);
  assert.ok(startup.STARTUP_FADE_OUT_MS >= 200);
  assert.match(document, /class="film"/);
  assert.match(document, /\.film \.scene\{object-fit:contain\}/);
  assert.match(document, /\.piora \.scene\{object-fit:cover\}/);
  assert.match(document, /aspect-ratio > 5\/2\)\{\s*\.piora \.scene\{width:250vh;margin:auto;mask-image:/);
  assert.match(document, /aspect-ratio < 4\/5\)\{\s*\.piora \.scene\{height:125vw;margin:auto;mask-image:/);
  assert.doesNotMatch(document, /<video[^>]* poster=|POLARIS EXPEDITION|PX-06/);
  assert.match(document, /aria-keyshortcuts="Escape"/);
  assert.match(document, /addEventListener\('ended',continueStartup/);
  const fallback = startup.createStartupDocument({ chinese: false, updated: false, version: '1.0.0' });
  assert.doesNotMatch(fallback, /<video/);
  assert.match(fallback, /Starting Piora/);
});

test("intro playback completion, media failure and reduced motion all release startup", () => {
  const document = startup.createStartupDocument({ chinese: false, updated: true, version: '1.0.0', video: 'data:video/mp4;base64,AA==' });
  const script = document.match(/<script nonce="piora-startup">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  function playback(reducedMotion = false, hidden = false, readyState = 0) {
    const handlers = new Map();
    const changes = new Map();
    let pauses = 0;
    const clip = { readyState, classList: new Set(), pause: () => { pauses++; }, addEventListener: (name, handler) => handlers.set(name, handler) };
    const motion = { matches: reducedMotion, addEventListener: (name, handler) => changes.set(name, handler) };
    let signals = 0;
    const button = { hidden, addEventListener: (name, handler) => handlers.set(name, handler) };
    const classes = new Set(), reasons = [];
    runInNewContext(script, {
      document: { body: { classList: classes }, querySelector: selector => selector === "video" ? clip : button },
      matchMedia: () => motion,
      window: {
        addEventListener: (name, handler) => handlers.set(name, handler),
        piDesktop: { finishStartupIntro(reason) { signals++; reasons.push(reason); } },
      },
    });
    return { handlers, changes, motion, classes, clip, reasons, signals: () => signals, pauses: () => pauses };
  }
  const loading = playback();
  assert.ok(!loading.clip.classList.has("decoded"));
  loading.handlers.get("loadeddata")();
  assert.ok(loading.clip.classList.has("decoded"));
  assert.equal(loading.signals(), 0, "the first picture does not finish the intro");
  assert.ok(playback(false, false, 2).clip.classList.has("decoded"), "the first picture can already be decoded");
  for (const event of ['ended', 'error', 'click']) {
    const player = playback();
    assert.equal(player.signals(), 0);
    player.handlers.get(event)({ type: event });
    assert.equal(player.signals(), 1);
    assert.equal(player.classes.has("holding"), true);
    assert.equal(player.classes.has("still"), event !== "ended", "only natural completion keeps the final frame");
    assert.deepEqual(player.reasons, [event === "ended" ? "ended" : undefined]);
    player.handlers.get("error")(); player.handlers.get("ended")();
    assert.equal(player.signals(), 1, "completion is one-shot even when media emits again");
  }
  const keyboard = playback();
  keyboard.handlers.get("keydown")({ key: "Enter" });
  keyboard.handlers.get("keydown")({ key: "Escape", repeat: true });
  assert.equal(keyboard.signals(), 0);
  keyboard.handlers.get("keydown")({ key: "Escape" });
  keyboard.handlers.get("click")();
  assert.equal(keyboard.signals(), 1);
  assert.ok(keyboard.classes.has("still"));
  const locked = playback(false, true);
  assert.equal(locked.handlers.has("keydown"), false);
  assert.equal(locked.handlers.has("click"), false);
  assert.match(startup.createStartupDocument({ chinese: false, updated: false, version: "1", video: "x", allowSkip: false }), /id="skip-intro"[^>]* hidden/);
  const reduced = playback(true);
  assert.equal(reduced.pauses(), 1);
  assert.equal(reduced.signals(), 1);
  assert.ok(reduced.classes.has("still"));
  reduced.handlers.get("loadeddata")();
  assert.ok(reduced.classes.has("still"), "a late decode cannot replace the reduced-motion poster");
  const changed = playback();
  changed.motion.matches = true;
  changed.changes.get('change')();
  assert.equal(changed.pauses(), 1);
  assert.equal(changed.signals(), 1);
});

test("portable pre-extraction splash is generated from the same layered visual language", () => {
  assert.match(splashGenerator, /LinearGradientBrush/);
  assert.match(splashGenerator, /#080A0F/);
  assert.match(splashGenerator, /#101522/);
  assert.match(splashGenerator, /New-RoundedRectanglePath/);
  assert.match(splashGenerator, /for \(\$x = 0; \$x -le 520; \$x \+= 26\)/);
  assert.match(splashGenerator, /STARTING PIORA/);
  assert.match(splashGenerator, /LOCAL-FIRST/);
});

test("committed portable splash contains visibly distinct background and panel layers", async () => {
  const bitmap = await readFile(join(repositoryRoot, "desktop", "build", "portable-splash.bmp"));
  assert.equal(bitmap.readInt32LE(18), 520);
  assert.equal(Math.abs(bitmap.readInt32LE(22)), 300);

  const outerTop = readBitmapPixel(bitmap, 8, 8);
  const outerBottom = readBitmapPixel(bitmap, 510, 290);
  const panelCenter = readBitmapPixel(bitmap, 260, 150);
  const panelTop = readBitmapPixel(bitmap, 260, 30);
  const colors = new Set([outerTop, outerBottom, panelCenter, panelTop].map((rgb) => rgb.join(",")));

  assert.ok(colors.size >= 4, `startup layers collapsed into too few colors: ${[...colors].join(" | ")}`);
  assert.ok(outerTop.some((channel) => channel > 8), "outer background must not be pure black");
  assert.notDeepEqual(panelCenter, outerTop, "raised startup panel must separate from the canvas");
});
