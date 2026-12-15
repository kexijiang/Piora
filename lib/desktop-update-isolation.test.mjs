import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url);
const { DesktopUpdateController } = await jiti.import("../desktop/src/app-updater.ts");
const { ScheduledDesktopUpdater } = await jiti.import("../desktop/src/update-schedule.ts");
const main = await readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
const flags = main.slice(main.indexOf("const PORTABLE_SMOKE_TEST"), main.indexOf("const VERIFY_SMOKE_SINGLE_INSTANCE"));
const initialize = main.slice(main.indexOf("function initializeDesktopUpdater("), main.indexOf("function installApplicationMenu("));
const { outputText } = ts.transpileModule(flags + initialize, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });

// Exercise the actual startup wiring without running Electron or contacting an update service.
function start(env, isPackaged = true) {
  const autoUpdater = new EventEmitter();
  const timers = [];
  const timer = (_, ms) => { timers.push(ms); return { unref() {} }; };
  let registrations = 0;
  const controller = runInNewContext(outputText + "\ninitializeDesktopUpdater({}); desktopUpdateController;", {
    process: { env, argv: [], platform: "win32" },
    readScheduledFailure: () => undefined,
    app: { isPackaged, getLocale: () => "en", getVersion: () => "0.7.1-beta.7", getPath: () => "isolated" },
    DesktopUpdateController, ScheduledDesktopUpdater, autoUpdater,
    updateSchedule: null, desktopUpdateController: null, scheduledUpdateTimer: null, automaticUpdateCheckTimer: null,
    readUpdateSchedule: () => ({ enabled: true, time: "03:00" }),
    registerDesktopUpdateStateHandler() { registrations++; },
    publishDesktopUpdateState() {}, setTimeout: timer, setInterval: timer,
  });
  assert.equal(registrations, 1);
  return { controller, timers, autoUpdater };
}

test("a packaged UI test cannot check for or install updates even with the default schedule enabled", async () => {
  for (const env of [
    { PIORA_COMPANION_UI_TEST: "1", PIORA_COMPANION_UI_TEST_USER_DATA: "isolated" },
    { PIORA_COMPANION_UI_TEST: "1" },
    { PIORA_SMOKE_TEST: "1" },
    { PORTABLE_EXECUTABLE_FILE: "portable.exe" },
  ]) {
    const { controller, timers, autoUpdater } = start(env);
    assert.equal(controller.getState().status, "unsupported");
    assert.deepEqual(autoUpdater.eventNames(), []);
    assert.deepEqual(timers, []);
    await controller.checkForUpdates();
    assert.equal(controller.getState().status, "unsupported");
    assert.equal(controller.quitAndInstall(true), false);
  }
});

test("ordinary Windows installs retain manual checks, startup checks and scheduled updates", () => {
  for (const env of [{}, { PIORA_COMPANION_UI_TEST: "0" }]) {
    const { controller, timers, autoUpdater } = start(env);
    assert.equal(controller.getState().status, "idle");
    assert.ok(autoUpdater.listenerCount("update-available") > 0);
    assert.equal(autoUpdater.autoDownload, false);
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    assert.deepEqual(timers, [30_000, 5_000]);
  }
  assert.equal(start({}, false).controller.getState().status, "unsupported");
});
