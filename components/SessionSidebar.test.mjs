import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const mainSource = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const taskRowSource = await readFile(new URL("./sidebar/TaskRow.tsx", import.meta.url), "utf8");
const taskStatusSource = await readFile(new URL("../hooks/useTaskStatus.ts", import.meta.url), "utf8");
const globalStyles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const sidebarStyles = await readFile(new URL("./SessionSidebar.module.css", import.meta.url), "utf8");
const menuStyles = await readFile(new URL("./sidebar/SidebarMenu.module.css", import.meta.url), "utf8");
const splitSources = await Promise.all([
  "ProjectList.tsx", "SidebarNavigation.tsx", "SidebarProjectArea.tsx",
  "SidebarChatArea.tsx",
  "useSessionCatalog.ts", "sidebar-utils.ts", "sidebar-types.ts", "useProjectPicker.ts",
].map((file) => readFile(new URL(`./sidebar/${file}`, import.meta.url), "utf8")));
const source = [mainSource, taskRowSource, ...splitSources].join("\n");
const sessionItemSource = taskRowSource.slice(taskRowSource.indexOf("export const TaskRow = memo(function TaskRow("));
const sidebarSource = source;

test("custom brand sidebar keeps the name and settings without a duplicate logo", () => {
  const navigation = splitSources[1];
  assert.match(navigation, /APP_BRAND\.id === "piora" && <span className=\{styles\.brandMark\}/);
  assert.doesNotMatch(navigation, /next\/image|<Image\b|<img\b/);
  assert.match(navigation, /<span>\{APP_DISPLAY_NAME\}<\/span>/);
  assert.match(navigation, /onClick=\{\(\) => onOpenSettings\?\.\(\)\}/);
});

test("empty sessions use a friendly localized title instead of an internal placeholder", () => {
  assert.match(taskRowSource, /t\("sidebar\.newConversation"\)/);
  assert.doesNotMatch(taskRowSource, /\(no messages\)/);
});

test("always confirms session deletion and offers undo (no Shift+click bypass)", () => {
  // Task T-01: Shift+click no longer skips the confirmation — every delete
  // goes through the confirm state first, and deletion stays reversible.
  assert.doesNotMatch(sidebarSource, /e\.shiftKey/);
  assert.match(taskRowSource, /className=\{styles\.titleText\}>\{displayTitle\}<\/span>/);
  assert.match(taskRowSource, /const expectedIds = await confirmSessionDeletion\(session\.id, displayTitle, t\)/);
  assert.match(taskRowSource, /if \(!expectedIds\) return/);
  assert.match(taskRowSource, /await requestSessionDeletion\(session\.id, expectedIds\)/);
  assert.match(source, /const handleUndoDelete[\s\S]*?\/restore/);
});

test("does not register row-level session deletion shortcuts", () => {
  assert.doesNotMatch(sessionItemSource, /const handleKeyDown/);
  assert.doesNotMatch(sessionItemSource, /onKeyDown=\{handleKeyDown\}/);
  assert.doesNotMatch(sessionItemSource, /tabIndex=\{0\}/);
});

test("shares bounded visible status polling without reserving an idle SSE connection", () => {
  assert.doesNotMatch(source, /fetch\("\/api\/agent\/running"/);
  assert.doesNotMatch(taskStatusSource, /new EventSource/);
  assert.match(taskStatusSource, /fetch\("\/api\/agent\/running" \+ query, \{ cache: "no-store", signal: controller.signal \}\)/);
  assert.match(taskStatusSource, /pollController \|\| listenerCount\(\) === 0/);
  assert.match(taskStatusSource, /controller\.abort\(\), 10_000/);
  assert.match(taskStatusSource, /document\.visibilityState !== "visible"/);
  assert.match(taskStatusSource, /document\.addEventListener\("visibilitychange", handleVisibilityChange\)/);
});

test("settles the project loading state when a background refresh supersedes the initial request", () => {
  const catalog = splitSources[4];
  assert.match(catalog, /loadSessionsRequest\.current\?\.abort\(\);\s*const request = new AbortController\(\);\s*loadSessionsRequest\.current = request/);
  assert.match(catalog, /setError\(null\);\s*setCatalogComplete\(true\)/);
  assert.match(catalog, /catch \(caught\) \{\s*if \(!request\.signal\.aborted\) \{\s*setCatalogComplete\(false\);\s*setError\(String\(caught\)\);\s*\}\s*\}/);
  assert.match(catalog, /finally \{\s*if \(loadSessionsRequest\.current === request\) \{\s*loadSessionsRequest\.current = null;\s*setLoading\(false\)/);
  assert.match(globalStyles, /\.sidebar-project-scroll\s*\{[^}]*background:\s*inherit/s);
});

test("delegates session selection while running and waits for the prepared selection before synchronizing cwd", () => {
  const switchSource = source.slice(
    source.indexOf("const handleSelectSessionFromList"),
    source.indexOf("const handleNewSessionInProject"),
  );
  assert.doesNotMatch(switchSource, /window\.confirm/);
  assert.doesNotMatch(switchSource, /setSelectedCwd/);
  assert.match(switchSource, /onSelectSession\(s\)/);
  assert.match(source, /selectedCwdProp !== undefined && selectedCwdProp !== lastSyncedCwdPropRef\.current/);
  assert.match(source, /lastSyncedCwdPropRef\.current = selectedCwdProp;\s*setSelectedCwd\(selectedCwdProp\)/);
  const restoreSource = source.slice(source.indexOf("const target = allSessions.find"), source.indexOf("// Session not found"));
  assert.match(restoreSource, /onSelectSession\(target, true\)/);
  assert.doesNotMatch(restoreSource, /setSelectedCwd/);
});

test("hover actions overlay a fixed-height session row without reflow", () => {
  assert.match(sessionItemSource, /position:\s*"relative"/);
  assert.match(sessionItemSource, /position:\s*"absolute"/);
  assert.match(sessionItemSource, /const actionsVisible = hovered && !menuAnchor && !renaming/);
  assert.match(sessionItemSource, /opacity:\s*actionsVisible \? 1 : 0/);
  assert.doesNotMatch(sessionItemSource, /data-pinned-actions/);
  assert.match(source, /className=\{`sidebar-project-scroll \$\{styles\.projectScroll\}`\}/);
});

test("selected sessions use a neutral Codex-style background without an accent rail", () => {
  const selectedStyles = globalStyles.slice(
    globalStyles.indexOf(".sidebar-session-row.is-selected"),
    globalStyles.indexOf("/* No press-down translate", globalStyles.indexOf(".sidebar-session-row.is-selected")),
  );
  assert.match(selectedStyles, /background:\s*var\(--bg-selected\)/);
  assert.match(selectedStyles, /box-shadow:\s*none/);
  assert.doesNotMatch(selectedStyles, /inset|var\(--accent\)/);
});

test("project headings share a rounded row hover while selection stays subtle", () => {
  const projectStyles = sidebarStyles.slice(
    sidebarStyles.indexOf(".projectRow"),
    sidebarStyles.indexOf(".projectMain"),
  );
  assert.match(projectStyles, /\.projectRowSelected\s*\{\s*background:\s*transparent/);
  assert.match(projectStyles, /\.projectRow:hover,\s*\.projectRow:has\(:focus-visible\)\s*\{\s*background:\s*var\(--bg-hover\)/);
  assert.match(projectStyles, /border-radius:\s*var\(--radius-control\)/);
  assert.match(sidebarStyles, /\.projectRow \.projectMain:hover,\s*\.projectRow \.projectMain:active\s*\{\s*background:\s*transparent/);
  assert.match(globalStyles, /\.sidebar-project-row\.is-selected\s*\{[^}]*background:\s*transparent/s);
  assert.match(globalStyles, /\.sidebar-project-row:hover\s*\{[^}]*background:\s*transparent/s);
});

test("renders sessions inside persisted project folders", () => {
  assert.match(source, /buildSessionProjectGroups\(/);
  assert.match(source, /<ProjectSessionGroup/);
  assert.match(source, /piora:sidebar-collapsed-projects:v1/);
  assert.match(source, /piora:sidebar-expanded-project-sessions:v1/);
  assert.match(source, /piora:sidebar-pinned-projects:v1/);
  assert.match(source, /piora:sidebar-project-aliases:v1/);
  assert.match(source, /piora:sidebar-remembered-projects:v1/);
  assert.match(source, /piora:sidebar-hidden-projects:v1/);
  assert.match(source, /piora:sidebar-project-order:v1/);
});

test("keeps empty projects and lets stale renamed paths be removed from the list", () => {
  assert.match(source, /rememberProject\(cwd\)/);
  assert.match(source, /visibleRememberedProjects/);
  assert.match(source, /hiddenProjectRoots\.has\(session\.projectRoot \?\? session\.cwd\)/);
  assert.match(source, /const removeProject = useCallback/);
  assert.match(source, /onRemoveProject=\{\(\) => removeProject\(group\.projectRoot\)\}/);
  assert.match(source, /sidebar\.removeProjectDescription/);
});

test("keeps actionable project controls in a compact menu", () => {
  assert.match(source, /styles\.brandRow/);
  assert.match(source, /styles\.primaryNav/);
  assert.doesNotMatch(splitSources[1], /pinnedProjectGroups|pinnedRow/);
  assert.match(splitSources[2], /return \[\.\.\.pinned, \.\.\.regular\]/);
  assert.match(splitSources[2], /orderedProjects\.map\(\(group\) => \(\s*<ProjectSessionGroup/);
  assert.match(splitSources[0], /isPinned && \([\s\S]*?styles\.pinnedUnpin[\s\S]*?onClick=\{onTogglePinned\}/);
  assert.match(source, /function ProjectContextMenu/);
  const menu = splitSources[0].slice(splitSources[0].indexOf("function ProjectContextMenu"));
  assert.doesNotMatch(menu, /\/api\/project-info|sidebar\.projectTaskSummary|metadata\?\./);
  assert.match(menu, /onClick=\{\(\) => run\(onTogglePinned\)\}/);
  assert.match(menu, /onRenameProject\(alias\)/);
  assert.match(menu, /onClick=\{\(\) => run\(onNewSession\)\}/);
  assert.match(menu, /sidebar\.openProjectInExplorer/);
  assert.match(menu, /disabled=\{!window\.piDesktop\?\.openPath\}/);
  assert.match(menu, /void window\.piDesktop\?\.openPath\?\.\(projectRoot\)/);
  assert.match(source, /sidebar\.newSessionTitle[\s\S]{0,180}<AliIcon name="square-pen" size=\{16\} strokeWidth=\{1\.5\}/);
  assert.match(menuStyles, /\.item:disabled\s*\{[^}]*opacity:\s*\.5;[^}]*cursor:\s*default/s);
  assert.match(source, /styles\.pinnedUnpin/);
  assert.match(source, /togglePinnedProject\(group\.projectRoot\)/);
});

test("keeps projectless conversations in a project-aligned chat section", () => {
  assert.match(source, /activeSessions\.filter\(\(session\) => session\.projectless\)/);
  assert.match(source, /activeSessions\.filter\(\(session\) => !session\.projectless\)/);
  assert.match(source, /<SidebarChatArea/);
  assert.match(source, /sidebar\.chats/);
  assert.match(source, /styles\.sectionLabelActions/);
  assert.match(source, /name="plus"/);
  assert.match(sidebarStyles, /\.chatSection\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.match(sidebarStyles, /\.chatSectionExpanded\s*\{[^}]*flex:\s*1 1 auto/s);
  assert.match(sidebarStyles, /\.chatSectionExpanded:has\(\.sessionShowMore\)\s*\{[^}]*flex:\s*1 1 min\(220px, 30vh\)/s);
  assert.match(source, /scope="projectless"\s+pageSize=\{5\}/);
  assert.doesNotMatch(sidebarStyles, /\.chatSection\s*\{[^}]*border-top:/s);
  assert.match(sidebarStyles, /\.chatSessionList\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto[^}]*padding:\s*4px 1px 8px/s);
  assert.doesNotMatch(sidebarStyles, /\.chatSessionList\s*\{[^}]*max-height:/s);
});

test("collapsed projects hide sessions while expanded trees and status remain accessible", () => {
  assert.match(source, /projectOpen \? <div className=\{styles\.sessionList\}>/);
  assert.match(source, /projectCheckouts\(group\)/);
  assert.match(source, /applySessionOrder\(\s*checkout\.tree/);
  assert.match(source, /group\.sessions\.filter\(\(session\) => runningSessionIds\.has\(session\.id\)\)/);
  assert.match(source, /group\.sessions\.filter\(\(session\) => unreadSessionIds\.has\(session\.id\)\)/);
  assert.match(source, /const projectOpen = !isCollapsed/);
  assert.match(source, /name=\{projectOpen \? "folder-open" : "folder"\}/);
  assert.match(sidebarSource, /sidebar-running-spinner/);
  assert.match(source, /aria-expanded=\{projectOpen\}/);
  assert.doesNotMatch(source, /getProjectSessionPreview/);
  assert.match(source, /onSelectProject\(\); onToggleProject\(\);/);
});

test("project creation lives in the projects header without a duplicate list", () => {
  assert.match(source, /sidebar\.newProject/);
  assert.match(source, /sidebar\.useDefaultDirectory/);
  assert.doesNotMatch(source, /t\("sidebar\.openProject"\)/);
  assert.doesNotMatch(source, /visibleProjects\.map/);
  assert.doesNotMatch(source, /filteredSessions/);
  assert.match(source, /className=\{styles\.sectionLabelActions\}/);
  assert.match(sidebarStyles, /\.projectsHeaderToggle svg\s*\{[^}]*opacity:\s*0/s);
  assert.match(sidebarStyles, /\.projectsHeader:hover \.projectsHeaderToggle svg,[\s\S]*?\.projectsHeader:hover \.sectionLabelActions/);
});

test("projects header collapses the list independently of each project folder", () => {
  assert.match(source, /useSectionDisclosure\("projects"\)/);
  assert.match(source, /sidebar\.expandProjects/);
  assert.match(source, /sidebar\.collapseProjects/);
  assert.doesNotMatch(source, /allProjectsCollapsed|shouldExpandAll/);
  assert.match(source, /name="chevron-right"/);
  assert.match(source, /className=\{collapsed \? undefined : styles\.projectsHeaderChevronOpen\}/);
  assert.match(source, /hidden=\{collapsed\}/);
  assert.match(source, /aria-expanded=\{!collapsed\}/);
});

test("exposes the existing validated project picker to shell-level project actions", () => {
  assert.match(source, /export interface SessionSidebarHandle\s*\{\s*openProjectPicker:\s*\(\) => void;/);
  assert.match(source, /forwardRef<SessionSidebarHandle, Props>/);
  assert.match(source, /useImperativeHandle\(ref,[\s\S]*?openProjectPicker:\s*handleCustomPathClick/);
  assert.match(source, /handleCustomPathClick[\s\S]*?setCustomPathOpen\(true\)/);
  assert.match(source, /commitCustomPath[\s\S]*?fetch\("\/api\/cwd\/validate"/);
});

test("worktree management lives in the conversation Git tools, not the project list", async () => {
  const shell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
  const tools = await readFile(new URL("./workspace/GitToolsPopover.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /WorktreeSection|worktreeSection|onOpenWorktrees|project-worktree-section/);
  assert.match(shell, /<GitToolsPopover/);
  assert.match(tools, /onSelectWorktree/);
  assert.match(tools, /method: "POST" \| "DELETE"/);
});

test("uses a compact Codex-style Piora brand row without the old animated title", () => {
  assert.doesNotMatch(source, /PiWebTitle|useScramble|sidebar-title-row/);
  assert.match(source, /sidebar\.appMenu/);
  assert.doesNotMatch(source, /className="sidebar-header"/);
  assert.match(source, /<div className=\{styles\.sessionList\}>/);
  assert.doesNotMatch(source, /<span>Piora<\/span>[\s\S]{0,120}rotate\(90deg\)/);
});

test("keeps project navigation visible with one settings entry and no duplicate extension shortcuts", () => {
  assert.match(source, /styles\.projectsHeader/);
  assert.match(source, /onOpenSettings/);
  assert.doesNotMatch(source, /onOpenSkills|onOpenPlugins/);
  assert.doesNotMatch(source, /styles\.accountButton|styles\.footer|accountLabel/);
});

test("keeps the projects bar outside the clipped session scroller", () => {
  const headerIndex = source.indexOf("styles.projectsHeader");
  const scrollerIndex = source.indexOf("styles.projectScroll");
  assert.ok(headerIndex >= 0 && scrollerIndex > headerIndex);
  assert.match(sidebarStyles, /\.projectArea\s*\{[^}]*display:\s*flex[^}]*overflow:\s*hidden/s);
  assert.match(sidebarStyles, /\.projectScroll\s*\{[^}]*min-height:\s*0[^}]*overflow-y:\s*auto[^}]*overscroll-behavior:\s*contain/s);
  const headerStyles = sidebarStyles.slice(
    sidebarStyles.indexOf(".projectsHeader"),
    sidebarStyles.indexOf(".projectScroll"),
  );
  assert.doesNotMatch(headerStyles, /position:\s*sticky|backdrop-filter/);
});

test("lets the chat section follow project content instead of pinning it to the bottom", () => {
  assert.match(sidebarStyles, /\.projectArea\s*\{[^}]*flex:\s*0 1 auto/s);
  assert.match(sidebarStyles, /\.projectScroll\s*\{[^}]*flex:\s*0 1 auto/s);
});

test("uses a settings gear instead of the notification bell", () => {
  const settingsButton = source.slice(
    source.indexOf("onClick={() => onOpenSettings?.()}"),
    source.indexOf("</button>", source.indexOf("onClick={() => onOpenSettings?.()}")),
  );
  assert.match(settingsButton, /AliIcon name="setting"/);
  assert.doesNotMatch(settingsButton, /AliIcon name="notification"/);
});
