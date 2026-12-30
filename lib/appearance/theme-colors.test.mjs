import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const loader = createJiti(import.meta.url);
const { BACKGROUND_INITIALIZATION_SCRIPT, BACKGROUND_PREFERENCE_STORAGE_KEY, DEFAULT_BACKGROUND_PREFERENCE,
  parseStoredBackgroundPreference, serializeBackgroundPreference } = await loader.import("../backgrounds.ts");
const { THEME_INITIALIZATION_SCRIPT, THEME_STORAGE_KEY } = await loader.import("../theme-preferences.ts");
const { withThemeColor, paletteKey } = await loader.import("./theme-colors.ts");

function prepaint(theme, preference) {
  const saved = new Map([[THEME_STORAGE_KEY, JSON.stringify({ theme })],
    [BACKGROUND_PREFERENCE_STORAGE_KEY, JSON.stringify(preference)]]);
  const properties = new Map();
  const root = { dataset: {}, classList: { toggle() {} }, style: { setProperty: (key, value) => properties.set(key, value) },
    setAttribute(key, value) { if (key === "data-theme") this.dataset.theme = value; } };
  const context = { document: { documentElement: root }, localStorage: { getItem: key => saved.get(key), setItem: (k, v) => saved.set(k, v) } };
  vm.runInNewContext(THEME_INITIALIZATION_SCRIPT, context);
  vm.runInNewContext(BACKGROUND_INITIALIZATION_SCRIPT, context);
  return properties;
}

test("custom palettes persist independently before paint, including when there is no wallpaper", () => {
  const plain = withThemeColor(DEFAULT_BACKGROUND_PREFERENCE, "light", { channel: "bg", color: "#deface" });
  const first = { ...plain, source: "builtin", presetId: "nordic-ice" };
  const edited = withThemeColor(first, "nordic", { channel: "accent", color: "#4030aa" });
  const motion = { ...edited, presetId: "nordic-ice-motion" };
  const restored = parseStoredBackgroundPreference(serializeBackgroundPreference(motion));
  assert.deepEqual(restored, motion);
  assert.notEqual(paletteKey("nordic", first), paletteKey("nordic", motion));
  assert.equal(prepaint("light", plain).get("--bg"), "#deface");
  assert.equal(prepaint("dark", plain).has("--bg"), false);
  assert.equal(prepaint("nordic", edited).get("--accent"), "#4030aa");
  assert.equal(prepaint("nordic", restored).has("--accent"), false);
  assert.deepEqual(withThemeColor(edited, "nordic", null), first);
  assert.deepEqual(withThemeColor(plain, "light", null), DEFAULT_BACKGROUND_PREFERENCE);
});

test("prepaint and hydration ignore non-color values and unknown settings", () => {
  const value = { ...DEFAULT_BACKGROUND_PREFERENCE, themeColors: {
    light: { bg: "url(https://invalid.example)", panel: "#ffff", text: ["#ffffff"], accent: "#123ABC", extra: "#111111" },
    fake: { text: "#555555" }, "light:removed": { text: "#222222" },
  } };
  assert.deepEqual([...prepaint("light", value)], [["--accent", "#123ABC"]]);
  assert.deepEqual(parseStoredBackgroundPreference(JSON.stringify(value)).themeColors, { light: { accent: "#123abc" } });
  assert.deepEqual(parseStoredBackgroundPreference(JSON.stringify({ ...value, themeColors: [] })), DEFAULT_BACKGROUND_PREFERENCE);
});

test("artwork matching follows hue and brightness and keeps readable text on both surfaces", async () => {
  const { artworkPalette } = await loader.import("./artwork-palette.ts");
  const channels = s => s.slice(1).match(/../g).map(c => parseInt(c, 16));
  const luminance = s => channels(s).map(v => v / 255).reduce((n, c, i) =>
    n + [0.2126, 0.7152, 0.0722][i] * (c < .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4), 0.05);
  const sample = rgb => artworkPalette(Uint8ClampedArray.from([...rgb, 255, 255, 0, 0, 0]));
  const pink = sample([255, 180, 219]), blue = sample([20, 32, 92]);
  assert.equal(pink.theme, "light");
  assert.equal(blue.theme, "dark");
  const [r,g,b] = channels(pink.colors.accent);
  assert.ok(r > b && b > g);
  const [x,y,z] = channels(blue.colors.accent);
  assert.ok(z > y && y > x);
  assert.equal(artworkPalette(new Uint8ClampedArray(4)), null);
  const samples = [pink, blue, sample([0, 0, 0]), sample([255, 255, 255]), sample([180, 255, 20])];
  for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) {
    for (let b = 0; b <= 255; b += 51) samples.push(sample([r, g, b]));
  }
  for (const { colors } of samples) {
    for (const surface of [colors.bg, colors.panel]) {
      const ratio = luminance(colors.text) / luminance(surface);
      assert.ok(Math.max(ratio, 1 / ratio) >= 7);
      const link = luminance(colors.accent) / luminance(surface);
      assert.ok(Math.max(link, 1 / link) >= 4.5);
    }
  }
});
