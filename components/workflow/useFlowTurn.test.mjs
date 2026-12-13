import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";

const { indexFlowTurns, localTurns, readFlowTurn } = await createJiti(import.meta.url, {
  alias: { "@": path.resolve(import.meta.dirname, "../..") },
}).import("./useFlowTurn.ts");
const user = content => ({ role: "user", content });
const response = { role: "assistant", content: [] };
const signal = new AbortController().signal;
const page = (entryIds, messages, newer, extra = {}) => Response.json({
  sessionId: "session", leafId: "branch", context: { entryIds, messages },
  historyPage: { contextVersion: "version", newer }, ...extra,
});

test("turn picker merges older anchors with live and deleted prompts without repeating the latest", () => {
  const local = localTurns([user("one"), response, { ...response, followsDeletedPrompt: true },
    { ...user("two"), clientPromptId: "pending" }], ["u", "a", "deleted", ""]);
  const index = indexFlowTurns(local, [{ entryId: "old", preview: "before" }, { entryId: "u", preview: "one" }]);
  assert.equal(index.latest, "prompt:pending");
  assert.deepEqual(index.options, [{ key: "deleted", label: "" }, { key: "u", label: "one" }, { key: "old", label: "before" }]);
});

test("history reads around a selected prompt and continues only up to the next turn", async t => {
  const query = [];
  t.mock.method(globalThis, "fetch", async url => {
    query.push(new URL(url, "http://localhost").searchParams);
    return query.length === 1 ? page(["a", "u", "b"], [response, user("selected"), response], "cursor")
      : page(["c", "d"], [response, user("next")], "after");
  });
  const first = await readFlowTurn("session", "u", "branch", signal);
  assert.equal(query[0].get("around"), "u");
  assert.equal(query[0].get("leafId"), "branch");
  assert.deepEqual(first.turn, [user("selected"), response]);
  const rest = await readFlowTurn("session", "u", "branch", signal, first);
  assert.equal(query[1].get("newer"), "cursor");
  assert.equal(query[1].has("leafId"), false);
  assert.equal(rest.newer, null);
  assert.deepEqual(rest.turn, [user("selected"), response, response]);
});

test("a clipped latest turn offers the prompt anchor separately from the live tail", () => {
  const index = indexFlowTurns(localTurns([response], ["partial"]), [{ entryId: "start", preview: "long" }]);
  assert.equal(index.clipped, true);
  assert.deepEqual(index.options, [{ key: "start", label: "long" }]);
});

test("reject unrelated sessions, wrong branches, missing anchors and stale continuations", async t => {
  t.mock.method(globalThis, "fetch", async () => page(["u"], [user("selected")], "cursor"));
  for (const args of [["another", "u", "branch"], ["session", "u", "other"], ["session", "missing", "branch"]]) {
    await assert.rejects(readFlowTurn(...args, signal));
  }
  await assert.rejects(readFlowTurn("session", "u", "branch", signal, { version: "stale", newer: "previous", turn: [] }));
});
