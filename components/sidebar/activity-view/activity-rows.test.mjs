import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../../", import.meta.url)) } });
const { buildActivityRows, activityDateLabel, activityDefaults } = await jiti.import("./activity-rows.ts");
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
