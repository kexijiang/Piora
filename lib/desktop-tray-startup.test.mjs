import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createJiti } from "jiti";

const { DesktopExtensionRegistry } = await createJiti(import.meta.url).import("../desktop/src/desktop-extension-registry.ts");

const mainSource = readFileSync(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
const builderConfig = readFileSync(new URL("../desktop/electron-builder.yml", import.meta.url), "utf8");
const packageVerifier = readFileSync(new URL("../scripts/verify-packaged-web.mjs", import.meta.url), "utf8");
const beforeBuild = readFileSync(new URL("../scripts/electron-before-build.cjs", import.meta.url), "utf8");
const afterPack = readFileSync(new URL("../scripts/electron-after-pack-licenses.cjs", import.meta.url), "utf8");
const supervisor = readFileSync(new URL("../desktop/src/server-supervisor.ts", import.meta.url), "utf8");
const portableTemplate = readFileSync(new URL("../desktop/build/portable-cache.nsi", import.meta.url), "utf8");

test("the packaged desktop app ships and installs a reliable system tray icon", () => {
  assert.match(builderConfig, /from:\s*build\/icon\.ico[\s\S]*?to:\s*tray-icon\.ico/);
  assert.match(mainSource, /join\(process\.resourcesPath,\s*"tray-icon\.ico"\)/);
  assert.match(packageVerifier, /await assertFile\(trayIconPath\)/);
  assert.match(mainSource, /tray\s*=\s*new Tray\(/);
  assert.match(mainSource, /tray\.on\("click",\s*\(\)\s*=>\s*focusMainWindow\(undefined, "tray"\)\)/);
  assert.ok(
    mainSource.indexOf("installTray();") < mainSource.indexOf("serverUrl = await server.start();"),
    "the tray should be available while the bundled service starts",
  );
});

test("closing the main window keeps Piora in the tray and the tray can quit completely", () => {
  assert.match(
    mainSource,
    /window\.on\("close",[\s\S]*?if \(quitRequested \|\| PORTABLE_SMOKE_TEST\) return;[\s\S]*?event\.preventDefault\(\);[\s\S]*?window\.hide\(\);/,
  );
  assert.match(mainSource, /"Quit Piora completely"[\s\S]*?quitRequested = true;[\s\S]*?app\.quit\(\);/);
  assert.match(mainSource, /app\.on\("before-quit",[\s\S]*?quitRequested = true;/);
  assert.doesNotMatch(mainSource, /app\.on\("window-all-closed",\s*\(\)\s*=>\s*app\.quit\(\)\)/);
});

test("startup reuses the visible shell without inflating the portable payload", () => {
  assert.match(builderConfig, /^compression:\s*normal$/m);
  assert.match(builderConfig, /electronLanguages:\s*\n\s+- en-US\s*\n\s+- zh-CN/);
  assert.match(mainSource, /const startup = createParallelStartupWindow\(logger, createMainWindowShell, PORTABLE_SMOKE_TEST\);\s*mainWindow = startup\.window;/);
  const overlaySource = readFileSync(new URL("../desktop/src/startup-overlay.ts", import.meta.url), "utf8");
  assert.match(overlaySource, /if \(portableSmoke\) \{\s*const direct = createStartupWindow\(log, createMainWindowShell, true\);/);
  assert.match(overlaySource, /window\.contentView\.addChildView\(overlayView\)/);
  assert.match(mainSource, /await loadApplicationWindow\(mainWindow, serverUrl, logger\);/);
  assert.doesNotMatch(mainSource, /startup\.window\.destroy\(\)/);
  assert.match(builderConfig, /beforeBuild:\s*\.\.\/scripts\/electron-before-build\.cjs/);
  assert.match(beforeBuild, /electron-updater[\s\S]*?return true/);
  assert.doesNotMatch(beforeBuild, /stockTemplatePath|portable-cache\.nsi/);
  assert.match(beforeBuild, /await stagePowerShell\(projectRoot\)/);
  assert.match(beforeBuild, /await stagePortableExtractor\(projectRoot\)/);
  assert.match(afterPack, /createWebRuntimeArchive\(stagedWebRoot, temporaryArchive\)/);
  assert.match(afterPack, /rm\(webRoot, \{ recursive: true, force: true \}\)/);
  assert.match(afterPack, /const dir = path\.join\(__dirname, 'runtime\.asar'\)/);
  assert.match(mainSource, /Packaged web runtime archive is missing/);
  assert.match(supervisor, /NODE_PATH: this\.options\.nodePath/);
  assert.match(packageVerifier, /NODE_PATH: join\(isolatedWebRoot, "runtime\.asar", "node_modules"\)/);
  assert.match(portableTemplate, /\$LOCALAPPDATA\\Piora\\portable\\\$\{UNPACK_DIR_NAME\}/);
  assert.match(portableTemplate, /\.piora-runtime-ready/);
  assert.doesNotMatch(portableTemplate, /SectionEnd[\s\S]*?RMDir \/r \$INSTDIR/);
  assert.equal(
    (mainSource.match(/new BrowserWindow\(/g) ?? []).length,
    6,
    "only the reusable main shell, three companion surfaces and on-demand DSH Pet/Meme settings should allocate BrowserWindows",
  );
});

test("DSH Pet settings allocate no startup window and reuse their isolated window on demand", async () => {
  const source = mainSource.slice(mainSource.indexOf("function initializeDshPet("), mainSource.indexOf("function isTrustedCompanionWindowSender("));
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const windows = [];
  let options, restores = 0;
  const env = {
    desktopExtensions: new DesktopExtensionRegistry(), dshPetSettings: undefined,
    piAgentDirectoryPath: "selected-agent",
    preparePetRoot: (agent, legacy) => { assert.equal(agent, "selected-agent"); assert.equal(legacy, "fixture"); return "selected-agent/piora/desktop-extensions/dsh-pet"; },
    app: { getPath: () => "fixture" }, join: (...parts) => parts.join("/"), URL,
    DshPetManager: class {
      constructor(value) { options = value; }
      restore() { restores++; }
    },
    BrowserWindow: class {
      constructor(settings) {
        this.settings = settings; this.destroyed = false; this.focuses = 0; this.handlers = {};
        this.webContents = { setWindowOpenHandler: handler => { this.openHandler = handler; }, on: (name, handler) => { this.handlers[name] = handler; } };
        windows.push(this);
      }
      isDestroyed() { return this.destroyed; }
      focus() { this.focuses++; }
      async loadURL(url) { this.url = url; }
      show() { this.visible = true; }
      on(name, handler) { this.handlers[name] = handler; }
      destroy() { this.destroyed = true; this.handlers.closed?.(); }
    },
  };
  runInNewContext(compiled + ";initializeDshPet();", env);
  assert.equal(restores, 1);
  assert.equal(options.root, "selected-agent/piora/desktop-extensions/dsh-pet");
  assert.equal(windows.length, 0, "registering the pet must not allocate a hidden settings renderer");
  const url = "http://127.0.0.1:12345/standalone-ai/#token=fixture";
  await options.openSettings(url);
  assert.equal(windows.length, 1);
  const window = windows[0];
  assert.equal(window.visible, true);
  assert.equal(window.url, url);
  assert.equal(window.settings.webPreferences.sandbox, true);
  assert.equal(window.settings.webPreferences.contextIsolation, true);
  assert.equal(window.settings.webPreferences.nodeIntegration, false);
  assert.equal(window.settings.webPreferences.preload, undefined);
  assert.equal(window.openHandler().action, "deny");
  await options.openSettings(url);
  assert.equal(windows.length, 1, "reopening settings reuses the existing renderer");
  assert.equal(window.focuses, 1);
  let prevented = false;
  window.handlers["will-navigate"]({ preventDefault() { prevented = true; } }, "https://external.example/");
  assert.equal(prevented, true);
  options.closeSettings();
  assert.equal(window.destroyed, true);
  await options.openSettings(url);
  assert.equal(windows.length, 2, "a closed settings window can be opened again");
  options.closeSettings();
});

test("DSH Meme panel is created on demand, reuses its sandbox, and authenticates only its origin", async () => {
  const source = mainSource.slice(mainSource.indexOf("function initializeDshMeme("), mainSource.indexOf("function initializeDshPet("));
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const windows = [];
  let options, restores = 0;
  const env = {
    desktopExtensions: new DesktopExtensionRegistry(), dshMeme: undefined, dshMemePanel: undefined, piAgentDirectoryPath: "selected-agent",
    join: (...parts) => parts.join("/"), __dirname: "desktop", URL,
    DshMemeManager: class {
      constructor(value) { options = value; }
      restore() { restores++; }
    },
    BrowserWindow: class {
      constructor(settings) {
        this.settings = settings; this.destroyed = false; this.focuses = 0; this.handlers = {};
        this.webContents = {
          session: { webRequest: { onBeforeSendHeaders: handler => { this.headers = handler; } } },
          setWindowOpenHandler: handler => { this.openHandler = handler; },
          on: (name, handler) => { this.handlers[name] = handler; },
        };
        windows.push(this);
      }
      isDestroyed() { return this.destroyed; }
      focus() { this.focuses++; }
      async loadURL(url) { this.url = url; }
      show() { this.visible = true; }
      on(name, handler) { this.handlers[name] = handler; }
      destroy() { this.destroyed = true; this.handlers.closed?.(); }
    },
  };
  runInNewContext(compiled + ";initializeDshMeme();", env);
  assert.equal(restores, 1);
  assert.equal(options.root, "selected-agent/piora/desktop-extensions/dsh-meme");
  assert.equal(windows.length, 0, "startup must not allocate a hidden meme renderer");
  const url = "http://127.0.0.1:12345/memes-panel";
  await options.openPanel(url, "fixture-token");
  const window = windows[0];
  assert.equal(window.visible, true);
  assert.equal(window.url, url);
  assert.equal(window.settings.webPreferences.sandbox, true);
  assert.equal(window.settings.webPreferences.contextIsolation, true);
  assert.equal(window.settings.webPreferences.nodeIntegration, false);
  assert.equal(window.settings.webPreferences.preload, undefined);
  assert.equal(window.openHandler().action, "deny");
  let headers;
  window.headers({ url, requestHeaders: {} }, result => { headers = result.requestHeaders; });
  assert.equal(headers.Authorization, "Bearer fixture-token");
  window.headers({ url: "https://external.example/", requestHeaders: headers }, result => { headers = result.requestHeaders; });
  assert.equal(headers.Authorization, undefined, "never leak the local token to another origin");
  await options.openPanel(url, "fixture-token");
  assert.equal(windows.length, 1);
  assert.equal(window.focuses, 1);
  let prevented = false;
  window.handlers["will-navigate"]({ preventDefault() { prevented = true; } }, "https://external.example/");
  assert.equal(prevented, true);
  options.closePanel();
  assert.equal(window.destroyed, true);
  await options.openPanel(url, "new-token");
  assert.equal(windows.length, 2);
  options.closePanel();
});

test("startup defers secondary UI and does not run an endless loading animation", () => {
  const appShellSource = readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
  for (const component of [
    "ModelsExperience",
    "SkillsConfig",
    "PluginsConfig",
    "CompanionSettingsDialog",
    "SessionHistoryWorkbench",
    "CommandPalette",
  ]) {
    assert.match(appShellSource, new RegExp(`dynamic\\(\\(\\) => import\\(\\"\\./${component}\\"\\)`));
  }
  assert.match(appShellSource, /const settingsPage = settingsDialogOpen \?/);
  assert.match(appShellSource, /\{commandPaletteOpen \? \(/);
  const startupSource = readFileSync(new URL("../desktop/src/startup-scene.ts", import.meta.url), "utf8");
  assert.doesNotMatch(startupSource, /animation:[^;}]* infinite/);
  assert.doesNotMatch(startupSource, /playsinline loop/);
  assert.match(startupSource, /animation:pulse 1\.5s ease-in-out 6 alternate both/);
  assert.match(startupSource, /\.holding \.beacon\{animation:none\}/);
});

test("desktop warms the initial model catalog before navigating to the landing page", () => {
  assert.match(mainSource, /function warmInitialModelCatalog\(/);
  assert.match(mainSource, /fetch\(new URL\("\/api\/models", url\)/);
  assert.match(mainSource, /headers: \{ \[DESKTOP_TOKEN_HEADER\]: token \}/);
  const warmupCall = mainSource.indexOf("warmInitialModelCatalog(serverUrl, token, logger);");
  const landingNavigation = mainSource.lastIndexOf("await loadApplicationWindow(mainWindow, serverUrl, logger);");
  assert.ok(warmupCall >= 0 && warmupCall < landingNavigation);
});
