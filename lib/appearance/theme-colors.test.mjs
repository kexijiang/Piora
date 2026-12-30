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
