import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [builder, previewBuilder, main, preload, appShell, updateDialog, styles, releaseWorkflow, previewWorkflow, publishPreviewWorkflow, desktopPackage] = await Promise.all([
  readFile(new URL("../desktop/electron-builder.yml", import.meta.url), "utf8"),
  readFile(new URL("../desktop/electron-builder.preview.yml", import.meta.url), "utf8"),
  readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8"),
  readFile(new URL("../desktop/src/preload.ts", import.meta.url), "utf8"),
  readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8"),
  readFile(new URL("../components/DesktopUpdateDialog.tsx", import.meta.url), "utf8"),
  readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/harmony-preview.yml", import.meta.url), "utf8"),
  readFile(new URL("../.github/workflows/publish-preview.yml", import.meta.url), "utf8"),
  readFile(new URL("../desktop/package.json", import.meta.url), "utf8").then(JSON.parse),
]);
const artifactVerifier = await readFile(new URL("../scripts/verify-preview-artifacts.mjs", import.meta.url), "utf8");

test("Windows installer lets users choose a location and preserves application data", () => {
  assert.match(builder, /- target: nsis/);
  assert.match(builder, /nsis:\s*[\s\S]*?oneClick: false/);
  assert.match(builder, /allowToChangeInstallationDirectory: true/);
  assert.match(builder, /perMachine: false/);
  assert.match(builder, /createDesktopShortcut: true/);
  assert.doesNotMatch(builder, /createDesktopShortcut: always/);
  assert.match(builder, /deleteAppDataOnUninstall: false/);
  assert.match(builder, /artifactName: \$\{productName\}-\$\{version\}-win-x64-setup\.\$\{ext\}/);
});

test("installed Piora preserves manual checks and supports scheduled silent installation", () => {
  assert.equal(desktopPackage.dependencies["electron-updater"], "6.8.11");
  assert.match(builder, /publish:\s*[\s\S]*?provider: github[\s\S]*?owner: kexijiang[\s\S]*?repo: Piora/);
  assert.match(main, /supported = app\.isPackaged[\s\S]*?process\.platform === "win32"/);
  assert.match(main, /!process\.env\.PORTABLE_EXECUTABLE_FILE/);
  assert.match(main, /automaticUpdateCheckTimer = setTimeout/);
  assert.match(main, /runningTaskCount > 0/);
  assert.match(main, /await shutdownPromise[\s\S]*?quitAndInstall\(silent\)/);
  assert.match(main, /new ScheduledDesktopUpdater/);
  assert.match(main, /updateBlockers\.size > 0/);
  assert.match(main, /const audience = "preview"/);
  assert.match(main, /source: "github"/);
  assert.doesNotMatch(main, /readUpdateSource|writeUpdateSource|pi:update-source-set/);
  assert.doesNotMatch(preload, /setUpdateSource|pi:update-source-set/);
  assert.match(main, /if \(desktopUpdateController.getState\(\).status === "unsupported"\) return;/);
  assert.match(main, /preparePreviewUpdateFeed/);
  assert.match(main, /!silent && !await desktopUpdateController\.prepareForInstall\(\)/);
  assert.ok(main.indexOf("!await desktopUpdateController.prepareForInstall()") < main.indexOf("await shutdownPromise"));
  assert.match(main, /net\.fetch\(url, \{\s*cache: "no-store"/);
});

test("the title bar opens the in-app update experience", () => {
  assert.match(main, /updateAvailable: "有更新"/);
  assert.match(main, /restartToInstall: "安装并重启"/);
  assert.match(preload, /pi:update-state-get/);
  assert.match(preload, /pi:update-state/);
  assert.match(preload, /pi:update-download/);
  assert.match(preload, /pi:update-install/);
  assert.match(appShell, /desktop-titlebar-update-button/);
  assert.match(appShell, /desktop-titlebar-menus[\s\S]*desktop-titlebar-update-button[\s\S]*desktop-titlebar-drag/);
  assert.match(appShell, /DesktopUpdateDialog/);
  assert.match(updateDialog, /本次更新/);
  assert.match(updateDialog, /已是最新版本/);
  assert.match(main, /checked\.status === "up-to-date"[\s\S]*focusMainWindow\("open-update"\)/);
  assert.doesNotMatch(main, /message: chinese \? "当前已经是最新版本"/);
  assert.match(updateDialog, /安装并重启/);
  assert.match(updateDialog, /role="progressbar"/);
  assert.match(updateDialog, /releaseNotes/);
  assert.match(styles, /\.desktop-titlebar-update-button/);
});

test("release workflow verifies and publishes updater metadata with the installer", () => {
  assert.match(releaseWorkflow, /verify-windows-update-artifacts\.mjs desktop\/release/);
  assert.match(releaseWorkflow, /\$env:GITHUB_REF_NAME = \$env:RELEASE_TAG\s+node scripts\/verify-preview-artifacts\.mjs\s+if \(\$LASTEXITCODE -ne 0\)/);
  assert.match(artifactVerifier, /"nsis-install"[\s\S]*?run\(installer, \["\/S", `\/D=\$\{installDirectory\}`\]/);
  assert.match(artifactVerifier, /"installed-smoke"[\s\S]*?smoke-test-portable\.mjs", installed,[\s\S]*?"--packaged-runtime"/);
  assert.match(releaseWorkflow, /\*-setup\.exe\.blockmap/);
  assert.match(releaseWorkflow, /desktop\/release\/\$\{\{ matrix\.channel \}\}\.yml/);
  assert.match(releaseWorkflow, /channel: latest/);
  assert.doesNotMatch(releaseWorkflow, /xiaoyi/i);
  assert.match(releaseWorkflow, /Piora-\$version-win-x64-setup\.exe/);
  assert.match(releaseWorkflow, /create-release-notes\.mjs/);
  assert.match(releaseWorkflow, /piora-release-notes-\$\{\{ needs\.release-ref\.outputs\.tag \}\}/);
  assert.match(releaseWorkflow, /--notes-file \$releaseNotesPath/);
});

test("preview build uploads an installable beta channel and automatic publication reuses the verified bytes", () => {
  assert.match(previewBuilder, /extends: electron-builder\.yml/);
  assert.match(previewBuilder, /releaseType: prerelease/);
  assert.match(previewBuilder, /channel: beta/);
  assert.match(previewWorkflow, /v\*-beta\.\*/);
  assert.match(previewWorkflow, /npm run dist:win:preview/);
  assert.match(previewWorkflow, /verify-windows-update-artifacts\.mjs desktop\/release/);
  assert.match(previewWorkflow, /Install and smoke-test preview installer/);
  assert.match(previewWorkflow, /desktop\/release\/\*-setup\.exe/);
  assert.match(previewWorkflow, /desktop\/release\/\$\{\{ matrix\.channel \}\}\.yml/);
  assert.match(previewWorkflow, /channel: beta/);
  assert.doesNotMatch(previewWorkflow, /xiaoyi/i);
  assert.match(previewWorkflow, /create-release-notes\.mjs/);
  assert.doesNotMatch(previewWorkflow, /gh release create/);
  assert.match(publishPreviewWorkflow, /workflow_dispatch:/);
  assert.match(publishPreviewWorkflow, /workflow_run:/);
  assert.doesNotMatch(publishPreviewWorkflow, /environment:/);
  assert.match(publishPreviewWorkflow, /run-id: \$\{\{ env\.BUILD_RUN_ID \}\}/);
  assert.match(publishPreviewWorkflow, /create-release-notes\.mjs \$env:PREVIEW_TAG accepted-release-notes\.md/);
  assert.match(publishPreviewWorkflow, /--notes-file \$releaseNotesPath/);
  assert.match(publishPreviewWorkflow, /--prerelease/);
});
