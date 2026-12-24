import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../../", import.meta.url)) } });
const { buildActivityRows, activityDateLabel, activityDefaults } = await jiti.import("./activity-rows.ts");
const { groupProjectRows, projectTreeDays, taskWindowItems } = await jiti.import("../useProjectSessionDays.ts");
const { indexTaskTree, flattenTaskWindow } = await jiti.import("../../../lib/sidebar-tree-window.ts");
const session = (id, options) => ({ id, name: id, modified: "2026-12-03T12:00:00.000Z", ...options });
const runtime = (id, options) => ({ id, runtime: "idle", lastPromptFailed: false, pendingApproval: false, ...options });

test("priority rows combine waiting, side chats, running and unread exactly once", () => {
  const sessions = ["unread", "running", "approval", "side", "archive", "scheduled", "pinned"].map(id => session(id, { scheduledSession: id === "scheduled" }));
  const data = {
    sessions: [...sessions, sessions[0]], flags: { archive: { archived: true }, pinned: { pinned: true } },
    snapshots: [
      runtime("running", { runtime: "running", startedAt: 1_000 }),
      runtime("approval", { runtime: "running", activityWait: { kind: "approval", since: 51 } }),
      runtime("side", { sideChatActivity: [{ id: "child-1", runtime: "running", wait: { kind: "input", since: 50 } }] }),
      runtime("archive", { runtime: "running" }),
    ],
    running: new Set(), unread: new Set(["unread", "archive"]), options: activityDefaults,
  };
  const first = buildActivityRows(data);
  assert.deepEqual(first.rows.map(row => row.key), ["side", "approval", "running", "unread", "heading:pinned", "pinned"]);
  assert.equal(first.rows[0].status.sideId, "child-1");
  assert.equal(first.rows[1].status.state, "approval");
  assert.equal(first.eligible.has("archive"), false);
  assert.equal(first.eligible.has("scheduled"), true);
  const withOptions = buildActivityRows({ ...data, options: { priority: false, pinned: false, scheduled: true } });
  assert.equal(withOptions.hasPriority, false);
  assert.equal(withOptions.rows[0].label, "date");
  assert.ok(withOptions.rows.some(row => row.key === "scheduled"));
  assert.equal(withOptions.rows.find(row => row.key === "running").status.state, "running");
});

test("activity dates compare local calendar days across daylight saving and year changes", () => {
  const ref = new Date(2026, 10, 4, 23);
  assert.equal(activityDateLabel(+new Date(2026, 10, 4), ref, "en", "Today", "Yesterday"), "Today");
  assert.equal(activityDateLabel(+new Date(2026, 10, 3), ref, "en", "Today", "Yesterday"), "Yesterday");
  assert.equal(activityDateLabel(+new Date(2026, 10, 1), ref, "en", "Today", "Yesterday"), "Sunday");
  assert.match(activityDateLabel(+new Date(2025, 11, 31), ref, "en", "Today", "Yesterday"), /2025/);
});

test("project days keep pinned roots, local midnight, manual sibling order and entire forks stable", () => {
  const yesterday = new Date(2026, 11, 11, 23, 59).toISOString();
  const today = new Date(2026, 11, 12, 0, 1).toISOString();
  const node = (id, modified, children = []) => ({ session: session(id, { modified, created: yesterday }), children });
  const flags = { pin: { pinned: true }, child: { pinned: true }, archive: { archived: true } };
  const index = indexTaskTree([
    node("a", today), node("b", today), node("pin", yesterday),
    node("fallback", "invalid"), node("root", yesterday, [node("child", today)]),
    node("old", yesterday, [node("archive", today)]),
  ], flags, ["old", "b", "fallback", "root", "a"]);
  const days = projectTreeDays(index.children);
  const grouped = expanded => groupProjectRows(flattenTaskWindow(index, new Set(expanded)), flags, days)
    .map(group => [group.date, group.rows.map(row => row.session.id)]);
  const expected = [[undefined, ["pin"]], [+new Date(2026, 11, 12), ["b", "root", "a"]],
    [+new Date(2026, 11, 11), ["old", "fallback"]]];
  assert.deepEqual(grouped([]), expected);
  expected[1][1].splice(2, 0, "child");
  assert.deepEqual(grouped(["root"]), expected);
});

test("pins precede date separators and full pages never end with an orphan separator", () => {
  const group = (key, date, ids) => ({ key, date, rows: ids.map(id => ({ session: session(id) })) });
  const groups = [group("pinned", undefined, ["p1", "p2"]), group("today", 2, ["a", "b", "c"]),
    group("yesterday", 1, ["d"]), group("older", 0, ["e"])];
  const keys = size => taskWindowItems(groups, size).map(item => item.key);
  assert.deepEqual(keys(2), ["p1", "p2"]);
  assert.deepEqual(taskWindowItems(groups, 2).map(item => item.day), ["pinned", "pinned"]);
  const first = ["p1", "p2", "today", "a", "b", "c"];
  assert.deepEqual(keys(5), first);
  assert.deepEqual(keys(6), [...first, "yesterday", "d"]);
  assert.deepEqual(keys(10), [...first, "yesterday", "d", "older", "e"]);
});

test("activity merges older local days across years and regroups at midnight", () => {
  const today = new Date(2027, 0, 3, 23, 59);
  const input = { flags: {}, snapshots: [], running: new Set(), unread: new Set(), options: activityDefaults,
    sessions: [365, 2, 7, 1, 6, 0].map(n => session(String(n), { modified: new Date(2027, 0, 3 - n, 1).toISOString() })) };
  const keys = today => buildActivityRows({ ...input, today }).rows.map(row => row.key);
  assert.deepEqual(keys(today), ["heading:bucket:today", "0", "heading:bucket:yesterday", "1",
    "heading:bucket:week", "2", "6", "heading:bucket:older", "7", "365"]);
  assert.deepEqual(keys(new Date(2027, 0, 4)), ["heading:bucket:yesterday", "0",
    "heading:bucket:week", "1", "2", "heading:bucket:older", "6", "7", "365"]);
});

test("foreground-idle sessions with running background tasks stay prioritized as backgroundTasks", () => {
  const result = buildActivityRows({
    sessions: [session("bg-only"), session("truly-idle")],
    flags: {},
    snapshots: [
      runtime("bg-only", { runtime: "idle", runningBackgroundTaskCount: 2, backgroundTaskStartedAt: 5_000 }),
    ],
    running: new Set(),
    unread: new Set(),
    options: activityDefaults,
  });
  assert.equal(result.hasPriority, true);
  assert.equal(result.rows[0].key, "bg-only");
  assert.equal(result.rows[0].status.state, "backgroundTasks");
  assert.equal(result.rows[0].status.tier, 1);
});
