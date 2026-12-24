import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  getLocalePlugin,
  getSupportedLocales,
  registerLocale,
  resolveBrowserLocale,
} = await jiti.import("./registry.ts");

test("uses the first supported browser language and falls back to English", () => {
  assert.equal(resolveBrowserLocale(["zh-CN", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["en-US", "zh-CN"]), "en");
  assert.equal(resolveBrowserLocale(["fr-FR", "zh-CN"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["fr-FR"]), "en");
  assert.equal(resolveBrowserLocale([]), "en");
});

test("returns only registered locales", () => {
  assert.deepEqual(getSupportedLocales(), ["en", "zh-CN"]);
  assert.equal(getLocalePlugin("en").id, "en");
  assert.equal(getLocalePlugin("missing"), undefined);
});

test("room, Pocket and editor catalogs have English labels and matching interpolation fields", () => {
  const zh = getLocalePlugin("zh-CN").messages;
  const en = getLocalePlugin("en").messages;
  const fields = value => Array.from(value.matchAll(/\{([\w.-]+)\}/g), match => match[1]).sort();
  for (const section of ["roomSettings", "markdownEditor", "transferStation", "transferTree", "transferFrame",
    "pocketPanel", "pocketTodo", "pocketStorage", "pocketLauncher"]) {
    const keys = [...new Set([...Object.keys(zh), ...Object.keys(en)])].filter(key => key.startsWith(section + "."));
    assert.ok(keys.length, section);
    for (const key of keys) {
      assert.ok(zh[key]?.trim() && en[key]?.trim(), key);
      assert.doesNotMatch(en[key], /\p{Script=Han}/u, key);
      assert.deepEqual(fields(en[key]), fields(zh[key]), key);
    }
  }
});

test("allows a new locale plugin and rejects duplicate ids", () => {
  registerLocale({ id: "test", label: "Test", messages: { "common.ok": "OK" } });
  assert.equal(getLocalePlugin("test")?.label, "Test");
  assert.throws(() => registerLocale({ id: "test", label: "Again", messages: {} }));
});
