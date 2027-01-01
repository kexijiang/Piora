import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { CHARACTER_THEMES } = await jiti.import("../character-themes.ts");
const { getBackgroundMotionKind } = await jiti.import("../backgrounds.ts");
const {
  CLAUDE_PUPPET_PRESET_IDS,
  GEMINI_PRISM_PRESET,
  THREE_CHARACTER_WALLPAPER_IDS,
  artworkRadiusToWorld,
  artworkToViewportUv,
  artworkToWorld,
  buildEffectsForPreset,
  computeArtworkUvCrop,
  computeCoverProjection,
  createThreeMoodController,
  isThreeCharacterWallpaper,
  resolveThreeWallpaperPreset,
  viewportToArtworkPx,
} = await jiti.import("./index.ts");

const {
  packThreeRuntimeBuffers,
  unpackThreeRuntimeBuffer,
  validateCustomThreeScriptSource,
} = await jiti.import("./custom-script/runtime-pack.ts");
const { buildCustomThreeSandboxSrcdoc } = await jiti.import("./custom-script/sandbox-document.ts");
const { SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME, SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE } = await jiti.import("./custom-script/sample-template.ts");

test("routes all 29 characters to exactly one renderer, including 20 Three.js looks with 6 personalities", () => {
  assert.equal(CHARACTER_THEMES.length, 29);
  assert.equal(CLAUDE_PUPPET_PRESET_IDS.size, 3);
  assert.equal(THREE_CHARACTER_WALLPAPER_IDS.length, 20);
  const chuhuaIds = CHARACTER_THEMES.filter(look => look.group === "chuhua").map(look => look.id);
  assert.equal(chuhuaIds.length, 6);
  for (const id of chuhuaIds) {
    assert.equal(getBackgroundMotionKind(id), "character");
    assert.equal(isThreeCharacterWallpaper(id), false, `${id} uses its own canvas scene`);
    assert.equal(resolveThreeWallpaperPreset(id), undefined);
  }
  assert.deepEqual([...THREE_CHARACTER_WALLPAPER_IDS, ...CLAUDE_PUPPET_PRESET_IDS, ...chuhuaIds].sort(),
    CHARACTER_THEMES.map(look => look.id).sort());

  for (const id of CLAUDE_PUPPET_PRESET_IDS) {
    assert.equal(isThreeCharacterWallpaper(id), false, `${id} stays on Claude puppet`);
    assert.equal(resolveThreeWallpaperPreset(id), undefined, `${id} has no Three.js preset`);
  }

  const personalities = new Set();
  for (const id of THREE_CHARACTER_WALLPAPER_IDS) {
    assert.equal(isThreeCharacterWallpaper(id), true, `${id} uses Three.js stage`);
    const preset = resolveThreeWallpaperPreset(id);
    assert.ok(preset, `preset exists for ${id}`);
    assert.equal(preset.schemaVersion, 1);
    assert.equal(preset.id, id);
    assert.equal(preset.focusX, 0.8, `${id} matches CSS 80% horizontal crop`);
    assert.equal(preset.focusY, 0.5);
    assert.ok(preset.personality, `${id} has a visual personality`);
    personalities.add(preset.personality);
    assert.ok(preset.ambientMotes.count >= 20 && preset.ambientMotes.count <= 96);
    assert.ok(preset.lightSpill, `${id} includes right-side ambient light spill`);
    const [ax, ay] = preset.lightSpill.anchor;
    assert.ok(ax > 0 && ax < 1672 && ay > 0 && ay < 941, `${id} anchor inside artwork bounds`);
  }
  assert.deepEqual(
    [...personalities].sort(),
    ["celestial-orbit", "cloud-sanctuary", "garden-breeze", "ocean-tide", "rain-study", "star-prism"],
  );

  assert.equal(isThreeCharacterWallpaper("aurora-glass"), false);
  assert.equal(isThreeCharacterWallpaper("nordic-ice-motion"), false);
  assert.equal(isThreeCharacterWallpaper(null), false);
  assert.equal(resolveThreeWallpaperPreset("unknown-theme"), undefined);
});

test("Gemini 娘 preset includes the bespoke 7-layer flagship stage and supports custom effect plugins", () => {
  const preset = resolveThreeWallpaperPreset("character-gemini-prism");
  assert.equal(preset, GEMINI_PRISM_PRESET);
  assert.equal(preset.tier, "flagship-3d");
  assert.ok(preset.characterMotion && preset.characterMotion.breathIntensity > 0 && preset.characterMotion.hairSwayIntensity > 0);
  assert.deepEqual(preset.prismStar?.anchor, [1120, 321]);
  assert.equal(preset.prismStar?.ringCount, 3);
  assert.equal(preset.prismStar?.richShowcase, true);
  assert.ok(preset.auroraRibbons);
  assert.ok(preset.cursorTrail);
  assert.ok(preset.starfield?.shootingStars);
  assert.equal(preset.starfield?.glints?.length, 4);
  assert.ok(preset.waterShimmer);

  const built = buildEffectsForPreset(preset);
  assert.deepEqual(
    built.map((e) => e.id),
    [
      "backdrop-plane",
      "aurora-ribbons",
      "starfield-nebula",
      "water-shimmer",
      "prism-star-rig",
      "floating-shards",
      "ambient-motes",
      "cursor-stardust",
    ],
  );

  // Future user custom effect plugins append cleanly via the plugin contract.
  const customPlugin = {
    id: "user-custom-fx",
    mount() {},
    resize() {},
    update() {},
    dispose() {},
  };
  const extended = buildEffectsForPreset(preset, [customPlugin]);
  assert.equal(extended.at(-1)?.id, "user-custom-fx");
});

test("cover projection matches CSS 80% crop math and preserves screen alignment across depths", () => {
  // 1672x941 artwork in 1100x760 viewport (horizontally cropped)
  const proj = computeCoverProjection({
    artworkWidth: 1672,
    artworkHeight: 941,
    viewportWidth: 1100,
    viewportHeight: 760,
    focusX: 0.8,
    focusY: 0.5,
  });

  const expectedScale = 760 / 941;
  assert.ok(Math.abs(proj.coverScale - expectedScale) < 1e-6);
  const expectedVisibleW = 1100 / expectedScale;
  assert.ok(Math.abs(proj.visibleWidth - expectedVisibleW) < 1e-6);
  assert.ok(Math.abs(proj.cropLeft - (1672 - expectedVisibleW) * 0.8) < 1e-6);
  assert.ok(Math.abs(proj.cropTop) < 1e-6);

  // Round-trip artwork pixel <-> viewport UV <-> artwork pixel
  const [u, v] = artworkToViewportUv(proj, 1120, 321);
  assert.ok(u > 0.5 && u < 0.9, `Gemini star stays on right half: u=${u}`);
  assert.ok(v > 0.25 && v < 0.45, `Gemini star vertical UV: v=${v}`);
  const [rtX, rtY] = viewportToArtworkPx(proj, u * proj.viewportWidth, v * proj.viewportHeight);
  assert.ok(Math.abs(rtX - 1120) < 1e-4);
  assert.ok(Math.abs(rtY - 321) < 1e-4);

  // Perspective depth compensation: world point at z=0.14 projects to exact same NDC as z=0
  const [x0, y0] = artworkToWorld(proj, 1120, 321, 0);
  const [x1, y1, z1] = artworkToWorld(proj, 1120, 321, 0.14);
  const ndcX0 = x0 / proj.cameraZ;
  const ndcX1 = x1 / (proj.cameraZ - z1);
  const ndcY0 = y0 / proj.cameraZ;
  const ndcY1 = y1 / (proj.cameraZ - z1);
  assert.ok(Math.abs(ndcX0 - ndcX1) < 1e-6);
  assert.ok(Math.abs(ndcY0 - ndcY1) < 1e-6);

  const r0 = artworkRadiusToWorld(proj, 58, 0);
  const r1 = artworkRadiusToWorld(proj, 58, 0.14);
  assert.ok(r0 > 0 && r1 > 0 && r1 < r0);

  // UV crop covers the visible fraction with flipped Y=0 at bottom
  const crop = computeArtworkUvCrop(proj);
  assert.ok(crop.offsetX > 0 && crop.scaleX < 1);
  assert.ok(Math.abs(crop.offsetY) < 1e-6 && Math.abs(crop.scaleY - 1) < 1e-6);
});

test("mood controller smoothly maps AI states, subagent counts, ripples, and greets", () => {
  const controller = createThreeMoodController([0.72, 0.64, 0.96], [0.55, 0.90, 1.0]);

  const idle = controller.step(0, { mood: "idle", runningSubagentCount: 0, pulseKey: null, pulseKind: null }, "idle");
  assert.ok(idle.energy < 0.3);
  assert.equal(idle.companionCount, 0);

  // Transition into thinking
  let state = idle;
  for (let i = 0; i < 20; i++) {
    state = controller.step(0.1, { mood: "waiting", runningSubagentCount: 0, pulseKey: null, pulseKind: null }, "thinking");
  }
  assert.ok(state.energy > 0.65, "thinking raises stage energy");
  assert.ok(state.ringExpansion > 0.7, "thinking expands astrolabe rings");
  assert.ok(state.inwardPull > 0.6, "thinking pulls stardust inward");

  // Running with 3 subagents lights up ~3 companion starlets
  for (let i = 0; i < 20; i++) {
    state = controller.step(0.1, { mood: "running", runningSubagentCount: 3, pulseKey: "run-1", pulseKind: "started" }, "working_tools");
  }
  assert.ok(state.companionCount > 2.8 && state.companionCount <= 3.05, `companionCount=${state.companionCount}`);
  assert.ok(state.orbitSpeed > 1.5);

  // Completion pulse triggers expanding ripple that decays back to 0
  const pulseStart = controller.step(0.05, { mood: "completed", runningSubagentCount: 0, pulseKey: "done-1", pulseKind: "completed" }, "success");
  assert.ok(pulseStart.ripple > 0 && pulseStart.ripple < 0.2);
  let afterPulse = pulseStart;
  for (let i = 0; i < 40; i++) {
    afterPulse = controller.step(0.05, { mood: "idle", runningSubagentCount: 0, pulseKey: "done-1", pulseKind: "completed" }, "idle");
  }
  assert.equal(afterPulse.ripple, 0, "ripple completes cleanly");

  // Greet triggers both spin and ripple
  controller.triggerGreet();
  const greetFrame = controller.step(0.05, { mood: "idle", runningSubagentCount: 0, pulseKey: "done-1", pulseKind: "completed" }, "idle");
  assert.ok(greetFrame.greetSpin > 0 && greetFrame.ripple > 0);
});

test("custom Three.js script validation, local runtime packing, and sandbox CSP invariants", () => {
  const valid = validateCustomThreeScriptSource(SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME, SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE);
  assert.equal(valid.name, SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME);
  assert.ok(valid.bytes > 200);

  assert.throws(() => validateCustomThreeScriptSource("bad.html", "console.log(1)"), /Only \.js or \.mjs/);
  assert.throws(() => validateCustomThreeScriptSource("empty.js", "   "), /empty/i);
  assert.throws(() => validateCustomThreeScriptSource("bin.js", "a\u0000b"), /Binary/);
  assert.throws(() => validateCustomThreeScriptSource("huge.js", "x".repeat(600_000)), /maximum size/);

  const core = new TextEncoder().encode("export const CORE = 1;");
  const mod = new TextEncoder().encode("import { CORE } from './three.core.js'; export { CORE };");
  const packed = packThreeRuntimeBuffers(core, mod);
  const unpacked = unpackThreeRuntimeBuffer(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength));
  assert.equal(unpacked.coreSource, "export const CORE = 1;");
  assert.equal(unpacked.moduleSource, "import { CORE } from './three.core.js'; export { CORE };");

  const html = buildCustomThreeSandboxSrcdoc("tok-123");
  assert.match(html, /default-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /worker-src blob:/);
  assert.match(html, /transferControlToOffscreen/);
  assert.match(html, /worker\.terminate\(\)/);
});
