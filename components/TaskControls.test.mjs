import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const appShell = readFileSync(new URL("./AppShell.tsx", import.meta.url), "utf8");
const chatInput = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
const chatWindow = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const agentSession = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
const globalCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const settingsDialog = readFileSync(new URL("./SettingsDialog.tsx", import.meta.url), "utf8");
const settingsCss = readFileSync(new URL("./SettingsDialog.module.css", import.meta.url), "utf8");
const conversationPage = readFileSync(new URL("./settings/ConversationSettingsPage.tsx", import.meta.url), "utf8");
const promptsPage = readFileSync(new URL("./settings/PromptsSettingsPage.tsx", import.meta.url), "utf8");
const chatStoragePage = readFileSync(new URL("./settings/ChatStorageSettingsPage.tsx", import.meta.url), "utf8");
const archivedChats = readFileSync(new URL("./ArchivedChatsSettings.tsx", import.meta.url), "utf8");
const projectTools = readFileSync(new URL("./ProjectToolsConfig.tsx", import.meta.url), "utf8");
const settingsPages = readFileSync(new URL("../lib/settings-search.ts", import.meta.url), "utf8");

test("keeps conversation metadata and notifications out of the composer", () => {
  assert.doesNotMatch(chatInput, /TOOL_PRESETS|toolDropdown|soundEnabled|onAudioUnlock/);
  assert.match(settingsPages, /key:\s*"conversation"/);
  assert.match(settingsPages, /key:\s*"prompts"/);
  assert.match(promptsPage, /settings\.sessionTitlePromptTitle/);
  assert.match(promptsPage, /writeSessionTitlePrompt/);
  assert.match(conversationPage, /onNotificationToggle/);
  assert.doesNotMatch(settingsDialog, /taskControls\.preset/);
  assert.doesNotMatch(appShell, /model\.permissions/);
  assert.doesNotMatch(appShell, /topbar-more-button/);
});

test("automatically optimizes an unnamed session title after a completed turn", () => {
  assert.match(appShell, /onlyIfUnnamed: true/);
  assert.match(appShell, /readSessionTitlePrompt\(window\.localStorage\)/);
  assert.match(appShell, /automaticTitleRequestsRef/);
  assert.match(appShell, /void optimizeUnnamedSessionTitle\(sessionId\)/);
  assert.match(appShell, /extractEarlySessionTitleQuery\(session\.firstMessage\)/);
  assert.match(appShell, /void optimizeUnnamedSessionTitle\(session\.id, \{ seedQuery \}\)/);
  assert.match(appShell, /titleRunningSessionsRef/);
  assert.match(appShell, /window\.setInterval\(retry, 60_000\)/);
  assert.match(agentSession, /onAgentEnd\?\.\(sid\)/);
});

test("opens settings as a viewport-wide page above the complete application shell", () => {
  assert.match(appShell, /\{settingsPage\}/);
  assert.match(appShell, /display: settingsDialogOpen \? "none" : "block"/);
  assert.match(appShell, /const shownSubagent = !selectedRoom && !settingsDialogOpen && !historyDialogOpen/);
  assert.match(appShell, /const subagentPanelOpen = Boolean\(shownSubagent\)/);
  assert.match(appShell, /const effectiveRightPanelOpen = \(rightPanelOpen \|\| subagentPanelOpen\) && !settingsDialogOpen/);
  assert.match(appShell, /aria-hidden=\{!effectiveRightPanelOpen\}/);
  assert.match(settingsDialog, /createPortal/);
  assert.match(settingsDialog, /aria-modal="true"/);
  assert.match(settingsDialog, /document\.body/);
  assert.match(settingsCss, /\.backdrop\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s);
  assert.match(settingsDialog, /sections\[activeKey\]/);
  assert.match(settingsDialog, /onActiveKeyChange\(entry\.key\)/);
  assert.match(appShell, /<ModelsConfig[\s\S]*?embedded/);
  assert.match(appShell, /<SkillsConfig embedded/);
  assert.match(appShell, /<PluginsConfig[\s\S]*?embedded/);
  assert.match(appShell, /<CompanionSettingsDialog[\s\S]*?embedded/);
  assert.doesNotMatch(appShell, /setSettingsDialogOpen\(false\);\s*setModelsConfigOpen/);
});

test("settings exposes a Codex-style back button on the left", () => {
  assert.match(settingsDialog, /const backText = backLabel \?\? t\("settings\.back"\);/);
  assert.match(appShell, /backLabel=\{studio\.request \? \(locale === "zh-CN" \? "返回工作室" : "Back to Studio"\) : undefined\}/);
  const back = settingsDialog.match(/<button\s+className=\{styles\.backButton\}[\s\S]*?<\/button>/)?.[0];
  assert.ok(back, "a single settings back button owns the return action and both labels");
  assert.match(back, /name="arrowleft"/);
  assert.match(back, /onClick=\{onClose\}/);
  assert.match(back, /title=\{backText\}/);
  assert.match(back, /aria-label=\{backText\}/);
  assert.match(back, /className=\{styles\.backLabel\}>\{backText\}<\/span>/);
  assert.match(settingsDialog, /styles\.desktopBackdrop/);
  assert.match(settingsCss, /\.desktopBackdrop\s*\{[^}]*top:\s*36px/);
  assert.match(settingsCss, /\.backButton\s*\{[^}]*min-height:\s*var\(--control-height\)/);
});

test("settings owns archived chats instead of rendering them in project lists", () => {
  assert.match(settingsPages, /key: "archived"/);
  assert.match(settingsPages, /settings\.group\.appData/);
  assert.match(settingsPages, /key: "archived"[^\n]+icon: "history"/);
  assert.match(appShell, /archived:\s*\([\s\S]*?<ChatStorageSettingsPage/);
  assert.match(chatStoragePage, /<ArchivedChatsSettings/);
  assert.match(chatStoragePage, /<TrashSettings/);
  assert.match(archivedChats, /Promise\.all\(\[/);
  assert.match(archivedChats, /flags\[session\.id\]\?\.archived/);
  assert.match(archivedChats, /archived: false/);
  assert.match(archivedChats, /await requestSessionDeletion\(/);
});

test("settings search stays inside the settings page and navigates to matching sections", () => {
  assert.match(settingsDialog, /useDeferredValue\(searchQuery\)/);
  assert.match(settingsDialog, /settings\.searchPlaceholder/);
  assert.match(settingsDialog, /searchItems\.map/);
  assert.match(settingsDialog, /onActiveKeyChange\(entry\.section\)/);
  assert.match(settingsDialog, /setTargetItem\(\{ id: entry\.id \}\)/);
  assert.match(settingsCss, /\.searchResults/);
});

test("anchors soft top-bar panels inside the top bar coordinate system", () => {
  assert.match(appShell, /position:\s*"absolute"/);
  assert.match(appShell, /left:\s*leftInViewport - topBarRect\.left/);
  assert.match(appShell, /className="soft-top-panel"/);
  assert.match(globalCss, /\.soft-top-panel-header/);
  assert.match(globalCss, /\.soft-menu-item:hover/);
});

test("keeps the conversation branch navigator out of the main top bar", () => {
  assert.doesNotMatch(appShell, /<BranchNavigator/);
  assert.doesNotMatch(appShell, /onBranchDataChange=/);
  assert.doesNotMatch(appShell, /"branches"\s*\|/);
});

test("exposes project-scoped capabilities without permission tiers", () => {
  assert.match(agentSession, /handleCapabilitySelection/);
  assert.match(agentSession, /type: "set_capabilities"/);
  assert.doesNotMatch(chatInput, /SessionToolsControl/);
  assert.match(projectTools, /\/api\/project-tools/);
  assert.match(settingsPages, /key:\s*"tools"/);
  assert.doesNotMatch(agentSession, /toolPreset|permissionTier|PRESET_NONE/);
  assert.doesNotMatch(chatWindow, /onToolPresetChange|permissionPreset/);
});

test("keeps the file drawer toggle inside the shell and aligns both header states", () => {
  assert.doesNotMatch(appShell, /companion\.openPocket/);
  assert.match(appShell, /className=\{`topbar-control topbar-icon-button right-panel-toggle/);
  assert.match(appShell, /aria-controls="file-panel"/);
  assert.match(appShell, /<SessionHistoryWorkbench/);
  assert.match(appShell, /\{settingsPage\}/);
  assert.doesNotMatch(appShell, /\{appearanceOpen &&/);
  assert.doesNotMatch(appShell, /position:\s*"fixed", right:\s*8/);
  assert.doesNotMatch(globalCss, /\.right-panel-toggle\s*\{[^}]*top:/s);
});
