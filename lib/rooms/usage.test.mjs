import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { addRoomMember, createRoom } = await jiti.import("../room-store.ts");
const { getRoomUsageSummary } = await jiti.import("./usage.ts");

test("getRoomUsageSummary aggregates per-member tokens, cache hit rate, cost, and refreshes on growth", async (t) => {
  const prevRoot = process.env.PIORA_ROOMS_ROOT;
  const root = mkdtempSync(join(tmpdir(), "piora-room-usage-"));
  const sessionsDir = mkdtempSync(join(tmpdir(), "piora-room-usage-sessions-"));
  process.env.PIORA_ROOMS_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.PIORA_ROOMS_ROOT;
    else process.env.PIORA_ROOMS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
    rmSync(sessionsDir, { recursive: true, force: true });
  });

  const room = createRoom({
    name: "Usage Room",
    creator: { sessionId: "sess-u1", name: "架构师", role: "coordinator", instructions: "架构" },
  });
  addRoomMember(room.id, { sessionId: "sess-u2", name: "评审", role: "participant", instructions: "评审" });

  const file1 = join(sessionsDir, "sess-u1.jsonl");
  const file2 = join(sessionsDir, "sess-u2.jsonl");
  writeFileSync(
    file1,
    [
      JSON.stringify({ type: "session", timestamp: Date.now() }),
      JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 200, output: 100, cacheRead: 800, cacheWrite: 0, cost: { total: 0.012 } },
        },
      }),
      "{broken-trailing-line",
    ].join("\n") + "\n",
    "utf8",
  );
  writeFileSync(
    file2,
    JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        usage: { input: 500, output: 200, cacheRead: 500, cacheWrite: 0, cost: { total: 0.008 } },
      },
    }) + "\n",
    "utf8",
  );

  const map = new Map([["sess-u1", file1], ["sess-u2", file2]]);
  const summary1 = await getRoomUsageSummary(room.id, { resolvePath: async (id) => map.get(id) ?? null });
  assert.equal(summary1.totals.turns, 2);
  assert.equal(summary1.totals.totalTokens, 2300);
  assert.equal(summary1.totals.cacheHitRate, 65); // (800+500)/(200+800+500+500) = 1300/2000 = 65%
  assert.equal(summary1.totals.hasKnownCost, true);
  assert.ok(Math.abs(summary1.totals.costUsd - 0.02) < 1e-9);
  assert.equal(summary1.members.find((m) => m.sessionId === "sess-u1")?.cacheHitRate, 80);

  // Append a new assistant turn and verify cache invalidation picks up the new size/mtime.
  appendFileSync(
    file1,
    JSON.stringify({
      type: "message",
      message: {
        role: "assistant",
        usage: { input: 100, output: 100, cacheRead: 900, cacheWrite: 0, cost: { total: 0.005 } },
      },
    }) + "\n",
    "utf8",
  );
  const summary2 = await getRoomUsageSummary(room.id, { resolvePath: async (id) => map.get(id) ?? null });
  assert.equal(summary2.totals.turns, 3);
  assert.equal(summary2.totals.totalTokens, 3400);
  assert.ok(Math.abs(summary2.totals.costUsd - 0.025) < 1e-9);
});
