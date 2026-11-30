import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const sessionRoute = await jiti.import("../app/api/sessions/[id]/route.ts");
const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("./session-reader.ts");
const { SessionControlStore } = await jiti.import("./session-control-store.ts");
const { chatHistoryUrl, readChatHistorySnapshot } = await jiti.import("./chat-history-client.ts");
const { closeReadWorkers } = await jiti.import("./read-worker.ts");
const hookSource = await readFile(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
const prefetchSource = await readFile(new URL("./session-prefetch.ts", import.meta.url), "utf8");
const appShellSource = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
const chatWindowSource = await readFile(new URL("../components/ChatWindow.tsx", import.meta.url), "utf8");

test("revalidates unchanged chat resources but serves a new representation after history and receipt appends", async t => {
  const directory = await mkdtemp(join(tmpdir(), "piora-session-revalidate-"));
  const id = "revalidate-fixture";
  const file = join(directory, "session.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const header = { type: "session", version: 3, id, cwd: directory, timestamp };
  const message = (entryId, parentId, content) => ({
    type: "message", id: entryId, parentId, timestamp,
    message: { role: "user", content, timestamp: Date.parse(timestamp) },
  });
  const lines = (...entries) => entries.map(entry => JSON.stringify(entry)).join("\n") + "\n";
  const request = (etag, projection = "") => sessionRoute.GET(
    new Request("http://local/api/sessions/" + id + "?deferThinking=1&deferMedia=1" + projection, {
      headers: etag ? { "If-None-Match": etag } : {},
    }),
    { params: Promise.resolve({ id }) },
  );
  const previousRoot = process.env.PIORA_SESSION_CONTROL_ROOT;
  process.env.PIORA_SESSION_CONTROL_ROOT = join(directory, "control");
  t.after(async () => {
    invalidateSessionPathCache(id);
    if (previousRoot === undefined) delete process.env.PIORA_SESSION_CONTROL_ROOT;
    else process.env.PIORA_SESSION_CONTROL_ROOT = previousRoot;
    await rm(directory, { recursive: true, force: true });
  });
  const store = new SessionControlStore();
  cacheSessionPath(id, file);
  await writeFile(file, lines(header, message("01010101", null, "first")));
  const initial = await request();
  const etag = initial.headers.get("etag");
  assert.equal(initial.status, 200);
  assert.ok(etag);
  assert.equal(initial.headers.get("cache-control"), "private, no-cache");
  const body = await initial.json();
  assert.deepEqual(body.context.entryIds, ["01010101"]);
  assert.deepEqual(body.tree, []);

  const concurrent = await Promise.all([request(), request()]);
  for (const response of concurrent) {
    assert.equal(response.headers.get("etag"), etag);
    assert.deepEqual(await response.json(), body);
  }
  const unchanged = await request('"other", W/' + etag);
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.headers.get("etag"), etag);
  assert.equal(await unchanged.text(), "");

  const withTree = await request(etag, "&includeTree=1");
  assert.equal(withTree.status, 200);
  assert.notEqual(withTree.headers.get("etag"), etag);
  assert.equal((await withTree.json()).tree[0].entry.id, "01010101");

  await appendFile(file, lines(message("02020202", "01010101", "second")));
  const appended = await request(etag);
  const appendedEtag = appended.headers.get("etag");
  assert.equal(appended.status, 200);
  assert.ok(appendedEtag);
  assert.notEqual(appendedEtag, etag);
  assert.deepEqual((await appended.json()).context.entryIds, ["01010101", "02020202"]);

  const commands = store.commandsPath(id);
  await mkdir(dirname(commands), { recursive: true });
  await writeFile(commands, lines({
    kind: "command",
    command: { commandId: "command", targetSessionId: id, idempotencyKey: "client-slash-id", source: "ui",
      status: "completed", delivery: "next_turn", content: "/fixture", acceptedAt: Date.parse(timestamp) },
  }));
  const receipt = await request(appendedEtag);
  assert.equal(receipt.status, 200);
  assert.notEqual(receipt.headers.get("etag"), appendedEtag);
  assert.deepEqual((await receipt.json()).persistedPromptIds, ["client-slash-id"]);
});

test("interactive switching uses a bounded tail, shares the hover ETag and can jump before compaction", async t => {
  const directory = await mkdtemp(join(tmpdir(), "piora-switch-tail-"));
  const id = "switch-tail-fixture";
  const file = join(directory, "session.jsonl");
  const timestamp = "2026-01-01T00:00:00.000Z";
  const entryId = index => index.toString(16).padStart(8, "0");
  const checkpoint = entryId(1000);
  const records = [{ type: "session", version: 3, id, cwd: directory, timestamp }];
  for (let index = 1; index <= 320; index++) {
    if (index === 161) records.push({ type: "compaction", id: checkpoint, parentId: entryId(160),
      firstKeptEntryId: entryId(155), tokensBefore: 20_000, summary: "summary", timestamp });
    records.push({ type: "message", id: entryId(index), parentId: index === 161 ? checkpoint : index > 1 ? entryId(index - 1) : null,
      timestamp, message: { role: "user", content: "history " + index + " " + "x".repeat(7000) } });
  }
  await writeFile(file, records.map(record => JSON.stringify(record) + "\n").join(""));
  cacheSessionPath(id, file);
  const originalIndex = process.env.PIORA_SESSION_INDEX_DB;
  process.env.PIORA_SESSION_INDEX_DB = join(directory, "index.sqlite");
  t.after(async () => {
    await closeReadWorkers();
    if (originalIndex === undefined) delete process.env.PIORA_SESSION_INDEX_DB;
    else process.env.PIORA_SESSION_INDEX_DB = originalIndex;
    invalidateSessionPathCache(id);
    await rm(directory, { recursive: true, force: true });
  });
  const get = (query, etag) => sessionRoute.GET(new Request("http://local" + chatHistoryUrl(id, query), {
    headers: etag ? { "If-None-Match": etag } : {},
  }), { params: Promise.resolve({ id }) });

  const hover = await get({ priority: "prefetch" });
  assert.equal(hover.status, 200);
  const { data, byteLength, etag } = await readChatHistorySnapshot(hover);
  assert.ok(byteLength < 256 * 1024);
  assert.equal(data.historyPage.totalVisibleCount, 321);
  assert.equal(data.historyPage.isTail, true);
  assert.equal(data.context.entryIds.at(-1), entryId(320));
  assert.ok(data.historyPage.older);
  assert.ok(etag);
  const unchanged = await get({}, etag);
  assert.equal(unchanged.status, 304);
  assert.equal(await unchanged.text(), "");

  const around = await (await get({ around: entryId(64) })).json();
  assert.ok(around.context.entryIds.includes(entryId(64)));
  assert.equal(around.historyPage.isTail, false);
  assert.ok(around.historyPage.older && around.historyPage.newer);
  const earlier = await (await get({ older: around.historyPage.older })).json();
  const later = await (await get({ newer: around.historyPage.newer })).json();
  assert.equal(Number.parseInt(earlier.context.entryIds.at(-1), 16) + 1, Number.parseInt(around.context.entryIds[0], 16));
  assert.equal(Number.parseInt(around.context.entryIds.at(-1), 16) + 1, Number.parseInt(later.context.entryIds[0], 16));
});

test("keeps the display snapshot across runtime recovery and drops it after a deleted history", () => {
  const mount = hookSource.slice(hookSource.indexOf("// Load session on mount"), hookSource.indexOf("}, [sessionLoadAttempt]);"));
  assert.match(mount, /const observeRuntime = \(\{ running, state \}: ChatRuntimeResponse\) => \{\s*if \(disposed \|\| !running \|\| !state\) return;/);
  assert.match(mount, /loadSession\(session\.id,[^\n]+session, observeRuntime\)/);
  assert.doesNotMatch(mount, /(?:invalidatePrefetchedSession|forgetSessionHistory)\(/);
  assert.match(hookSource, /if \(res\.status === 404\) \{\s*forgetSessionHistory\(sid\)/);
  assert.match(hookSource, /if \(d === history\.data\) retainSessionHistory\(sid, history\)/);
});

test("initial chat state consumes the same cached resource used by prefetch", () => {
  assert.match(prefetchSource, /export function peekPrefetchedSession/);
  assert.match(prefetchSource, /entry\.settled/);
  assert.match(hookSource, /peekSessionHistory\(session\)/);
  assert.match(hookSource, /useState<SessionData \| null>\(initialSessionData\)/);
  assert.match(hookSource, /useState\(Boolean\(session\) && initialSessionData === null\)/);
  assert.match(hookSource, /loadSession\(session\.id, initialSessionData === null/);
  assert.match(chatWindowSource, /session-loading-indicator/);
  assert.match(chatWindowSource, /loading && !messages\.length/);
  assert.doesNotMatch(chatWindowSource, /if \(loading\)\s*\{\s*return/);
  assert.doesNotMatch(appShellSource, /pendingSessionSwitch/);
});

test("does not remount the chat when the selected session is clicked again", () => {
  assert.match(appShellSource, /selectedSessionIdRef\.current === session\.id/);
  assert.match(appShellSource, /setSessionKey\(\(k\) => k \+ 1\)/);
});
