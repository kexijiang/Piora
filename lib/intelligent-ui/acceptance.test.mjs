import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { link, readdir, readFile, writeFile } from "node:fs/promises";
import { createJiti } from "jiti";
import { createSdkTestFixture } from "../pi-sdk-test-fixture.mjs";
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { parseReplyCard, cardValues, cardResults } = await jiti.import("./card.ts");
const { cardBlocks, cardKey } = await jiti.import("./snapshot.ts");
const { exportCards, exportHtmlSnapshots, scopedEdits } = await jiti.import("./export.ts");
const { historyBranchKey } = await jiti.import("../session-history.ts");
const { nextFrame, startFrame, MAX_FRAMES } = await jiti.import("./activity.ts");
const { experiment } = await jiti.import("./simulation.ts");
const { writeLaboratorySettings } = await jiti.import("../laboratory-settings.ts");
const { ToolPermissionBridge } = await jiti.import("../rpc/tool-permission-bridge.ts");
const { writeToolPermission } = await jiti.import("../tool-permission-store.ts");
const { parseCommand, performCardAction } = await jiti.import("./actions.ts");

const card = {
  version: 1, title: "Split", summary: "Share the bill", display: "table",
  fields: [{ kind: "number", id: "people", label: "People", min: 1, max: 10, step: 1, initial: 4 }],
  rows: [{ label: "Each", operation: "divide", args: [120, "people"], unit: "USD" }],
  actions: ["refresh", "save"],
};
const source = JSON.stringify(card);
const answer = "Here you go\n\n```piora-ui\n" + source + "\n```\n\nDone";

test("session export routes preserve user edits in Markdown, JSON and standalone SDK HTML without changing the session", { timeout: 60_000 }, async t => {
  const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("../session-reader.ts");
  const { POST: history } = await jiti.import("../../app/api/sessions/[id]/history/export/route.ts");
  const { POST: html } = await jiti.import("../../app/api/sessions/[id]/export/route.ts");
  const { POST: action } = await jiti.import("../../app/api/sessions/[id]/card-action/route.ts");
  const fixture = await createSdkTestFixture(t);
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  const rows = [
    { type: "session", version: 3, id, timestamp, cwd: fixture.cwd },
    { type: "message", id: "a1234567", parentId: null, timestamp, message: { role: "assistant", timestamp: 100,
      content: [{ type: "text", text: answer }], provider: "fixture", model: "bill", api: "openai-completions", stopReason: "stop" } },
  ];
  const saved = rows.map(row => JSON.stringify(row)).join("\n") + "\n";
  const file = join(fixture.cwd, id + ".jsonl");
  await writeFile(file, saved);
  const old = globalThis.__piSessionListCache;
  globalThis.__piSessionListCache = { data: [], ts: Date.now() };
  cacheSessionPath(id, file);
  t.after(() => { globalThis.__piSessionListCache = old; invalidateSessionPathCache(id); });
  const params = { params: Promise.resolve({ id }) };
  const edits = { [id + ":100:0:13"]: { source, values: { people: 6 } } };
  const request = suffix => new Request("http://localhost/api/sessions/" + id + suffix, {
    method: "POST", body: JSON.stringify({ branch: "", edits }), headers: { "content-type": "application/json" },
  });
  assert.equal((await action(request("/card-action"), params)).status, 403, "untrusted action cannot start a session");
  const md = await history(request("/history/export?format=markdown"), params);
  assert.match(await md.text(), /Each = 20 USD/);
  const json = await (await history(request("/history/export?format=json"), params)).json();
  assert.equal(json.entries[0].message.content[0].text, answer);
  assert.equal(json.replyCards[0].results[0].value, 20);
  const standalone = await html(request("/export"), params);
  const body = await standalone.text();
  assert.equal(standalone.status, 200, body.slice(0, 300));
  const payload = body.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/);
  const data = JSON.parse(Buffer.from(payload[1], "base64"));
  assert.match(data.entries[0].message.content[0].text, /Each = 20 USD\nOffline snapshot/);
  assert.equal(await readFile(file, "utf8"), saved);
});

test("only bounded deterministic operations and host-owned scenes can run", () => {
  const simulation = { ...card, activity: { kind: "catch", speed: "people", shape: "star" },
    rows: ["hits", "rate", "expected"].map(operation => ({ label: operation, operation, args: [25, 50000, 19] })) };
  const parsed = parseReplyCard(JSON.stringify(simulation));
  const [hits, rate, expected] = cardResults(parsed, cardValues(parsed)).map(row => row.value);
  assert.equal(expected, 12500);
  assert.equal(rate, hits / 500);
  assert.ok(Math.abs(rate - 25) < 1);
  assert.equal(experiment(25, 50000, 19).hits, hits);
  assert.equal(experiment(0, 15, 0).hits, 0);
  assert.equal(experiment(100, 15, 0).hits, 15);
  for (const bad of [[1, 0, 7], [101, 9, 2], [50, 50001, 0], [10, 2.1, 5], [50, 2, NaN]]) assert.equal(experiment(...bad), null);
  for (const patch of [{ actions: ["shell"] }, { actions: ["save","save"] }, { actions: [{ url: "file:///secret" }] },
    { actions: ["save"], path: "../a" }, { activity: { ...simulation.activity, script: "window" } },
    { activity: { ...simulation.activity, kind: "html" } }, { activity: { ...simulation.activity, speed: "missing" } },
    { rows: Array.from({ length: 5 }, (_, seed) => ({ label: "hits", operation: "hits", args: [50, 50000, seed] })) },
    { rows: Array(25).fill(simulation.rows[0]) }, { resource: "https://example.test/" }]) {
    assert.equal(parseReplyCard(JSON.stringify({ ...simulation, ...patch })), null);
  }
});

test("fixed-step motion responds to input, follows the expected period and stops within budget", () => {
  let catchAll = startFrame, miss = startFrame, orbit = startFrame;
  for (let i = 0; i < MAX_FRAMES; i++) {
    catchAll = nextFrame("catch", catchAll, 5, catchAll.x);
    miss = nextFrame("catch", miss, 5, miss.x < 160 ? 500 : -200);
    orbit = nextFrame("orbit", orbit, 5, 160);
    if (i === 14) assert.ok(Math.abs(orbit.x - 276) < 0.001);
    if (i === 59) assert.ok(Math.abs(orbit.y - startFrame.y) < 0.001);
  }
  assert.equal(miss.score, 0);
  assert.equal(catchAll.score, catchAll.round);
  assert.ok(catchAll.score > 10);
  assert.equal(nextFrame("catch", catchAll, 2, 0), catchAll);
  assert.equal(nextFrame("orbit", startFrame, Infinity, 0), startFrame);
});

test("history exports use validated edits for the selected branch, never user fences or stale snapshots", () => {
  const entries = [
    { id: "q", parentId: null, type: "message", message: { role: "user", content: answer } },
    { id: "a", parentId: "q", type: "message", message: { role: "assistant", timestamp: 100, content: [{ type: "text", text: answer }] } },
    { id: "old", parentId: "a" }, { id: "new", parentId: "a" }, { id: "next", parentId: "new" },
  ];
  const [block] = [...cardBlocks(entries[1], "one")];
  assert.equal(block.id, "one:100:0:13");
  const edits = { [block.id]: { source, values: { people: 6 } } };
  const options = { branch: "new", edits };
  assert.equal(historyBranchKey(entries, "next"), "new");
  assert.deepEqual(scopedEdits(entries, "old", options), {});
  assert.notEqual(cardKey(block.id, ""), cardKey(block.id, "new"));
  const result = exportCards("one", entries, scopedEdits(entries, "next", options), false);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].results[0].value, 20);
  assert.match(result.entries[1].message.content[0].text, /Each = 20 USD/);
  assert.equal(result.entries[0].message.content, answer);
  assert.equal(entries[1].message.content[0].text, answer);
  const twoCards = [answer, answer.replace('"Split"', '"Second"')].join("\n\n");
  const multiple = exportCards("one", [{ ...entries[1], message: { ...entries[1].message, content: [{ type: "text", text: twoCards }] } }], edits, false);
  assert.deepEqual(multiple.cards.map(view => [view.title, view.results[0].value]), [["Split", 20], ["Second", 30]]);
  assert.match(multiple.entries[0].message.content[0].text, /Split[\s\S]+Each = 20 USD[\s\S]+Second[\s\S]+Each = 30 USD/);
  assert.equal(exportCards("two", entries, edits, false).cards[0].results[0].value, 30);
  assert.equal(exportCards("one", entries, { [block.id]: { ...edits[block.id], source: "{}" } }, false).cards[0].results[0].value, 30);
  const payload = Buffer.from(JSON.stringify({ header: { id: "one" }, entries, leafId: "next" })).toString("base64");
  const html = '<script id="session-data" type="application/json">' + payload + '</script>';
  const output = exportHtmlSnapshots(html, "one", { ...options, chinese: true });
  const copy = JSON.parse(Buffer.from(output.split(">")[1].split("<")[0], "base64"));
  assert.match(copy.entries[1].message.content[0].text, /Each = 20 USD\n离线快照/);
});

test("real SDK read/write respect approval, settings, exact branch, immutable saves and explicit verification", { timeout: 45_000 }, async t => {
  const fixture = await createSdkTestFixture(t, { step: () => [{ type: "text", text: answer }], toolNames: ["read","write"] });
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  t.after(() => { if (old) process.env.PI_CODING_AGENT_DIR = old; else delete process.env.PI_CODING_AGENT_DIR; });
  const inner = await fixture.create();
  await inner.prompt("Split this bill");
  let grant = false, decision = "deny", asks = 0;
  const broker = new ToolPermissionBridge({
    sessionId: inner.sessionId, getInner: () => inner, getCwd: () => fixture.cwd, isAlive: () => true,
    isStopping: () => false, getAbortGeneration: () => 1, getActivePromptRunId: () => undefined,
    isToolAllowedByCapability: () => grant, emit() {}, requestToolApprovalUi: async (name, message) => {
      assert.equal(name, "write");
      assert.match(message, /piora-card-/);
      asks++;
      return decision;
    },
  });
  broker.installToolPermissions();
  const session = { inner, sessionId: inner.sessionId, runtimeProfile: "normal", cwd: fixture.cwd, isAlive: () => true,
    isRunning: () => false, isSubagentSession: () => false, isSideConversation: () => false,
    withWorkspaceTool: broker.withWorkspaceTool.bind(broker) };
  writeToolPermission(inner.sessionId, "ask", fixture.agentDir);
  const [block] = [...cardBlocks(inner.sessionManager.getBranch().at(-1), inner.sessionId)];
  const command = { id: block.id, branch: "", operation: "save", source, values: { people: 6 } };
  assert.equal(parseCommand({ ...command, path: "other" }), null);
  assert.equal(parseCommand({ ...command, operation: "exec" }), null);
  const act = (overrides = {}) => performCardAction(session, parseCommand({ ...command, ...overrides }), new AbortController().signal);
  const { replyInputContext } = await jiti.import("./follow-up.ts");
  assert.equal(replyInputContext([{ people: 6 }]), undefined);
  assert.equal((await act()).status, "blocked");
  writeLaboratorySettings({ intelligentUiEnabled: true });
  assert.match(replyInputContext([{ people: 6, extra: true }]), /"people":6,"extra":true/);
  for (const inputs of [["wrong"], [{ people: "six" }], [{ "free text": 1 }], [{ people: Infinity }], Array(5).fill({ people: 6 })]) {
    assert.equal(replyInputContext(inputs), undefined);
  }
  assert.equal((await act()).status, "blocked");
  grant = true;
  for (const patch of [{ id: "someone-else" }, { branch: "other" }, { source: source + " " }]) assert.equal((await act(patch)).status, "stale");
  assert.equal((await act({ values: { people: 9999 } })).status, "invalid");
  assert.equal((await act()).status, "blocked");
  assert.equal(asks, 1);
  assert.deepEqual(await readdir(fixture.cwd), []);
  decision = "once";
  const saved = await act();
  assert.equal(saved.status, "saved");
  assert.equal(JSON.parse(await readFile(join(fixture.cwd, saved.path), "utf8")).results[0].value, 20);
  assert.equal((await act()).status, "uncertain");
  assert.equal((await act({ operation: "verify" })).status, "verified");
  assert.deepEqual(await readdir(fixture.cwd), [saved.path]);
  assert.equal((await act({ operation: "verify", values: { people: 7 } })).status, "missing");
  const input = join(fixture.cwd, "piora-input.json");
  await writeFile(input, '{"people":5}');
  assert.deepEqual(await act({ operation: "refresh" }), { status: "preview", values: { people: 5 } });
  await writeFile(input, '{"people":5,"path":"ignored"}');
  assert.equal((await act({ operation: "refresh" })).status, "failed");
  await writeFile(input, '{"people":5}');
  await link(input, join(fixture.cwd, "other.json"));
  assert.equal((await act({ operation: "refresh" })).status, "failed");
  assert.equal(fixture.requests.length, 1, "no new model requests");
  writeLaboratorySettings({ intelligentUiEnabled: false });
  assert.equal(replyInputContext([{ people: 6 }]), undefined);
  assert.equal((await act({ operation: "refresh" })).status, "blocked");
});
