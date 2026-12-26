import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { flattenTaskWindow, indexTaskTree } from "../../lib/sidebar-tree-window.ts";

const listSource = await readFile(new URL("./TaskList.tsx", import.meta.url), "utf8");
const rowSource = await readFile(new URL("./TaskRow.tsx", import.meta.url), "utf8");
const menuSource = await readFile(new URL("./TaskContextMenu.tsx", import.meta.url), "utf8");
const renameDialog = await readFile(new URL("./TaskRenameDialog.tsx", import.meta.url), "utf8");
const sidebarSource = [
  await readFile(new URL("../SessionSidebar.tsx", import.meta.url), "utf8"),
  await readFile(new URL("./SidebarFooter.tsx", import.meta.url), "utf8"),
].join("\n");
const promptsSettingsSource = await readFile(new URL("../settings/PromptsSettingsPage.tsx", import.meta.url), "utf8");
const sessionPrefetchSource = await readFile(new URL("../../lib/session-prefetch.ts", import.meta.url), "utf8");
const appShellSource = await readFile(new URL("../AppShell.tsx", import.meta.url), "utf8");

test("pins active tasks and removes archived tasks from the project sidebar", () => {
  const node = (id, children = []) => ({ session: { id }, children });
  const index = indexTaskTree([node("regular"), node("archived", [node("child")]), node("pinned")], { archived: { archived: true }, pinned: { pinned: true } }, []);
  assert.deepEqual(flattenTaskWindow(index, new Set()).map(row => row.session.id), ["pinned", "regular", "child"]);
  assert.equal(index.parents.get("child"), null);
  assert.match(listSource, /indexTaskTree\(nodes, props\.flags, props\.sessionOrder\)/);
  assert.doesNotMatch(listSource, /sidebar\.archivedTasks|archivedOpen/);
});

test("provides the complete task context menu", () => {
  for (const key of ["pinTask", "markUnread", "moveTask", "moveTaskTo", "rename", "archiveTask", "duplicateTask", "copySessionPath", "revealSession", "delete"]) {
    assert.match(menuSource, new RegExp(`sidebar\\.${key}`));
  }
  assert.match(listSource, /onContextMenu=/);
  assert.match(menuSource, /props\.moveTargets\.map/);
  assert.match(menuSource, /!props\.running && props\.moveTargets\.length > 0/);
  assert.match(menuSource, /icon="folder-output"\s+label=\{t\("sidebar\.moveTask"\)\}[\s\S]*?aria-haspopup="menu"/);
  assert.match(menuSource, /icon="folder-open"\s+label=\{t\("sidebar\.revealSession"\)\}/);
});

test("shows a passive pinned badge while keeping row actions hover-only", () => {
  assert.match(rowSource, /title=\{t\("sidebar\.pinned"\)\}/);
  assert.match(rowSource, /opacity: actionsVisible \? 1 : 0/);
  assert.doesNotMatch(rowSource, /data-pinned-actions/);
  assert.match(rowSource, /<RowActionButton\s+label=\{t\(pinned \? "sidebar\.unpinTask" : "sidebar\.pinTask"\)\}\s+icon="pushpin"\s+active=\{pinned\}/);
  assert.doesNotMatch(rowSource, /<RowActionButton[^>]+sidebar\.rename/);
});

test("memoizes task rows with stable tree-item callbacks", () => {
  assert.match(rowSource, /export const TaskRow = memo\(function TaskRow/);
  assert.match(listSource, /const handleSelectSession = useCallback/);
  assert.match(listSource, /onClick=\{handleSelectSession\}/);
  assert.match(listSource, /onTogglePinned=\{handleTogglePinned\}/);
});

test("opens a modal rename dialog with explicit save and AI title suggestions", () => {
  assert.match(rowSource, /const displayTitle = session\.name \|\| session\.identity\?\.name \|\| session\.firstMessage \|\| t\("sidebar\.newConversation"\);/);
  assert.doesNotMatch(rowSource, /session\.name === session\.identity\.name|session\.firstMessage\.trim\(\)\.split/);
  assert.match(rowSource, /title=\{displayTitle\}/);
  assert.match(rowSource, /className=\{styles\.titleText\}>\{displayTitle\}<\/span>/);
  assert.match(rowSource, /<TaskRenameDialog sessionId=\{session\.id\} title=\{displayTitle\}/);
  assert.match(renameDialog, /dialog\.showModal\(\)/);
  assert.match(renameDialog, /const \[name, setName\] = useState\(title\)/);
  assert.match(renameDialog, /readSessionTitlePrompt/);
  assert.match(renameDialog, /apply: false/);
  assert.match(renameDialog, /currentTitle: name\.trim\(\) \|\| title/);
  assert.match(renameDialog, /if \(next === title\) \{ onClose\(\); return; \}/);
  assert.match(renameDialog, /method: "PATCH"/);
  assert.doesNotMatch(renameDialog, /onBlur=/);
});

test("allows title generation to be cancelled and chooses its model in settings", () => {
  assert.match(renameDialog, /optimization\.current\?\.abort\(\)/);
  assert.match(renameDialog, /signal: controller\.signal/);
  assert.match(renameDialog, /optimizing \? "close" : "sparkles"/);
  assert.match(promptsSettingsSource, /settings\.sessionTitleModelTitle/);
  assert.match(promptsSettingsSource, /writeSessionTitleModel/);
  assert.match(appShellSource, /readSessionTitleModel\(window\.localStorage\)/);
});

test("removes the low-value task search field and its filtering path", () => {
  assert.doesNotMatch(sidebarSource, /taskSearch|Ctrl\+Shift\+F/);
  assert.doesNotMatch(listSource, /searchQuery|sessionMatchesSearch/);
  assert.doesNotMatch(rowSource, /searchQuery|<mark/);
});

test("delays hover prefetch, cancels it on leave, and retains a byte-bounded versioned switch cache", () => {
  assert.match(rowSource, /onMouseEnter=\{\(\) => \{[\s\S]*prefetchSession\(session\)/);
  assert.match(rowSource, /prefetchTimerRef/);
  assert.match(rowSource, /setTimeout\(\(\) => \{[\s\S]*prefetchSession\(session\)[\s\S]*\}, 200\)/);
  assert.match(rowSource, /onPointerDown=\{\(\) => \{[\s\S]*keepOnMouseLeave: true/);
  assert.match(rowSource, /onMouseLeave=\{\(\) => \{[\s\S]*cancelSessionPrefetch\(session\.id\)/);
  assert.match(sessionPrefetchSource, /PREFETCH_TTL_MS = 30_000/);
  assert.match(sessionPrefetchSource, /MAX_PREFETCH_CACHE_BYTES = 16 \* 1024 \* 1024/);
  assert.match(sessionPrefetchSource, /activePrefetch/);
  assert.match(sessionPrefetchSource, /!activePrefetch\.cancelOnLeave/);
  assert.match(sessionPrefetchSource, /controller\.abort\(\)/);
  assert.match(sessionPrefetchSource, /matchesVersion\(existing, session\.modified\)/);
  assert.match(sessionPrefetchSource, /entry\.modified = snapshot\.data\.info\.modified/);
  const takeFunction = sessionPrefetchSource.slice(sessionPrefetchSource.indexOf("export function takePrefetchedSession"));
  assert.match(takeFunction, /return entry\.promise/);
  assert.doesNotMatch(takeFunction.split("export function invalidatePrefetchedSession")[0], /prefetchedSessions\.delete\(session\.id\)/);
});

test("persists flags through the flags API and offers archive undo", () => {
  assert.match(sidebarSource, /fetch\("\/api\/sessions\/flags"/);
  assert.match(sidebarSource, /const undoArchive/);
  assert.match(sidebarSource, /sidebar\.taskArchived/);
});

test("automatically dismisses the archive success notice", () => {
  assert.match(sidebarSource, /ARCHIVED_SESSION_TOAST_DURATION_MS = 5_000/);
  assert.match(sidebarSource, /window\.setTimeout\(\(\) => \{/);
  assert.match(sidebarSource, /setArchivedSessionToast\(\(current\) => current\?\.id === archivedSessionId \? null : current\)/);
  assert.match(sidebarSource, /return \(\) => window\.clearTimeout\(timer\)/);
});
