import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { computerModelProfile } from "../../scripts/computer/profile.mjs";
import { validateLabAction } from "../../scripts/computer/lab-scope.mjs";

test("computer comparison uses the desktop model and auth files from one profile, with explicit override first", async t => {
  const home = mkdtempSync(join(tmpdir(), "piora-computer-profile-"));
  const appData = join(home, "Piora");
  const desktop = join(home, "agent");
  const state = join(appData, "desktop-state.json");
  mkdirSync(appData);
  mkdirSync(desktop);
  t.after(() => {
    unlinkSync(state);
    for (const path of [desktop, appData, home]) rmdirSync(path);
  });
  const env = { APPDATA: home };
  const profile = (source, directory) => ({
    source,
    options: { authPath: join(directory, "auth.json"), modelsPath: join(directory, "models.json"), refreshOnCreate: false },
  });
  writeFileSync(state, "{}");
  assert.deepEqual(await computerModelProfile(env, home), profile("default", join(home, ".pi", "agent")));
  writeFileSync(state, JSON.stringify({ piAgentDirectory: desktop }));
  assert.deepEqual(await computerModelProfile(env, home), profile("desktop", desktop));
  writeFileSync(state, JSON.stringify({ piAgentDirectory: join(home, "unavailable") }));
  await assert.rejects(computerModelProfile(env, home), /unavailable/);
  writeFileSync(state, "broken");
  await assert.rejects(computerModelProfile(env, home), /Cannot read Piora/);
  assert.deepEqual(await computerModelProfile({ ...env, PI_CODING_AGENT_DIR: " " + home + " " }, home), profile("env", home));
});

test("the comparison lab accepts its own returned window ID only, never a model-selected window or system action", () => {
  const app = "PioraCuaLab";
  validateLabAction("observe", { app });
  assert.throws(() => validateLabAction("click", { app }), /start with observe/);
  assert.throws(() => validateLabAction("observe", { app, windowId: "123" }), /window ID/);
  validateLabAction("click", { windowId: "123", x: 340, y: 50 }, "123");
  validateLabAction("type", { text: "星河2026" }, "123");
  assert.throws(() => validateLabAction("click", { windowId: "321" }, "123"), /window ID/);
  assert.throws(() => validateLabAction("observe", { app: "Other" }, "123"), /application/);
  assert.throws(() => validateLabAction("key", { keys: ["Alt", "Tab"] }, "123"), /operation/);
  assert.throws(() => validateLabAction("click", { button: "right" }, "123"), /button/);
  assert.throws(() => validateLabAction("type", { text: "unapproved" }, "123"), /text/);
});
