import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const { GET } = await jiti.import("../app/api/sessions/[id]/route.ts");
const { GET: readContext } = await jiti.import("../app/api/sessions/[id]/context/route.ts");
const { POST } = await jiti.import("../app/api/sessions/[id]/receipts/route.ts");
const { GET: readBinding } = await jiti.import("../app/api/sessions/[id]/system-prompt/route.ts");
const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("./session-reader.ts");
const { HISTORY_PAGE_BYTES, querySessionPromptReceipts, readSessionStatistics } = await jiti.import("./session-read-repository.ts");
const { closeReadWorkers } = await jiti.import("./read-worker.ts");
const indexRoot = await mkdtemp(join(tmpdir(), "piora-session-read-index-"));
process.env.PIORA_SESSION_INDEX_DB = join(indexRoot, "index.sqlite");
after(async () => {
  await closeReadWorkers();
  assert.equal(dirname(indexRoot), resolve(tmpdir()));
  await rm(indexRoot, { recursive: true, force: true });
});
const { SessionControlStore } = await jiti.import("./session-control-store.ts");

const timestamp = "2026-01-01T00:00:00.000Z";
const lines = contents => contents.map(record => JSON.stringify(record)).join("\n") + "\n";
const entryId = index => index.toString(16).padStart(8, "0");
const user = (content, clientPromptId) => ({ role: "user", content, ...(clientPromptId && { clientPromptId }) });
const assistant = content => ({
  role: "assistant", content: [{ type: "text", text: content }], stopReason: "stop", provider: "fixture", model: "model",
});
const entry = (index, message, parentId = index > 1 ? entryId(index - 1) : null) => ({
  type: "message", id: entryId(index), parentId, timestamp, message,
});

async function fixture(t, id, records, version = 3) {
  const root = await mkdtemp(join(tmpdir(), "piora-session-page-"));
  assert.equal(dirname(root), resolve(tmpdir()));
  const prior = process.env.PIORA_SESSION_CONTROL_ROOT;
  process.env.PIORA_SESSION_CONTROL_ROOT = join(root, "control");
  const path = join(root, "session.jsonl");
  const header = { type: "session", id, version, cwd: root, timestamp };
  await writeFile(path, lines([header, ...records]));
  cacheSessionPath(id, path);
  t.after(async () => {
    invalidateSessionPathCache(id);
    if (prior === undefined) delete process.env.PIORA_SESSION_CONTROL_ROOT;
    else process.env.PIORA_SESSION_CONTROL_ROOT = prior;
    await rm(root, { recursive: true, force: true });
  });
  const params = { params: Promise.resolve({ id }) };
  const url = "http://local/api/sessions/" + id;
  return { path, store: new SessionControlStore(), header, params,
    request: (options = {}, etag) => GET(new Request(url + "?" + new URLSearchParams({ view: "chat", ...options }), {
      headers: etag ? { "if-none-match": etag } : {},
    }), params),
    receipts: (ids, anchors = [], leafId = null) => POST(new Request(url + "/receipts", {
      method: "POST", body: JSON.stringify({ ids, anchors, leafId }),
    }), params),
  };
}

test("large chat transfers complete recent turns, paginates without gaps and survives an append", async t => {
  const history = Array.from({ length: 1024 }, (_, index) => {
    const content = "abcdefgh".repeat(128) + index;
    return entry(index + 1, index % 2 ? assistant(content) : user(content, index === 0 ? "old-receipt" : undefined));
  });
  const chat = await fixture(t, "large-page", history);
  await readSessionStatistics(chat.path);
  const workers = globalThis.__pioraReadWorker;
  assert.ok(workers?.background);
  await querySessionPromptReceipts(chat.path, ["old-receipt"], []);
  const worker = workers.interactive;
  assert.ok(worker);
  assert.notEqual(worker, workers.background, "statistics and visible chat pages use independent queues");
  let pageReads = 0;
  workers.interactive = {
    run: (...args) => {
      if (args[0] === "sessionPage") pageReads++;
      return worker.run(...args);
    },
  };
  t.after(() => { workers.interactive = worker; });
  const [initial, simultaneous] = await Promise.all([chat.request(), chat.request()]);
  assert.equal(pageReads, 1, "concurrent reads of the same representation must share one worker job");
  assert.equal(initial.status, 200);
  assert.equal(simultaneous.status, 200);
  const text = await initial.text();
  assert.equal(text, await simultaneous.text());
  assert.ok(Buffer.byteLength(text) < HISTORY_PAGE_BYTES + 8192, "chat resource must not transfer a whole transcript");
  const tail = JSON.parse(text);
  assert.equal(tail.context.messages.length, 80);
  assert.equal(tail.context.messages[0].role, "user");
  assert.equal(tail.context.entryIds.at(-1), entryId(1024));
  assert.equal(tail.persistedPromptIds, undefined);
  const revalidation = await chat.request({}, initial.headers.get("etag"));
  assert.equal(revalidation.status, 304);
  assert.equal(pageReads, 1, "304 must not request a worker projection");
  assert.equal(await revalidation.text(), "");

  await appendFile(chat.path, lines([entry(1025, user("appended"))]));
  const before = await chat.request({ older: tail.historyPage.older });
  assert.equal(before.status, 200);
  const page = await before.json();
  assert.equal(page.historyPage.contextVersion, tail.historyPage.contextVersion);
  assert.equal(page.context.entryIds.at(-1), entryId(944));
  assert.equal(page.context.entryIds[0], entryId(865));
  assert.equal(page.leafId, entryId(1024), "a cursor is pinned to the original branch");
  const updated = await chat.request({}, initial.headers.get("etag"));
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).context.entryIds.at(-1), entryId(1025));
  const result = await (await chat.receipts(["old-receipt", "absent"], [entryId(1)], entryId(1024))).json();
  assert.deepEqual(result, { persistedPromptIds: ["old-receipt"], activeAnchorIds: [entryId(1)] });
});

test("index detects same-file rewrite plus growth, invalidates older cursors and retains the full compatibility response", async t => {
  const records = Array.from({ length: 96 }, (_, index) => entry(index + 1, index % 2 ? assistant("answer") : user("question")));
  const chat = await fixture(t, "rewritten-page", records);
  const original = await (await chat.request()).json();
  const initialContents = await readFile(chat.path, "utf8");
  const changed = initialContents.replaceAll('"question"', '"updated"');
  await writeFile(chat.path, changed + lines([entry(97, user("last"))]));
  const conflict = await chat.request({ older: original.historyPage.older });
  assert.equal(conflict.status, 409, conflict.status === 409 ? undefined : await conflict.text());
  const focused = await chat.request({ around: entryId(8) });
  assert.equal(focused.status, 200);
  assert.equal((await focused.json()).context.messages[0].content, "updated");
  const compatibility = await chat.request({ view: "full", deferThinking: "1", deferMedia: "1" });
  assert.equal((await compatibility.json()).context.entryIds.length, 97);
  const replacement = chat.path + ".next";
  await writeFile(replacement, lines([chat.header, entry(1, user("replaced", "new-id"))]));
  await rename(replacement, chat.path);
  assert.ok((await stat(chat.path)).size < 1024);
  assert.deepEqual((await (await chat.request()).json()).context.entryIds, [entryId(1)]);
  assert.equal((await chat.request({ older: "not-a-cursor" })).status, 400);
});

test("a large latest turn preserves the compaction boundary, branches and targeted receipts", async t => {
  const summary = { type: "compaction", id: entryId(5), parentId: entryId(4), timestamp, summary: "checkpoint", firstKeptEntryId: entryId(3), tokensBefore: 500 };
  const prompt = "x".repeat(HISTORY_PAGE_BYTES * 4);
  const chat = await fixture(t, "branched-page", [
    entry(1, user("summarized", "summarized-id")), entry(2, assistant("old")),
    entry(3, user("retained")), entry(4, assistant("retained reply")), summary,
    entry(6, user(prompt)), entry(7, assistant("large reply")),
    entry(8, user("alternative", "alternate-id"), entryId(2)), entry(9, assistant("alternative reply")),
  ]);
  const main = await chat.request({ leafId: entryId(7) });
  assert.equal(main.status, 200);
  const page = await main.json();
  assert.deepEqual(page.context.entryIds, [entryId(6), entryId(7)]);
  assert.deepEqual(page.context.messages.map(message => message.content), [prompt, [{ type: "text", text: "large reply" }]]);
  assert.ok(page.historyPage.older);
  const older = await (await chat.request({ older: page.historyPage.older })).json();
  assert.deepEqual(older.context.entryIds, [summary.id, entryId(3), entryId(4)]);
  assert.equal(older.historyPage.older, null);
  const alternate = await (await chat.request({ leafId: entryId(9) })).json();
  assert.deepEqual(alternate.context.entryIds, [entryId(1), entryId(2), entryId(8), entryId(9)]);
  const commandFile = chat.store.commandsPath("branched-page");
  await mkdir(dirname(commandFile), { recursive: true });
  await writeFile(commandFile, lines([{ kind: "command", command: {
    commandId: "command", targetSessionId: "branched-page", source: "ui", idempotencyKey: "slash",
    delivery: "next_turn", status: "completed", content: "/fixture", acceptedAt: 1,
  } }]));
  assert.deepEqual(await (await chat.receipts(["slash", "alternate-id", "summarized-id"], [entryId(1), entryId(3), entryId(8)], entryId(7))).json(), {
    persistedPromptIds: ["alternate-id", "summarized-id", "slash"], activeAnchorIds: [entryId(3)],
  });
});

for (const version of [3, 2]) {
  test(`version ${version} chat transcript includes the entire active branch across a compaction`, async t => {
    const longAnswer = "完整回复。".repeat(HISTORY_PAGE_BYTES / 4);
    const entries = Array.from({ length: 100 }, (_, index) => {
      const message = index === 1 ? assistant(longAnswer) : index % 2 ? assistant("answer") : user("question");
      return entry(index + 1, message, index === 40 ? entryId(102) : undefined);
    });
    const checkpoint = { type: "compaction", id: entryId(102), parentId: entryId(40), timestamp, summary: "checkpoint",
      firstKeptEntryId: entryId(39), tokensBefore: 40_000 };
    const sideBranch = entry(101, user("different branch"), entryId(2));
    const chat = await fixture(t, `transcript-${version}`, [...entries.slice(0, 40), sideBranch, checkpoint, ...entries.slice(40)], version);

    const originalFile = await readFile(chat.path, "utf8");
    const response = await chat.request({ view: "transcript" });
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    const body = await response.json();
    const ids = [...entries.slice(0, 40), checkpoint, ...entries.slice(40)].map(record => record.id);
    assert.equal(body.leafId, ids.at(-1));
    assert.deepEqual(body.context.entryIds, ids);
    assert.equal(body.context.messages.length, ids.length);
    assert.equal(body.context.messages[1].content[0].text, longAnswer);
    assert.equal(body.context.messages[40].customType, "compaction");
    assert.equal(body.historyPage, undefined);
    assert.deepEqual(body.tree, []);

    const branchURL = new URL("http://local/api/sessions/transcript/context");
    branchURL.search = new URLSearchParams({ view: "transcript", leafId: entryId(42), deferThinking: "1", deferMedia: "1" });
    const branch = await readContext(new Request(branchURL), chat.params);
    assert.equal(branch.status, 200);
    const { context } = await branch.json();
    assert.deepEqual(context.entryIds, ids.slice(0, 43));
    assert.deepEqual(context.messages, body.context.messages.slice(0, 43));

    const unchanged = await chat.request({ view: "transcript" }, response.headers.get("etag"));
    assert.equal(unchanged.status, 304);
    assert.equal(await readFile(chat.path, "utf8"), originalFile, "browsing must preserve the source JSONL bytes");
    await appendFile(chat.path, lines([entry(103, user("new turn"), entries.at(-1).id)]));
    const next = await chat.request({ view: "transcript" }, response.headers.get("etag"));
    assert.equal(next.status, 200);
    assert.deepEqual((await next.json()).context.entryIds, [...ids, entryId(103)]);
  });

  test(`version ${version} history returns a large turn intact when paging or focusing a reply`, async t => {
    const prompt = "```text\n" + "原始提问".repeat(600) + "\n```";
    const answer = "# 这是助手回答\n\n- 保留格式\n\n" + "后续内容".repeat(HISTORY_PAGE_BYTES / 4) + "\n\n正文末尾";
    const chat = await fixture(t, `large-delivery-${version}`, [
      entry(1, user(prompt)),
      entry(2, assistant(answer)),
      entry(3, user("follow-up")),
      entry(4, assistant("short final")),
    ], version);
    const response = await chat.request();
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    const text = await response.text();
    assert.ok(Buffer.byteLength(text) < HISTORY_PAGE_BYTES);
    const body = JSON.parse(text);
    assert.deepEqual(body.context.entryIds, [entryId(3), entryId(4)]);
    assert.ok(body.historyPage.older);

    for (const query of [{ older: body.historyPage.older }, { around: entryId(2) }]) {
      const response = await chat.request(query);
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.deepEqual(page.context.entryIds, [entryId(1), entryId(2)]);
      assert.deepEqual(page.context.messages.map(message => [message.role, message.content]), [
        ["user", prompt], ["assistant", [{ type: "text", text: answer }]],
      ]);
      assert.equal(page.historyPage.older, null);
    }
    const { readSessionHistoryEntry } = await jiti.import("./session-read-repository.ts");
    assert.deepEqual((await readSessionHistoryEntry(chat.path, entryId(2))).message.content, [{ type: "text", text: answer }]);
  });
}

test("one turn can span more entries than a normal history page", async t => {
  const turn = [entry(3, user("one turn")),
    ...Array.from({ length: 180 }, (_, index) => entry(index + 4, assistant("step " + index))),
    entry(184, assistant("final")),
  ];
  assert.ok(Buffer.byteLength(lines(turn)) < HISTORY_PAGE_BYTES);
  const chat = await fixture(t, "many-entry-turn", [entry(1, user("previous")), entry(2, assistant("reply")), ...turn]);
  const response = await chat.request();
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.deepEqual(page.context.entryIds, turn.map(record => record.id));
  assert.deepEqual(page.context.messages.map(message => message.content), turn.map(record => record.message.content));
  assert.ok(page.historyPage.older);
  const older = await (await chat.request({ older: page.historyPage.older })).json();
  assert.deepEqual(older.context.entryIds, [entryId(1), entryId(2)]);

  const anchor = await (await chat.request({ ...boundedQuery, around: entryId(3) })).json();
  assert.deepEqual(anchor.context.entryIds, turn.slice(0, 180).map(record => record.id));
  assert.ok(anchor.historyPage.older && anchor.historyPage.newer);
  const continuation = await (await chat.request({ ...boundedQuery, newer: anchor.historyPage.newer })).json();
  assert.deepEqual(continuation.context.entryIds, turn.slice(180).map(record => record.id));
  assert.equal(continuation.historyPage.isTail, true);
});

test("the oldest retained user turn and the checkpoint each appear once across page boundaries", async t => {
  const records = Array.from({ length: 80 }, (_, index) => entry(index + 1, index % 2 ? assistant("answer") : user("question")));
  const summary = { type: "compaction", id: entryId(81), parentId: entryId(80), timestamp, summary: "checkpoint", firstKeptEntryId: entryId(1), tokensBefore: 500 };
  const chat = await fixture(t, "retained-from-root", [...records, summary]);
  const initial = await (await chat.request()).json();
  assert.deepEqual(initial.context.entryIds, records.map(record => record.id));
  assert.ok(initial.historyPage.older);
  const older = await (await chat.request({ older: initial.historyPage.older })).json();
  assert.deepEqual(older.context.entryIds, [summary.id]);
  assert.equal(older.historyPage.older, null);
});

test("large system prompt snapshots are loaded on demand with their original text", async t => {
  const binding = { version: 1, revision: 1, source: "template", templateId: "removed-template", templateName: "Removed",
    prompt: "原样读取。".repeat(20_000), appliedAt: timestamp };
  const chat = await fixture(t, "long-binding", [entry(1, user("question")), {
    type: "custom", customType: "piora-system-prompt-binding", id: entryId(2), parentId: entryId(1), timestamp, data: binding,
  }]);
  const page = await chat.request();
  const text = await page.text();
  assert.equal(page.status, 200);
  assert.ok(Buffer.byteLength(text) < 8192);
  assert.deepEqual(JSON.parse(text).systemPromptBinding, { ...binding, prompt: null, promptDeferred: true });
  const detail = await readBinding(new Request("http://local/api/sessions/long-binding/system-prompt"), chat.params);
  assert.equal(detail.status, 200);
  assert.deepEqual((await detail.json()).binding, binding);
});

test("model changes after a compaction are placed after the retained reply", async t => {
  const chat = await fixture(t, "model-switch-with-compaction", [
    entry(1, user("first")), entry(2, assistant("older reply")),
    entry(3, user("retained")), entry(4, assistant("retained reply")),
    { type: "compaction", id: entryId(5), parentId: entryId(4), timestamp, summary: "checkpoint", firstKeptEntryId: entryId(3), tokensBefore: 17 },
    { type: "model_change", id: entryId(6), parentId: entryId(5), timestamp, provider: "fixture", modelId: "next" },
    entry(7, user("after")),
  ]);
  const page = (await (await chat.request()).json()).context;
  const full = (await (await chat.request({ view: "full" })).json()).context;
  assert.equal(page.modelChanges[0].afterEntryId, entryId(4));
  assert.deepEqual(page.modelChanges, full.modelChanges);
});

test("paged and full reads agree on deleted prompt boundaries and durable receipts", async t => {
  const chat = await fixture(t, "deleted-page-boundary", [
    entry(1, user("first")), entry(2, assistant("first reply")),
    { type: "custom", id: entryId(3), parentId: entryId(2), timestamp,
      customType: "piora-deleted-message", data: { deletedUser: true, clientPromptId: "deleted-prompt" } },
    entry(4, assistant("kept reply")),
  ]);
  const page = (await (await chat.request()).json()).context;
  const full = (await (await chat.request({ view: "full" })).json()).context;
  assert.deepEqual(page.entryIds, [entryId(1), entryId(2), entryId(4)]);
  assert.deepEqual(page.messages, full.messages);
  assert.equal(page.messages.at(-1).followsDeletedPrompt, true);
  assert.deepEqual((await (await chat.receipts(["deleted-prompt"])).json()).persistedPromptIds, ["deleted-prompt"]);
});

const boundedQuery = { includeCompacted: "1", deferPayloads: "1", deferMedia: "1", deferThinking: "1" };

test("compact chat projection reads a modest branch in one bounded request, never a full transcript", async t => {
  const text = "海岸图书馆的校样".repeat(12_000);
  const records = Array.from({length:242},(_,i) => entry(i+1,i%2 ? assistant(i===1 ? text : "正文"+i) : user("问题"+i)));
  const chat = await fixture(t, "compact-branch", records);
  const initial = await chat.request(boundedQuery);
  const before = await initial.json();
  assert.deepEqual(before.context.entryIds,records.slice(-80).map(record=>record.id));
  const query = { ...boundedQuery,fitBranch:"1" };
  const projected = await chat.request(query,initial.headers.get("etag"));
  assert.equal(projected.status,200);
  assert.notEqual(projected.headers.get("etag"),initial.headers.get("etag"));
  const raw = await projected.text();
  assert.ok(Buffer.byteLength(raw)<HISTORY_PAGE_BYTES);
  const view = JSON.parse(raw);
  assert.equal(view.historyPage.older,null);
  assert.deepEqual(view.context.entryIds,records.map(record=>record.id));
  assert.equal(view.context.messages[1].content[0].deferredTextIndex,0);
  assert.ok(view.context.messages[1].content[0].text.length<text.length);
  assert.equal((await chat.request(query,projected.headers.get("etag"))).status,304);

  const anchored = await (await chat.request({...query,around:entryId(1)})).json();
  assert.deepEqual(anchored.context.entryIds,records.slice(0,80).map(record=>record.id));
  assert.ok(anchored.historyPage.newer);
  const newer = await (await chat.request({...query,newer:anchored.historyPage.newer})).json();
  assert.deepEqual(newer.context.entryIds,records.slice(80,160).map(record=>record.id));
  await appendFile(chat.path,lines(Array.from({length:20},(_,i)=>entry(243+i,i%2?assistant("新"):user("追加")))));
  const longer = await (await chat.request(query)).json();
  assert.ok(longer.historyPage.older);
  assert.equal(longer.context.entryIds.length,80);
  assert.equal(longer.context.entryIds.at(-1),entryId(262));
});

test("fitting a short branch respects the response budget and defers very large files", async t => {
  const records=Array.from({length:200},(_,i)=>entry(i+1,i%2?assistant("a".repeat(2500)):user("Q")));
  const chat=await fixture(t,"compact-limit",records);
  const query={...boundedQuery,fitBranch:"1"};
  const response=await chat.request(query);
  const raw=await response.text();
  assert.ok(Buffer.byteLength(raw)<HISTORY_PAGE_BYTES);
  const tail=JSON.parse(raw);
  assert.ok(tail.historyPage.older);
  const older=await (await chat.request({...query,older:tail.historyPage.older})).json();
  assert.deepEqual([...older.context.entryIds,...tail.context.entryIds],records.map(item=>item.id));
  await appendFile(chat.path,lines([entry(201,user("Q")),entry(202,assistant("z".repeat(2*1024*1024)))]));
  const huge=await (await chat.request(query)).json();
  assert.equal(huge.context.entryIds.length,80);
  assert.equal(huge.context.entryIds.at(-1),entryId(202));
  assert.ok(huge.historyPage.older);
});

test("large compaction, branch and custom rows retain their disclosure and exact original content", async t => {
  const long = "target-content".repeat(4_000) + " last line";
  const chat = await fixture(t, "deferred-summary-rows", [
    entry(1, user("original")),
    { type: "compaction", id: entryId(2), parentId: entryId(1), timestamp, summary: long, firstKeptEntryId: entryId(1), tokensBefore: 91000 },
    { type: "branch_summary", id: entryId(3), parentId: entryId(2), timestamp, summary: long },
    { type: "custom_message", id: entryId(4), parentId: entryId(3), timestamp, customType: "fixture-custom", content: long, display: true },
  ]);
  const response = await chat.request(boundedQuery);
  assert.equal(response.status, 200);
  const messages = (await response.json()).context.messages.slice(1);
  assert.deepEqual(messages.map(message => message.role), ["custom", "user", "custom"]);
  const { GET: payload } = await jiti.import("../app/api/sessions/[id]/entries/[entryId]/payload/route.ts");
  for (const [index, message] of messages.entries()) {
    assert.equal(message.deferredContent, true);
    assert.ok(message.deferredByteLength > 32 * 1024);
    assert.equal(message.deferredEntryId, entryId(index + 2));
    assert.ok(message.content.length < 5000);
    const detail = await payload(new Request("http://local/?kind=message"),
      { params: Promise.resolve({ id: "deferred-summary-rows", entryId: message.deferredEntryId }) });
    assert.equal(detail.status, 200);
    const original = (await detail.json()).message;
    assert.equal(original.role, message.role);
    assert.ok(original.content.endsWith(long));
  }
});

test("the bounded timeline keeps the latest Chinese previews and a live compatibility page sizes decoded rows", async t => {
  const chat = await fixture(t, "latest-utf8-timeline", Array.from({ length: 40 }, (_, i) => entry(i + 1, user("中文".repeat(250)))));
  const latest = await (await chat.request(boundedQuery)).json();
  assert.equal(latest.context.messages.length, 40);
  assert.ok(latest.timeline.length < 40);
  assert.equal(latest.timeline.at(-1).entryId, entryId(40));
  assert.equal(latest.timelineComplete, false);
  assert.ok(Buffer.byteLength(JSON.stringify(latest.timeline)) <= 12 * 1024);
  const full = await (await chat.request({ view: "timeline" })).json();
  assert.deepEqual(latest.timeline, full.timeline.slice(-latest.timeline.length));

  const records = Array.from({ length: 14 }, (_, i) => entry(i + 1, i % 2 ? assistant("a".repeat(54_000)) : user("question")));
  const actual = await fixture(t, "live-legacy-budget", records.slice(0, 4));
  const previous = globalThis.__piSessions;
  t.after(() => { globalThis.__piSessions = previous; });
  globalThis.__piSessions = new Map([["live-legacy-budget", { isAlive: () => true, isRunning: () => true,
    sessionFile: actual.path, inner: { sessionManager: { getHeader: () => actual.header, getEntryCount: () => records.length,
      getEntries: () => records, getLeafId: () => records.at(-1).id, getLeafEntry: () => records.at(-1) } } }]]);
  const raw = await (await actual.request()).text();
  const current = JSON.parse(raw);
  assert.ok(Buffer.byteLength(raw) < HISTORY_PAGE_BYTES);
  assert.ok(current.historyPage.older);
  assert.equal(current.context.entryIds.at(-1), entryId(14));
});

test("bounded around pages cover the whole active branch in both directions across compaction", async t => {
  const records = Array.from({ length: 410 }, (_, index) => {
    const id = index + 1;
    return entry(id, index % 2 ? assistant("answer") : user("question " + id), id === 201 ? entryId(900) : undefined);
  });
  const checkpoint = { type: "compaction", id: entryId(900), parentId: entryId(200), timestamp,
    summary: "compressed context", firstKeptEntryId: entryId(195), tokensBefore: 5000 };
  const chat = await fixture(t, "bidirectional-pages", [...records.slice(0, 200), checkpoint, ...records.slice(200)]);
  const query = (parameters, etag) => chat.request({ ...boundedQuery, ...parameters }, etag);
  const latest = await (await query({})).json();
  assert.ok(!latest.context.entryIds.includes(entryId(1)), "the first turn is outside the latest page");
  const first = await query({ around: entryId(1), leafId: latest.leafId });
  assert.equal(first.status, 200);
  const start = await first.json();
  assert.deepEqual(start.context.entryIds, records.slice(0, 80).map(record => record.id));
  assert.equal(start.historyPage.older, null);
  assert.equal(start.historyPage.isTail, false);
  assert.ok(start.historyPage.newer);
  const following = await (await query({ newer: start.historyPage.newer })).json();
  assert.equal(following.context.entryIds[0], entryId(81));

  const focused = await query({ around: entryId(251), leafId: entryId(410) });
  assert.equal(focused.status, 200);
  const middle = await focused.json();
  const focusIndex = middle.context.entryIds.indexOf(entryId(251));
  assert.ok(focusIndex > 0);
  assert.deepEqual(middle.context.entryIds.slice(focusIndex - 1, focusIndex + 3), [250, 251, 252, 253].map(entryId));
  assert.equal(middle.historyPage.totalVisibleCount, 411);
  assert.equal(middle.historyPage.isTail, false);
  assert.ok(middle.historyPage.older && middle.historyPage.newer);
  assert.ok(middle.contextUsageSeed.tokens > 0);
  assert.ok(middle.historyPage.contextVersion.endsWith(":" + checkpoint.id));
  for (const direction of ["older", "newer"]) {
    let current = middle;
    let traversed = [];
    while (current.historyPage[direction]) {
      const res = await query({ [direction]: current.historyPage[direction] });
      assert.equal(res.status, 200);
      current = await res.json();
      assert.ok(current.context.entryIds.length > 0);
      traversed = direction === "older" ? [...current.context.entryIds, ...traversed] : [...traversed, ...current.context.entryIds];
    }
    const expected = [...records.slice(0, 200), checkpoint, ...records.slice(200)].map(record => record.id);
    const left = expected.indexOf(middle.context.entryIds[0]);
    const right = expected.indexOf(middle.context.entryIds.at(-1));
    assert.deepEqual(traversed, direction === "older" ? expected.slice(0, left) : expected.slice(right + 1));
  }
  assert.equal((await query({ around: entryId(251), leafId: entryId(410) }, focused.headers.get("etag"))).status, 304);
  const all = await (await chat.request({ view: "timeline", leafId: entryId(410) })).json();
  assert.equal(all.timeline.length, 205);
  assert.deepEqual(all.timeline.map(item => item.entryId), records.filter(record => record.message.role === "user").map(record => record.id));
});

test("bounded history and point reads share exact thinking and text positions for gateway replies", async t => {
  const { GET: payload } = await jiti.import("../app/api/sessions/[id]/entries/[entryId]/payload/route.ts");
  const { GET: thinking } = await jiti.import("../app/api/sessions/[id]/entries/[entryId]/thinking/route.ts");
  const body = "完整答案".repeat(5000);
  const inlineReason = "very long analysis ".repeat(1600);
  const sessionId = "gateway-history-layout";
  const chat = await fixture(t, sessionId, [
    entry(1, user("gateway")),
    entry(2, { ...assistant(body), reasoning_content: "top-level analysis" }),
    entry(3, assistant("<think>" + inlineReason + "</think>" + body)),
    entry(4, { ...assistant(body), content: [{ type: "thinking", thinking: "legacy raw block" }, { type: "text", text: body }] }),
  ]);
  const response = await chat.request(boundedQuery);
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.deepEqual(page.context.entryIds, [1, 2, 3, 4].map(entryId));
  for (const [offset, expectedThinking] of ["top-level analysis", inlineReason.trimEnd(), "legacy raw block"].entries()) {
    const params = { params: Promise.resolve({ id: sessionId, entryId: entryId(offset + 2) }) };
    const { content } = page.context.messages[offset + 1];
    assert.deepEqual(content.map(block => block.type), ["thinking", "text"]);
    assert.equal(content[0].deferredBlockIndex, 0);
    assert.equal(content[1].deferredTextIndex, 1);
    const messageResponse = await payload(new Request("http://local/?kind=message"), params);
    assert.equal(messageResponse.status, 200);
    assert.equal((await messageResponse.json()).message.content[content[1].deferredTextIndex].text, body);
    const reply = await payload(new Request("http://local/?kind=assistantText"), params);
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(),{texts:[{index:1,text:body}],hasTools:false});
    const thinkingResponse = await thinking(new Request("http://local/?view=normalized&blockIndex=" + content[0].deferredBlockIndex), params);
    assert.equal(thinkingResponse.status, 200);
    assert.equal((await thinkingResponse.json()).thinking, expectedThinking);
  }
  const legacyResponse = await thinking(new Request("http://local/?blockIndex=0"), {
    params: Promise.resolve({ id: sessionId, entryId: entryId(4) }),
  });
  assert.equal(legacyResponse.status, 200);
  assert.equal((await legacyResponse.json()).thinking, "legacy raw block");
});

test("bounded payloads retain card metadata and offset endpoints restore full data and vision bytes", async t => {
  const { GET: getPayload } = await jiti.import("../app/api/sessions/[id]/entries/[entryId]/payload/route.ts");
  const { GET: getMedia } = await jiti.import("../app/api/sessions/[id]/entries/[entryId]/media/route.ts");
  const { restoreDeferredUserImages } = await jiti.import("./session-index/deferred-user-image.ts");
  const { prepareHistoryMessageRetry, restoreProjectedUserMessage } = await jiti.import("./session-index/restore-user-content.ts");
  const { getVisionRetryPayload } = await jiti.import("./message-images.ts");
  const { getFileChangeInfo } = await jiti.import("./file-change.ts");
  const { commandStatus } = await jiti.import("./command-execution.ts");
  const image = Buffer.alloc(1024 * 1024 + 5, 0x68);
  const content = "full argument ".repeat(25_000);
  const output = "\u4e2d\u6587".repeat(50_000) + "\nCommand exited with code 7";
  const patch = "--- a/edit.md\n+++ b/edit.md\n@@ -1,7 +1,2 @@\n" + "-old\n".repeat(3000) + "+new\n".repeat(700);
  const call = { type: "toolCall", id: "call", name: "edit", arguments: { path: "edit.md", newText: content } };
  const result = { role: "toolResult", toolName: "edit", toolCallId: "call", isError: true,
    content: [{ type: "text", text: output }], details: { path: "edit.md", diff: patch, changeKind: "updated" } };
  const chat = await fixture(t, "bounded-payloads", [
    entry(1, user([{ type: "text", text: "check vision" }, { type: "image", data: image.toString("base64"), mimeType: "image/png" }], "vision-receipt")),
    entry(2, { ...assistant(""), content: [call] }),
    entry(3, result),
    entry(4, assistant("end")),
  ]);
  const res = await chat.request(boundedQuery);
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.ok(Buffer.byteLength(body) < 24 * 1024);
  const page = JSON.parse(body);
  assert.deepEqual(page.context.entryIds, [entryId(1), entryId(2), entryId(3), entryId(4)]);
  const [prompt, response, resultPreview] = page.context.messages;
  const block = response.content[0];
  assert.equal(block.deferredInput, true);
  assert.equal(block.input.path, "edit.md");
  assert.equal(resultPreview.deferredPayload, true);
  assert.ok(resultPreview.content[0].text.endsWith("Command exited with code 7"));
  assert.equal(resultPreview.details.exitCode, 7);
  assert.equal(resultPreview.details.diff, undefined);
  const previewStats = getFileChangeInfo(block, resultPreview);
  assert.deepEqual([previewStats.added, previewStats.removed, previewStats.kind], [700, 3000, "updated"]);
  assert.equal(commandStatus(resultPreview), commandStatus(result));

  const point = (id, kind) => getPayload(new Request("http://local/?kind=" + kind + "&toolCallId=call"), {
    params: Promise.resolve({ id: "bounded-payloads", entryId: entryId(id) }),
  });
  const restoredCall = (await (await point(2, "toolCall")).json()).block;
  const restoredResult = (await (await point(3, "toolResult")).json()).result;
  assert.equal(restoredCall.input.newText, content);
  assert.equal(restoredResult.details.diff, patch);
  assert.equal(restoredResult.content[0].text, output);

  assert.equal(prompt.content[1].deferredImage, true);
  assert.equal(prompt.content[1].source.type, "url");
  const load = async path => {
    const res = await getMedia(new Request("http://local" + path), { params: Promise.resolve({ id: "bounded-payloads", entryId: entryId(1) }) });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    return res;
  };
  const recovered = await restoreDeferredUserImages(prompt, "bounded-payloads", entryId(1), undefined, load);
  const retry = getVisionRetryPayload([recovered]);
  assert.equal(retry.message, "check vision");
  assert.deepEqual(Buffer.from(retry.images[0].data, "base64"), image);
  assert.equal(recovered.clientPromptId, "vision-receipt", "edit hydration keeps the original message identity");
  const originalFetch = globalThis.fetch;
  let imageReads = 0;
  globalThis.fetch = async path => { imageReads++; return load(path); };
  try {
    const retryWithImage = await prepareHistoryMessageRetry(prompt, "bounded-payloads", entryId(1));
    assert.deepEqual(Buffer.from(retryWithImage.images[0].data, "base64"), image);
    const editOriginal = await restoreProjectedUserMessage(prompt, "bounded-payloads", entryId(1));
    assert.equal(editOriginal.clientPromptId, "vision-receipt");
    assert.equal(editOriginal.content[0].text, "check vision");
    assert.deepEqual(Buffer.from(editOriginal.content[1].source.data, "base64"), image);
    assert.deepEqual(await prepareHistoryMessageRetry(prompt, "bounded-payloads", entryId(1), true), { message: "check vision" });
    assert.equal(imageReads, 2, "retry without images must leave the attachment deferred");
  } finally { globalThis.fetch = originalFetch; }
});

test("SDK-compatible legacy history remains visible without rewriting indexed version 2 records", async t => {
  const legacy = await fixture(t, "legacy-custom-role", [
    entry(1, user("legacy question")),
    entry(2, { role: "hookMessage", content: "retained legacy custom message", customType: "fixture", display: true }),
  ], 2);
  const source = await readFile(legacy.path, "utf8");
  const response = await legacy.request(boundedQuery);
  assert.equal(response.status, 200);
  const page = (await response.json()).context;
  assert.deepEqual(page.entryIds, [entryId(1), entryId(2)]);
  assert.equal(page.messages[1].role, "custom");
  assert.equal(page.messages[1].content, "retained legacy custom message");
  assert.equal(await readFile(legacy.path, "utf8"), source);
});

test("bounded SDK fallback can render a decoded tree even when its header is not indexable", async t => {
  const chat = await fixture(t, "unsupported-headers", [entry(1, user("fixture")), entry(2, assistant("retained"))], 4);
  const source = await readFile(chat.path, "utf8");
  const response = await chat.request(boundedQuery);
  assert.equal(response.status, 200);
  const page = await response.json();
  assert.deepEqual(page.context.entryIds, [entryId(1), entryId(2)]);
  assert.equal(await readFile(chat.path, "utf8"), source);
});

test("running chat uses a bounded snapshot of the live manager, including entries ahead of disk", async t => {
  const records = Array.from({ length: 218 }, (_, i) => entry(i + 1, i % 2 ? assistant("answer") : user("question " + (i + 1))));
  const chat = await fixture(t, "live-page", records.slice(0, 60));
  const old = globalThis.__piSessions;
  t.after(() => { globalThis.__piSessions = old; });
  let copied = 0;
  const live = { getEntries: () => { copied++; return records.slice(); }, getEntryCount: () => records.length,
    getLeafId: () => records.at(-1).id, getLeafEntry: () => records.at(-1), getHeader: () => chat.header };
  globalThis.__piSessions = new Map([["live-page", { isAlive: () => true, isRunning: () => true,
    sessionFile: chat.path, inner: { sessionManager: live } }]]);
  const res = await chat.request(boundedQuery);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const page = await res.json();
  assert.equal(page.historyPage.isTail, true);
  assert.equal(page.historyPage.totalVisibleCount, 218);
  assert.deepEqual(page.context.entryIds, records.slice(-80).map(record => record.id));
  assert.equal(copied, 1);
  const older = await (await chat.request({ ...boundedQuery, older: page.historyPage.older })).json();
  assert.equal(older.context.entryIds.at(-1), entryId(138));
  assert.equal(copied, 1, "older pages reuse the live metadata snapshot");
  const fitted = await (await chat.request({...boundedQuery,fitBranch:"1"})).json();
  assert.deepEqual(fitted.context.entryIds, records.map(record=>record.id));
  assert.equal(fitted.historyPage.older,null);
  assert.equal(fitted.historyPage.contextVersion,page.historyPage.contextVersion);
  assert.equal(copied,1,"fitting a live branch reuses the existing index");
  const anchored = await (await chat.request({ ...boundedQuery, around: records[0].id, leafId: page.leafId })).json();
  assert.deepEqual(anchored.context.entryIds, records.slice(0, 80).map(record => record.id));
  assert.equal(anchored.historyPage.contextVersion, page.historyPage.contextVersion);
  assert.equal(copied, 1, "an anchored page also reuses the live metadata snapshot");
  const added = entry(219, user("unflushed"));
  records.push(added);
  const next = await (await chat.request(boundedQuery)).json();
  assert.equal(next.context.entryIds.at(-1), added.id);
  assert.equal(next.historyPage.contextVersion, page.historyPage.contextVersion);
});
