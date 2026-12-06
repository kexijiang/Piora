import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [sidebar, sidebarNavigation, settings, settingsCss, rightPanel, workspaceCss, shell, desktopMain, preload, commands, settingsPages, globalCss] = await Promise.all([
  readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/SidebarNavigation.tsx", import.meta.url), "utf8"),
  readFile(new URL("./SettingsDialog.tsx", import.meta.url), "utf8"),
  readFile(new URL("./SettingsDialog.module.css", import.meta.url), "utf8"),
  readFile(new URL("./workspace/RightPanel.tsx", import.meta.url), "utf8"),
  readFile(new URL("./workspace/WorkspacePanel.module.css", import.meta.url), "utf8"),
  readFile(new URL("./AppShell.tsx", import.meta.url), "utf8"),
  readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8"),
  readFile(new URL("../desktop/src/preload.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/commands.ts", import.meta.url), "utf8"),
  readFile(new URL("../lib/settings-search.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
]);

test("Activity replaces project navigation in the sidebar without a second workspace feed", () => {
  assert.equal((sidebar.match(/<SidebarActivityArea\b/g) ?? []).length, 1);
  assert.match(sidebar, /className=\{styles\.projectMode\} hidden=\{activity\.open\}/);
  assert.match(sidebar, /<div className=\{styles\.projectMode\} hidden=\{activity\.open\}>\s*\{onSelectRoom \? \(\s*<RoomSidebarSection/);
  assert.match(sidebarNavigation, /aria-pressed=\{props\.activityView\}/);
  assert.match(sidebarNavigation, /activityView \? t\("activity\.returnToChats"\) : activityLabel/);
  assert.match(sidebarNavigation, /onClick=\{\(\) => props\.onToggleActivity\(\)\}[\s\S]*?<AliIcon name="list-filter"/);
  assert.doesNotMatch(shell, /SidebarActivityArea|ActivityWorkspace/);
  assert.doesNotMatch(sidebarNavigation, /onOpenPlugins|onOpenSkills/);
  assert.match(sidebarNavigation, /onOpenSettings/);
});

test("settings show every available page in one directory with a narrow-window toggle", () => {
  assert.match(settingsPages, /labelKey: "settings\.page\.app"/);
  assert.match(settingsPages, /labelKey: "settings\.conversation"/);
  assert.match(settingsPages, /labelKey: "settings\.extensions"/);
  assert.match(settingsPages, /settings\.group\.experience/);
  assert.match(settingsPages, /settings\.group\.modelWorkflow/);
  assert.match(settingsPages, /settings\.group\.capabilities/);
  assert.match(settingsPages, /settings\.group\.connections/);
  assert.match(settingsPages, /settings\.group\.appData/);
  assert.match(settings, /SETTINGS_GROUPS\.flatMap/);
  assert.match(settings, /sections\[entry\.key\] !== undefined/);
  assert.match(settings, /className=\{styles\.navGroupItems\}/);
  assert.doesNotMatch(settings, /expandedGroup|aria-expanded=\{expanded\}|styles\.mobileCategories|styles\.mobilePages/);
  assert.doesNotMatch(settings, /role="tablist"/);
  assert.match(settingsCss, /--settings-nav-width:\s*clamp\(192px, 16\.4vw, 252px\)/);
  assert.match(settingsCss, /grid-template-columns:\s*var\(--settings-nav-width\) minmax\(0, 1fr\)/);
  assert.match(settingsCss, /\.desktopGroups\s*\{[^}]*overflow:\s*auto/);
  assert.match(settings, /aria-controls=\{directoryId\}[\s\S]*?aria-expanded=\{showDirectory\}/);
  assert.match(settingsCss, /\.workspace\[data-directory="true"\] \.desktopGroups \{ display: block; \}/);
  assert.match(settingsCss, /\.contentCanvas/);
  assert.match(settingsCss, /@media \(max-width: 760px\)/);
  assert.match(settingsCss, /@media \(max-width: 520px\)/);
});

test("desktop chrome has one Settings entry and no duplicate Features menu", () => {
  assert.equal((desktopMain.match(/sendMenuAction\("settings"\)/g) ?? []).length, 1);
  assert.doesNotMatch(desktopMain, /app-menu-features|模型设置|技能管理|插件管理|宠物设置/);
  assert.doesNotMatch(shell, /id: "features"/);
  assert.doesNotMatch(preload, /"features"/);
});

test("file lookup stays in Files and the standalone Search tab is removed", () => {
  assert.doesNotMatch(rightPanel, /SearchPanel|workspace-search|"search"/);
  assert.match(shell, /navigate\.searchFiles[\s\S]*?setRightPanelTab\("files"\)/);
  assert.doesNotMatch(commands, /command\("panel\.search"/);
});

test("the compact command input uses the shared inset field focus treatment", () => {
  assert.match(workspaceCss, /\.commandInputWrap > input \{[^}]*height: 30px;/);
  assert.match(globalCss, /input:where\(:not\([\s\S]*?\)\):focus:enabled,\s*textarea:focus:enabled,\s*select:focus:enabled \{[^}]*outline: 1px solid var\(--input-focus-color, var\(--accent\)\);[^}]*outline-offset: -1px;/);
  assert.match(workspaceCss, /\.terminalComposer \.commandInputWrap > input \{[^}]*--input-focus-color: #8bd5ca;/);
  assert.doesNotMatch(workspaceCss, /\.searchControls > input,\.commandInputWrap > input/);
});

test("workspace actions share compact subtle button styling", () => {
  assert.match(workspaceCss, /\.iconAction \{[^}]*width: 28px;/);
  assert.match(workspaceCss, /\.iconAction:focus-visible \{[^}]*outline: 0/);
  assert.match(workspaceCss, /\.primaryAction \{/);
  assert.match(workspaceCss, /\.reviewToolbar button[^}]*min-height: var\(--control-height-compact\);/);
  assert.match(workspaceCss, /\.reviewToolbarActions > button\[aria-pressed="true"\] \{[^}]*var\(--accent\) 24%, var\(--border\)[^}]*var\(--accent\) 9%, transparent/);
});
