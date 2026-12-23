import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { applySessionOrder, mergeOptimisticSessionActivity, moveSessionId } = await jiti.import("./sidebar/sidebar-utils.ts");
const [sidebar, list, projectArea, projectList, chatArea, styles, catalog] = await Promise.all([
  readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/TaskList.tsx", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/SidebarProjectArea.tsx", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/ProjectList.tsx", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/SidebarChatArea.tsx", import.meta.url), "utf8"),
  readFile(new URL("./SessionSidebar.module.css", import.meta.url), "utf8"),
  readFile(new URL("./sidebar/useSessionCatalog.ts", import.meta.url), "utf8"),
]);

test("prepends new sessions while retaining the persisted relative order", () => {
  const sessions = [{ id: "new" }, { id: "b" }, { id: "a" }];
  assert.deepEqual(
    applySessionOrder(sessions, ["a", "b"], (session) => session.id).map((session) => session.id),
    ["new", "a", "b"],
  );
});

test("new regular sessions start below pins and can subsequently be manually reordered", () => {
  const sessions = [{ id: "newest" }, { id: "new" }, { id: "b" }, { id: "pin", pinned: true }, { id: "a" }];
  const ids = order => applySessionOrder(sessions, order, session => session.id, session => Boolean(session.pinned)).map(session => session.id);
  assert.deepEqual(ids(["a", "pin", "b"]), ["pin", "newest", "new", "a", "b"]);
  const moved = moveSessionId(ids(["a", "pin", "b"]), "b", "newest", "before");
  assert.deepEqual(ids(moved), ["pin", "b", "newest", "new", "a"]);
  assert.deepEqual(ids(JSON.parse(JSON.stringify(moved))), ["pin", "b", "newest", "new", "a"]);
});

test("moves a session before or after another session", () => {
  assert.deepEqual(moveSessionId(["a", "b", "c"], "a", "c", "before"), ["b", "a", "c"]);
  assert.deepEqual(moveSessionId(["a", "b", "c"], "a", "c", "after"), ["b", "c", "a"]);
  assert.deepEqual(moveSessionId(["a", "b"], "missing", "b", "after"), ["a", "b"]);
});

test("keeps pinned sessions ahead while applying manual order within each section", () => {
  const sessions = [{ id: "regular" }, { id: "pinned-b", pinned: true }, { id: "pinned-a", pinned: true }];
  assert.deepEqual(
    applySessionOrder(sessions, ["pinned-a", "regular", "pinned-b"], (session) => session.id, (session) => session.pinned === true)
      .map((session) => session.id),
    ["pinned-a", "pinned-b", "regular"],
  );
});

test("starts session dragging on left pointer down and persists moved pointer releases", () => {
  const beginDrag = list.slice(list.indexOf("const beginSessionDrag"), list.indexOf("const suppressSessionClick"));
  assert.match(beginDrag, /moved: false/);
  assert.match(beginDrag, /dragRef\.current = next;\s*setDragState\(next\)/);
  assert.match(beginDrag, /document\.body\.style\.cursor = "grabbing"/);
  assert.doesNotMatch(beginDrag, /setTimeout|HOLD_MS/);
  assert.match(list, /if \(activeDrag && candidate\.moved\)/);
  assert.match(list, /if \(event\.type === "pointerup" && activeDrag\.targetId\)/);
  assert.match(list, /event\.button !== 0/);
  assert.match(list, /setPointerCapture\(event\.pointerId\)/);
  assert.doesNotMatch(list, /window\.addEventListener\("pointermove"/);
  assert.match(list, /data-session-drag-id/);
  assert.match(list, /targetScope !== activeDrag\.sourceScope/);
  assert.match(list, /onReorderSessions\(activeDrag\.sourceId, activeDrag\.targetId, activeDrag\.position\)/);
  assert.match(sidebar, /sessionOrder, setSessionOrder/);
  assert.match(projectArea, /data-session-drag-scroll/);
  assert.match(projectList, /nodes=\{applySessionOrder\(\s*checkout\.tree, sessionOrder,/);
  assert.match(projectList, /scope=\{grouped \? `worktree:\$\{checkout\.key\}` : `project:\$\{group\.projectRoot\}`\}/);
  assert.match(projectList, /projectOpen \? <div className=\{styles\.sessionList\}>/);
  assert.match(projectList, /reorderable=\{projectOpen\}/);
  assert.match(list, /if \(!reorderable\) return/);
  assert.match(chatArea, /data-session-drag-scroll/);
  assert.match(styles, /\.sessionDropBefore::before/);
  assert.match(styles, /\.sessionDropAfter::after/);
});

test("keeps a short left press as ordinary session selection", () => {
  assert.match(list, /else if \(event\.type === "pointerup"\)/);
  assert.match(list, /onSelectSession\(candidate\.session\)/);
  assert.match(list, /suppressClickRef\.current = \{ sessionId: candidate\.session\.id/);
  assert.match(list, /event\.type === "pointerup"[\s\S]*?onSelectSession[\s\S]*?stopDragging\(\)/);
  assert.doesNotMatch(list, /event\.type === "pointercancel"[\s\S]*?onSelectSession/);
});

test("keeps branch and project ownership intact by accepting drops only among siblings in the same group", () => {
  assert.match(list, /const dragScope = item\.day \? scope \+ ":" \+ item\.day : scope/);
  assert.match(list, /data-session-day=\{item\.day\}/);
  assert.match(list, /scope=\{dragScope \+ ":" \+ \(row\.parentId \?\? "root"\)/);
  assert.match(list, /pinned \? "pinned" : "regular"/);
  assert.match(list, /targetScope !== activeDrag\.sourceScope/);
  assert.doesNotMatch(list, /parentSessionId\s*=/);
});

test("preserves optimistic session activity timestamps until server catalog catches up", () => {
  const now = Date.parse("2026-12-04T08:00:10.000Z");
  const optimistic = new Map([["s-old", { modified: "2026-12-04T08:00:00.000Z", expiresAt: now + 1_000 }]]);
  const staleServer = [
    { id: "s-newer", modified: "2026-12-04T07:00:00.000Z" },
    { id: "s-old", modified: "2026-12-04T06:00:00.000Z" },
  ];
  const merged = mergeOptimisticSessionActivity(staleServer, optimistic, { now });
  assert.equal(merged.find((item) => item.id === "s-old").modified, "2026-12-04T08:00:00.000Z");
  assert.equal(optimistic.has("s-old"), true);

  const freshServer = [
    { id: "s-newer", modified: "2026-12-04T07:00:00.000Z" },
    { id: "s-old", modified: "2026-12-04T08:00:05.000Z" },
  ];
  mergeOptimisticSessionActivity(freshServer.slice(-1), optimistic, { now });
  assert.equal(optimistic.has("s-old"), true, "a provisional page does not settle an update");
  const settled = mergeOptimisticSessionActivity(freshServer, optimistic, { complete: true, now });
  assert.equal(settled.find((item) => item.id === "s-old").modified, "2026-12-04T08:00:05.000Z");
  assert.equal(optimistic.has("s-old"), false);

  assert.match(catalog, /SESSION_ACTIVITY_EVENT/);
  assert.match(catalog, /const started = \[\.\.\.runningSessionIds\]\.filter\(\(id\) => !previous\.has\(id\)\)/);
  assert.match(catalog, /startedAt\.get\(sessionId\)/);
  assert.doesNotMatch(catalog, /bumpSessionsModified\([^\n]*completed/);
});

test("an activity missing from a provisional page survives until deletion is confirmed or the overlay expires", () => {
  const now = Date.parse("2026-12-04T08:00:10.000Z");
  const pending = { modified: "2026-12-04T08:00:00.000Z", expiresAt: now + 1_000 };
  const optimistic = new Map([["deleted", pending], ["delayed", pending]]);
  const server = [{ id: "delayed", modified: "2026-12-04T07:59:59.000Z" }];
  mergeOptimisticSessionActivity(server, optimistic, { now });
  assert.equal(optimistic.has("deleted"), true);
  assert.equal(mergeOptimisticSessionActivity(server, optimistic, { complete: true, now })[0].modified, pending.modified);
  assert.equal(optimistic.has("deleted"), false);
  assert.equal(mergeOptimisticSessionActivity(server, optimistic, { now: pending.expiresAt })[0].modified, server[0].modified);
  assert.equal(optimistic.size, 0);
});
