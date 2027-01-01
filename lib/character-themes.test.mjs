import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";
import sharp from "sharp";

const jiti = createJiti(import.meta.url);
const { CHARACTER_THEMES, CHARACTER_THEME_GROUPS } = await jiti.import("./character-themes.ts");
const { getCharacterWallpaperRig } = await jiti.import("./character-wallpaper-rigs.ts");
const { getCharacterPerformance, partBounds } = await jiti.import("./character-wallpaper-parts.ts");
const backgrounds = await jiti.import("./backgrounds.ts");
const themePreferences = await jiti.import("./theme-preferences.ts");
const { parsePreviousCharacterAppearance } = await jiti.import("./character-appearance.ts");
const { characterThemesZh, characterThemesEn } = await jiti.import("./i18n/messages/character-themes.ts");
const assetRoot = new URL("../public/themes/character-backgrounds/", import.meta.url);
const css = readFileSync(new URL("../app/character-themes.css", import.meta.url), "utf8");
const luminance = hex => {
  const [r,g,b] = hex.slice(1).match(/../g).map(c=>parseInt(c,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return r*.2126+g*.7152+b*.0722;
};
const contrast = (a,b) => (Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);

test("ships 29 distinct character looks in 13 groups with bilingual names", () => {
  assert.equal(CHARACTER_THEMES.length,29);
  assert.equal(new Set(CHARACTER_THEMES.map(t=>t.id)).size,29);
  assert.equal(CHARACTER_THEME_GROUPS.length,13);
  assert.deepEqual(Object.fromEntries(CHARACTER_THEME_GROUPS.map(g=>[g.id,CHARACTER_THEMES.filter(t=>t.group===g.id).length])),{
    chuhua:6,whale:3,gpt:3,claude:4,kitty:4,glm:1,ernie:1,qwen:1,kimi:1,seed:2,minimax:1,grok:1,gemini:1,
  });
  for (const group of CHARACTER_THEME_GROUPS) {
    const key = `appearance.characters.group.${group.id}`;
    assert.equal(characterThemesZh[key], group.zh);
    assert.equal(characterThemesEn[key], group.en);
  }
  for(const look of CHARACTER_THEMES){
    const preset=backgrounds.getBackgroundPreset(look.id);
    assert.equal(preset.asset,look.asset);
    assert.equal(preset.appearance,look.isDark?'dark':'light');
    assert.equal(themePreferences.isDarkTheme(look.id),look.isDark);
    assert.equal(characterThemesZh[`theme.${look.id}.name`], look.nameZh);
    assert.equal(characterThemesZh[preset.nameKey], look.nameZh);
    assert.equal(characterThemesEn[`theme.${look.id}.name`], look.nameEn);
    assert.equal(characterThemesEn[preset.nameKey], look.nameEn);
  }
  assert.equal(backgrounds.BACKGROUND_PRESETS.length,67);
  assert.equal(new Set(backgrounds.BACKGROUND_PRESETS.map(t=>t.id)).size,67);
});

test("all character images decode and have matching motion geometry and source notices", async () => {
  const expected=CHARACTER_THEMES.map(t=>t.asset.split('/').at(-1)).sort();
  const { artwork: provenance } = JSON.parse(readFileSync(new URL("provenance.json", assetRoot), "utf8"));
  assert.deepEqual(readdirSync(assetRoot).filter(n=>n.endsWith('.webp')).sort(),expected);
  assert.deepEqual(provenance.map(({ id }) => id).sort(), CHARACTER_THEMES.map(({ id }) => id).sort());
  for(const look of CHARACTER_THEMES){
    const file=look.asset.split('/').at(-1);
    const bytes=readFileSync(new URL(file,assetRoot));
    assert.ok(bytes.length<1.5*1024*1024);
    const image=await sharp(bytes).metadata();
    assert.equal(image.format,'webp');assert.ok(image.width>=1600&&image.height>=900);
    if (look.group === "chuhua") {
      const record = provenance.find(({ id }) => id === look.id);
      assert.match(record.method, /ImageGen/);
      assert.equal(record.outputSha256, createHash("sha256").update(bytes).digest("hex"), look.id);
      assert.deepEqual([image.width, image.height], [1672, 941], look.id);
    }
    if (look.group === "chuhua") {
      assert.equal(backgrounds.getBackgroundMotionKind(look.id), "character");
      assert.equal(getCharacterWallpaperRig(look.id), undefined, "Chuhua keeps the painted face still");
      assert.ok(look.focusX > 0 && look.focusX < 1 && look.focusY > 0 && look.focusY < 1);
      const position = [look.focusX, look.focusY].map(v => Number((100 * v).toFixed(1)) + "%").join(" ");
      assert.ok(css.includes(`html[data-app-background-preset="${look.id}"] { --chuhua-position: ${position}; }`), look.id);
      continue;
    }
    const rig = getCharacterWallpaperRig(look.id);
    assert.ok(rig, look.id);
    for (const [x, y, radiusX, radiusY] of [rig.head, rig.chest, ...rig.sway]) {
      assert.ok(x > 0 && x < image.width && y > 0 && y < image.height, look.id);
      assert.ok(radiusX > 0 && radiusY > 0, look.id);
    }
    assert.ok(rig.pins.length > 0, look.id);
    for (const [ax, ay, bx, by, radius] of rig.pins) {
      assert.ok(ax >= 0 && ax < image.width && bx >= 0 && bx < image.width, look.id);
      assert.ok(ay >= 0 && ay < image.height && by >= 0 && by < image.height, look.id);
      assert.ok(radius > 0, look.id);
    }
    assert.equal(rig.eyes.length, ['character-whale-rice', 'character-claude-rainlight'].includes(look.id) ? 1 : 2, look.id);
    for (const [leftX, leftY, rightX, rightY, upper, lower] of rig.eyes) {
      const [x, y, rx, ry] = rig.head;
      for (const [eyeX, eyeY] of [[leftX, leftY], [rightX, rightY]]) {
        assert.ok(((eyeX - x) / rx) ** 2 + ((eyeY - y) / ry) ** 2 < 1, look.id);
      }
      assert.ok(leftX < rightX && upper > 0 && lower > 0, look.id);
    }
  }
  assert.match(readFileSync(new URL('NOTICE.md',assetRoot),'utf8'),/ZipZipPipe/);
  assert.match(readFileSync(new URL('NOTICE.md',assetRoot),'utf8'),/CC BY-NC-SA 4\.0/);
  assert.match(readFileSync(new URL('NOTICE.md',assetRoot),'utf8'),/Sanrio/);
});

test("Amber Reading keeps the supporting fingers against the cheek and the thinking hand clear of the eye", async () => {
  const { HANDS } = await jiti.import("./character-wallpaper/puppet-director.ts");
  const live = new URL("claude-live/claude-lamp/", assetRoot);
  const rig = JSON.parse(readFileSync(new URL("rig.json", live), "utf8"));
  const still = readFileSync(new URL("claude-lamp.webp", assetRoot));
  const parts = readFileSync(new URL("parts-atlas.webp", live));

  // Sample small patches in sprite-local pixels. The moving arm encodes signed
  // distance in alpha, so 128 is the painted edge, not zero.
  async function coverage(image, [x, y], dx, dy, channel = 3) {
    const pixels = await sharp(image).extract({ left: x + dx, top: y + dy, width: 7, height: 7 })
      .extractChannel(channel).raw().toBuffer();
    return pixels.filter(value => value >= 128).length / pixels.length;
  }
  // In the still, the green channel separates lit skin from the dark auburn
  // gap between the curled fingers and cheek in the old pose.
  assert.ok(await coverage(still, [0, 0], 1352, 263, 1) > 0.85, "lit skin beside the chin");
  assert.ok(await coverage(parts, rig.parts.arm_back.atlas, 55, 44) > 0.85, "supporting knuckles");
  const thinking = rig.hands.frames[HANDS.indexOf("chin_rest")];
  assert.ok(await coverage(parts, thinking, 250, 35) > 0.85, "raised fingertips");
  assert.ok(await coverage(parts, thinking, 268, 30) < 0.15, "no curled fingers over the eye");

  const { artwork } = JSON.parse(readFileSync(new URL("provenance.json", assetRoot), "utf8"));
  const { dynamicWallpaper } = artwork.find(item => item.id === "character-claude-lamp");
  const placement = JSON.parse(readFileSync(new URL("../" + dynamicWallpaper.placement, import.meta.url), "utf8"));
  assert.equal(placement.referenceSha256, dynamicWallpaper.referenceSha256);
  assert.equal(createHash("sha256").update(still).digest("hex"), dynamicWallpaper.referenceSha256);
  assert.equal(createHash("sha256").update(parts).digest("hex"), dynamicWallpaper.outputSha256["parts-atlas.webp"]);
});

test("every choreography has a matching local restoration atlas and authored hinges", async () => {
  const directory = new URL("motion/", assetRoot);
  // Chuhua and Kitty Sakura Desk have their own stages without legacy atlases.
  const atlasLooks = CHARACTER_THEMES.filter(look => look.group !== "chuhua" && look.id !== "character-kitty-sakura-desk");
  assert.equal(atlasLooks.length, 22);
  const expected = atlasLooks.map(look => look.asset.split("/").at(-1).replace(".webp", ".png"));
  assert.deepEqual(readdirSync(directory).filter(file => file.endsWith(".png")).sort(), [...expected].sort());
  for (const [i, look] of atlasLooks.entries()) {
    const { parts, beats } = getCharacterPerformance(look.id);
    assert.ok(parts.length > 0 && parts.length <= 3, look.id);
    assert.ok(beats.every((beat, i) => beat > (i ? beats[i-1] : 0)), look.id);
    for (const part of parts) {
      assert.ok(part.outline.length >= 3 && Number.isFinite(part.angle) && part.angle !== 0, look.id);
      assert.ok(part.pivot.every(Number.isFinite) && part.follow >= 0 && part.follow <= 1, look.id);
    }
    const bounds = parts.map(partBounds);
    const atlas = await sharp(readFileSync(new URL(expected[i], directory))).metadata();
    assert.equal(atlas.width, bounds.reduce((width, rect) => width + rect[2], 0), look.id);
    assert.equal(atlas.height, Math.max(...bounds.map(rect => rect[3])), look.id);
    assert.equal(atlas.hasAlpha, true, look.id);
  }
});

test("character text, dim labels, links and primary buttons meet opaque-surface contrast", () => {
  for(const look of CHARACTER_THEMES){
    const block=css.match(new RegExp(`html\\[data-theme="${look.id}"\\] \\{([\\s\\S]*?)\\n\\}`))?.[1];
    assert.ok(block,look.id);
    const tokens=Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/gi)].map(m=>[m[1],m[2]]));
    for(const foreground of ['text','text-muted','text-dim','accent'])for(const background of ['bg','bg-panel']){
      assert.ok(contrast(tokens[foreground],tokens[background])>=4.5,`${look.id} ${foreground}/${background}`);
    }
    assert.ok(contrast(tokens['btn-primary-fg'],tokens['btn-primary-bg'])>=4.5,look.id);
    assert.ok(contrast(tokens['btn-primary-fg'],tokens['btn-primary-bg-hover'])>=4.5,`${look.id} hover`);
  }
});

test("every character background prepaints after restart and rejects unbundled roots", () => {
  for(const look of CHARACTER_THEMES){
    const props={};const root={dataset:{},style:{setProperty:(key,value)=>props[key]=value}};
    const preference={schemaVersion:1,source:'builtin',presetId:look.id,overlay:look.overlay,blur:0,sidebarOverlay:look.sidebarOverlay,filePanelOverlay:look.filePanelOverlay};
    vm.runInNewContext(backgrounds.BACKGROUND_INITIALIZATION_SCRIPT,{document:{documentElement:root},localStorage:{getItem:()=>JSON.stringify(preference)}});
    assert.equal(root.dataset.appBackgroundPreset,look.id);
    assert.equal(props['--app-background-image'],`url("${look.asset}")`);
    assert.equal(props['--app-background-overlay'],`${look.overlay}%`);
    assert.equal(props['--app-background-sidebar-overlay'],'36%');
    assert.equal(props['--app-background-file-panel-overlay'],'42%');
  }
  const raw=JSON.parse(readFileSync(new URL('manifest.json',assetRoot),'utf8'));
  for(const assetRoot of ['/themes/character-backgrounds/../../','/themes/arbitrary/','https://example.com/']){
    assert.throws(()=>backgrounds.parseBackgroundManifest({...raw,assetRoot}));
  }
});

test("legacy character default washes migrate before paint and hydration only once", () => {
  const { BACKGROUND_PREFERENCE_STORAGE_KEY: key, CHARACTER_OVERLAY_MIGRATION_KEY: marker } = backgrounds;
  for (const look of CHARACTER_THEMES) {
    const legacy = { schemaVersion: 1, source: 'builtin', presetId: look.id, overlay: look.overlay, blur: 0, sidebarOverlay: 82, filePanelOverlay: 86 };
    for (const firstPaint of [false, true]) {
      const saved = new Map([[key, JSON.stringify(legacy)]]);
      const storage = { getItem: name => saved.get(name) ?? null, setItem: (name, value) => saved.set(name, value) };
      const props = {};
      const root = { dataset: {}, style: { setProperty: (name, value) => props[name] = value } };
      if (firstPaint) {
        vm.runInNewContext(backgrounds.BACKGROUND_INITIALIZATION_SCRIPT, { document: { documentElement: root }, localStorage: storage });
        assert.equal(props['--app-background-sidebar-overlay'], '36%');
        assert.equal(props['--app-background-file-panel-overlay'], '42%');
      }
      assert.deepEqual(backgrounds.readStoredBackgroundPreference(storage), { ...legacy, sidebarOverlay: 36, filePanelOverlay: 42 });
      assert.equal(saved.get(marker), '1');
      assert.deepEqual(JSON.parse(saved.get(key)), { ...legacy, sidebarOverlay: 36, filePanelOverlay: 42 });
      // After migration, an explicit manual choice of the same old values wins.
      saved.set(key, JSON.stringify(legacy));
      vm.runInNewContext(backgrounds.BACKGROUND_INITIALIZATION_SCRIPT, { document: { documentElement: root }, localStorage: storage });
      assert.equal(props['--app-background-sidebar-overlay'], '82%');
      assert.deepEqual(backgrounds.readStoredBackgroundPreference(storage), legacy);
    }
  }
});

test("character overlay migration preserves custom tuning and works without storage writes", () => {
  const key = backgrounds.BACKGROUND_PREFERENCE_STORAGE_KEY;
  const legacy = { schemaVersion: 1, source: 'builtin', presetId: 'character-whale-tide', overlay: 64, blur: 0, sidebarOverlay: 82, filePanelOverlay: 86 };
  for (const changes of [{ overlay: 50 }, { blur: 1 }, { sidebarOverlay: 75 }, { filePanelOverlay: 60 }, { source: 'custom', presetId: null }, { presetId: 'aurora-glass' }]) {
    const custom = { ...legacy, ...changes };
    const saved = new Map([[key, JSON.stringify(custom)]]);
    const storage = { getItem: name => saved.get(name) ?? null, setItem: (name, value) => saved.set(name, value) };
    const root = { dataset: {}, style: { setProperty() {} } };
    vm.runInNewContext(backgrounds.BACKGROUND_INITIALIZATION_SCRIPT, { document: { documentElement: root }, localStorage: storage });
    assert.deepEqual(backgrounds.readStoredBackgroundPreference(storage), custom);
    assert.deepEqual(JSON.parse(saved.get(key)), custom);
  }
  const storage = { getItem: name => name === key ? JSON.stringify(legacy) : null, setItem() { throw new Error('storage unavailable'); } };
  const props = {};
  vm.runInNewContext(backgrounds.BACKGROUND_INITIALIZATION_SCRIPT, { document: { documentElement: { dataset: {}, style: { setProperty: (name, value) => props[name] = value } } }, localStorage: storage });
  assert.equal(props['--app-background-sidebar-overlay'], '36%');
  assert.equal(backgrounds.readStoredBackgroundPreference(storage).sidebarOverlay, 36);
});

test("saved previous appearance retains custom and built-in preferences without accepting malformed snapshots", () => {
  for(const source of ['none','builtin','custom']){
    const previous={theme:'ivory',background:{schemaVersion:1,source,presetId:source==='builtin'?'sage-paper':null,overlay:35,blur:2,sidebarOverlay:49,filePanelOverlay:67}};
    assert.deepEqual(parsePreviousCharacterAppearance(JSON.stringify(previous)),previous);
  }
  for(const value of [null,'bad','{}','{"theme":"unknown","background":{}}','{"theme":"light","background":{"source":"builtin","presetId":"missing"}}'])assert.equal(parsePreviousCharacterAppearance(value),null);
});
