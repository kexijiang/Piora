import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PANEL_TOOLS, visiblePanelTools } from "../../lib/workspace/panel-tools.ts";

const rightPanel = fs.readFileSync(new URL("./RightPanel.tsx", import.meta.url), "utf8");
const review = fs.readFileSync(new URL("./ReviewPanel.tsx", import.meta.url), "utf8");
const pushDialog = fs.readFileSync(new URL("./GitPushDialog.tsx", import.meta.url), "utf8");
const changeList = fs.readFileSync(new URL("./ChangeList.tsx", import.meta.url), "utf8");
const shell = fs.readFileSync(new URL("../AppShell.tsx", import.meta.url), "utf8");
const panelLayout = fs.readFileSync(new URL("../../hooks/useRightPanelLayout.ts", import.meta.url), "utf8");
const sidebar = fs.readFileSync(new URL("../SessionSidebar.tsx", import.meta.url), "utf8");
const designPanel = fs.readFileSync(new URL("./design-to-harmony/DesignToHarmonyPanel.tsx", import.meta.url), "utf8");

test("workspace actions require their real file and composer handlers", () => {
  const panelProps = rightPanel.match(/interface Props \{([\s\S]*?)\n\}/)?.[1];
  const mounted = shell.match(/<RightPanel\s([\s\S]*?)\/><\/div>/)?.[1];
  assert.ok(mounted);
  assert.ok(panelProps);
  for (const [prop, handler] of [
    ["onOpenFile", "handleOpenFile"],
    ["onMention", "handleAtMention"],
    ["onMentions", "handleAtMentions"],
    ["onMentionLines", "handleFileLineMention"],
    ["onGuideAgent", "handleGuideAgent"],
  ]) {
    assert.ok(panelProps.includes(prop + ":"), prop + " is required");
    assert.ok(mounted.includes(prop + "={" + handler + "}"), prop + " uses " + handler);
  }
  assert.match(shell, /const handleGuideAgent[\s\S]*?setRightPanelMaximized\(false\)[\s\S]*?roomWorkspaceRef\.current\?\.guideMember[\s\S]*?chatInputRef\.current\?\.prependText\(prompt\)[\s\S]*?chatInputRef\.current\?\.focus\(\)/);
  assert.match(rightPanel, /<FileExplorer[^>]*onAtMentions=\{props\.onMentions\}/);
  assert.match(rightPanel, /<DesignToHarmonyPanel[\s\S]*?onGuideAgent=\{props\.onGuideAgent\}/);
  assert.match(designPanel, /onClick=\{\(\) => onGuideAgent\(analysisRun/);
});

test("moves files and review into a Codex-style launcher and tool-tab workspace", () => {
  assert.match(rightPanel, /role="tablist"/);
  assert.match(rightPanel, /role="tab"/);
  assert.match(rightPanel, /role="tabpanel"/);
  assert.match(rightPanel, /className=\{styles\.toolLauncher\}/);
  assert.match(rightPanel, /className=\{styles\.toolMenu\} role="menu"/);
  assert.match(rightPanel, /const \{ openTools, onOpenToolsChange: setOpenTools \} = props/);
  assert.match(panelLayout, /!current\.openTools\.includes\(tab\) \? \[\.\.\.current\.openTools, tab\]/);
  assert.match(rightPanel, /shownTools\.map/);
  assert.match(rightPanel, /draggable/);
  assert.match(rightPanel, /text\/piora-tool-tab/);
  assert.match(rightPanel, /moveTool\(source, toolId\)/);
  assert.match(rightPanel, /createPortal/);
  assert.match(rightPanel, /window\.innerWidth - width - inset/);
  assert.match(rightPanel, /closeTool\(tool\.id\)/);
  assert.match(rightPanel, /event\.key === "ArrowRight"/);
  assert.match(rightPanel, /onMaximizedChange/);
  assert.match(rightPanel, /<FileExplorer/);
  assert.match(rightPanel, /<FileViewer/);
  assert.match(rightPanel, /<CommandPanel/);
  assert.match(rightPanel, /<BrowserPanel/);
  assert.match(rightPanel, /<SafeHarmonyPanel/);
  assert.match(rightPanel, /<DesignToHarmonyPanel/);
  assert.match(rightPanel, /sessionRunning=\{props\.sessionRunning\}/);
  assert.match(rightPanel, /onGuideAgent=\{props\.onGuideAgent\}/);
  assert.match(rightPanel, /sessionTools\.panelDeviceUnavailable/);
  assert.doesNotMatch(rightPanel, /<SearchPanel/);
  assert.deepEqual(visiblePanelTools([], false).map(tool => tool.id), ["automation", "review", "commands", "ssh", "browser", "harmony", "files"]);
  assert.deepEqual(visiblePanelTools([], true), PANEL_TOOLS);
  assert.equal(rightPanel.match(/tools\.visible\.map\(/g)?.length, 2, "launcher and menu both honor visibility");
  assert.match(shell, /shortcutLabels=\{shortcutLabels\}/);
  assert.doesNotMatch(shell, /stored === "design"/);
  assert.doesNotMatch(rightPanel, /workspace-search/);
  assert.match(shell, /rightPanelMaximized/);
  assert.match(shell, /rightPanelLayoutScope\(selectedSession\?\.id, selectedRoom\?\.id\)/);
  assert.match(shell, /openTools=\{openRightPanelTools\}/);
  assert.match(panelLayout, /open: false, maximized: false, activeTab: "home", openTools: \[\]/);
  assert.match(panelLayout, /window\.localStorage\.getItem\("piora-right-panel-tab"\)/);
  assert.match(panelLayout, /layouts\?\.\[scope\] \?\? emptyLayout/);
  assert.match(panelLayout, /function withoutDraft/);
  assert.match(panelLayout, /conversationScope\?: string/);
  assert.match(shell, /rightPanelScope,/);
  assert.doesNotMatch(sidebar, /<FileExplorer|<SidebarFileArea/);
});

test("opening Harmony preserves the workspace size while manual expansion stays available", () => {
  const action = shell.match(/case "harmony-workbench":([\s\S]*?)break;/)?.[1];
  assert.ok(action);
  assert.match(action, /setRightPanelTab\("harmony"\)/);
  assert.match(action, /setRightPanelOpen\(true\)/);
  assert.doesNotMatch(action, /setRightPanelMaximized/);
  assert.match(shell, /onActiveTabChange=\{setRightPanelTab\}/);
  assert.match(rightPanel, /onMaximizedChange\(!props\.maximized\)/);
});

test("the command panel owns a persistent workspace shell while file lookup stays in Files", () => {
  const commandPanel = fs.readFileSync(new URL("./CommandPanel.tsx", import.meta.url), "utf8");
  const smartShell = fs.readFileSync(new URL("./SmartShellPanel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(commandPanel, /controls\.runCommand|excludeFromContext/);
  assert.match(commandPanel, /SmartShellPanel/);
  assert.match(smartShell, /role="tablist"/);
  assert.match(smartShell, /useSmartShell/);
  assert.match(smartShell, /shell\.action/);
  assert.match(shell, /searchFiles/);
  assert.match(shell, /focusFileSearch/);
});

test("the browser panel matches its Chromium viewport and forwards native pointer phases", () => {
  const browser = fs.readFileSync(new URL("./BrowserPanel.tsx", import.meta.url), "utf8");
  assert.match(browser, /new ResizeObserver/);
  assert.match(browser, /createBrowserViewportSync/);
  assert.match(browser, /bridge\.setViewport/);
  assert.match(browser, /transitionend/);
  assert.match(browser, /\[[^\]]*maximized[^\]]*syncViewport[^\]]*\]/);
  assert.match(browser, /action: "resize"/);
  assert.match(browser, /onPointerMove/);
  assert.match(browser, /action: "mouse_down"/);
  assert.match(browser, /action: "mouse_up"/);
  assert.match(browser, /setPointerCapture/);
  assert.match(browser, /state\?\.cursor/);
});

test("review groups changes, supports keyboard navigation, diff rendering, and safe mutations", () => {
  assert.match(review, /createItems/);
  assert.match(review, /group: "staged"/);
  assert.match(review, /group: "unstaged"/);
  assert.match(review, /group: "untracked"/);
  assert.match(changeList, /event\.altKey/);
  assert.match(review, /<DiffView/);
  assert.doesNotMatch(review, /reviewOverview|FileIndexRow|loadMoreFiles/);
  assert.match(review, /`\/api\/git\/\$\{action\}`/);
  assert.match(review, /"\/api\/git\/commit"/);
  assert.match(pushDialog, /"\/api\/git\/push"/);
  assert.match(pushDialog, /"\/api\/git\/push\/preview"/);
  assert.match(changeList, /onToggleStage/);
  assert.match(changeList, /item\.group === "staged"/);
  assert.doesNotMatch(review, /includeUnstaged/);
  assert.match(review, /review\.commitAndPush/);
  assert.match(review, /context=all/);
  assert.doesNotMatch(review, /className=\{styles\.fileCollapse\}/);
  assert.match(review, /className=\{styles\.fileGroupBadge\}/);
  assert.match(review, /name="external-link"/);
  assert.match(review, /requestConfirmation/);
  assert.doesNotMatch(review, /window\.confirm/);
  assert.match(review, /"\/api\/git\/branches"/);
  assert.match(review, /className=\{styles\.branchMenu\}/);
  assert.match(review, /className=\{styles\.reviewLoading\}/);
  assert.match(review, /piora:git-status-changed/);
});
