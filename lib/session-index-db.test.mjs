import assert from "node:assert/strict";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";
import { setImmediate as nextTurn, setTimeout as wait } from "node:timers/promises";
import { closeSessionIndexes, pathIdentity, SessionIndexDatabase } from "./read-runtime/session-index-db.mjs";
import { readBytes, sessionFileStat } from "./read-runtime/session-index-file.mjs";
import { readHistory } from "./read-runtime/session-history.mjs";
import { readCatalog, readCatalogSnapshot } from "./read-runtime/session-catalog.mjs";

const timestamp = "2026-01-01T00:00:00.000Z";
const lines = entries => entries.map(entry => JSON.stringify(entry)).join("\n") + "\n";
const message = (id, parentId, role, content, extra = {}) => ({
  type: "message", id, parentId, timestamp, message: { role, content, ...extra },
});
const note = (type, id, parentId, extra = {}) => ({ type, id, parentId, timestamp, ...extra });
const check = () => {};
const roots = [];

afterEach(() => {
  closeSessionIndexes();
  for (const root of roots.splice(0)) {
    assert.equal(dirname(root), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(entries = []) {
  const root = mkdtempSync(join(tmpdir(), "piora-session-sqlite-"));
  roots.push(root);
  const sessionsRoot = join(root, "sessions");
  const dir = join(sessionsRoot, "project");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "conversation.jsonl");
  const header = { type: "session", version: 3, id: "fixture", cwd: root, timestamp };
  writeFileSync(path, lines([header, ...entries]));
  const index = { dbPath: join(root, "piora", "session-index.sqlite"), sessionsRoot };
  const identity = pathIdentity(path, sessionsRoot);
  return {
    path, header, index, identity,
    read: (operation, data, override) => readHistory(operation, { path, index: override ?? index, ...data }, check),
  };
}

function indexed(db, chat, options) {
  const fd = openSync(chat.path, "r");
  try { return db.ensureIndexed(fd, chat.path, sessionFileStat(fd), chat.identity, check, options); }
  finally { closeSync(fd); }
}

async function waitForRow(database, key, matches) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const row = database.getSession(key);
    if (row && matches(row)) return row;
    assert.ok(Date.now() < deadline, "the deferred SQLite revision must become durable");
    await wait(10);
  }
}

test("cached previews clipped inside a skill block are refreshed from the original session", () => {
  const input = '<skill name="report" location="/report/SKILL.md">\nReferences are relative to /report.\n\n'
    + "x".repeat(6000) + "\n</skill>\n\n整理今天的运行记录";
  const chat = fixture([message("one", null, "user", input)]);
  const initial = new SessionIndexDatabase(chat.index.dbPath);
  try { indexed(initial, chat); } finally { initial.close(); }
  const old = new DatabaseSync(chat.index.dbPath);
  try {
    old.exec("UPDATE meta SET value='2' WHERE key='schema_version'");
    old.prepare("UPDATE sessions SET first_message_preview=?").run(input.slice(0, 240));
    old.prepare("UPDATE session_entries SET user_preview=?").run(input.slice(0, 120));
  } finally { old.close(); }
  const current = new SessionIndexDatabase(chat.index.dbPath);
  try {
    const snapshot = indexed(current, chat);
    assert.equal(snapshot.row.first_message_preview, "/skill:report 整理今天的运行记录");
    assert.equal(snapshot.get("one").user_preview, "/skill:report 整理今天的运行记录");
    assert.equal(JSON.parse(readFileSync(chat.path, "utf8").trim().split("\n")[1]).message.content, input);
  } finally { current.close(); }
});

test("activity preview follows the selected branch and excludes tools and thinking", () => {
  const chat = fixture([
    message("start", null, "user", "开始检查"),
    message("left", "start", "assistant", [{ type: "thinking", thinking: "provider-private" }, { type: "text", text: "第一分支\n完成" }]),
    message("right", "start", "assistant", [{ type: "text", text: "第二分支" }]),
    message("tool", "right", "toolResult", [{ type: "text", text: "raw-local-tool-output" }]),
    message("thinking", "tool", "assistant", [{ type: "thinking", thinking: "private-thought" }]),
  ]);
  assert.deepEqual(chat.read("sessionActivityPreview"), { text: "第二分支" });
  assert.deepEqual(chat.read("sessionActivityPreview", { leafId: "left" }), { text: "第一分支 完成" });
  assert.deepEqual(chat.read("sessionActivityPreview", { leafId: "missing" }), { stale: true });
});

test("cold scan, persistent zero-read hit, UTF-8 offsets and constant-size append anchors", () => {
  const entries = Array.from({ length: 96 }, (_, i) => message("msg-" + i, i ? "msg-" + (i - 1) : null,
    i % 2 ? "assistant" : "user", "会话🙂".repeat(640) + "private-full-content-" + i));
  const chat = fixture(entries);
  const readCalls = [];
  const read = (fd, offset, length) => {
    readCalls.push({ offset, length });
    return readBytes(fd, offset, length);
  };
  let old;
  const builder = new SessionIndexDatabase(chat.index.dbPath);
  try {
    const initial = indexed(builder, chat, { captureTail: true, read });
    old = initial.row;
    assert.equal(old.path_key, "r:project/conversation.jsonl");
    assert.equal(old.indexed_byte_offset, readFileSync(chat.path).length);
    assert.equal(old.first_message_preview.length, 240);
    assert.ok(initial.coldEntries.size > 1 && initial.coldEntries.size < entries.length);
    const last = initial.get("msg-95");
    const actual = readFileSync(chat.path).subarray(last.byte_offset, last.byte_offset + last.byte_length);
    assert.deepEqual(JSON.parse(actual), entries.at(-1));
    assert.equal(readCalls.reduce((sum, call) => sum + call.length, 0), old.file_size, "cold path scans each source byte once");
  } finally { builder.close(); }

  const database = new SessionIndexDatabase(chat.index.dbPath);
  try {
    readCalls.length = 0;
    assert.equal(indexed(database, chat, { read }).row.generation, old.generation);
    assert.deepEqual(readCalls, []);
    const update = lines([message("appended", "msg-95", "user", "new prompt", { clientPromptId: "receipt" })]);
    appendFileSync(chat.path, update);
    const added = indexed(database, chat, { read });
    assert.equal(added.row.generation, old.generation);
    assert.equal(added.get("appended").byte_offset, old.file_size);
    assert.equal(added.hasReceipt("receipt"), true);
    assert.deepEqual(readCalls, [
      { offset: 0, length: 4096 },
      { offset: old.file_size - 4096, length: 4096 },
      { offset: old.file_size, length: Buffer.byteLength(update) },
    ]);
    const raw = new DatabaseSync(chat.index.dbPath, { readOnly: true });
    try {
      assert.equal(raw.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
      assert.equal(raw.prepare("SELECT user_preview AS value FROM session_entries WHERE entry_id='msg-0'").get().value.length, 120);
      assert.equal(raw.prepare("SELECT MAX(length(user_preview)) AS value FROM session_entries").get().value, 90);
      assert.equal(raw.prepare("SELECT COUNT(*) AS value FROM session_entries").get().value, entries.length + 1);
      assert.doesNotMatch(readFileSync(chat.index.dbPath + "-wal").toString(), /private-full-content/);
    } finally { raw.close(); }
  } finally { database.close(); }
});

test("a half-written line advances only after its newline and a rewrite or replacement changes generation", () => {
  const chat = fixture([message("one", null, "user", "first")]);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  try {
    const before = indexed(database, chat).row;
    const next = message("two", "one", "user", "half line");
    appendFileSync(chat.path, JSON.stringify(next));
    const partial = indexed(database, chat);
    assert.equal(partial.row.indexed_byte_offset, before.indexed_byte_offset);
    assert.equal(partial.row.generation, before.generation);
    assert.equal(partial.get("two"), undefined);
    appendFileSync(chat.path, "\n");
    const complete = indexed(database, chat);
    assert.equal(complete.row.indexed_byte_offset, complete.row.file_size);
    assert.ok(complete.get("two"));
    writeFileSync(chat.path, lines([chat.header, message("one", null, "user", "rewritten"), next, message("three", "two", "user", "extra")]));
    const rewrite = indexed(database, chat);
    assert.notEqual(rewrite.row.generation, complete.row.generation);
    assert.equal(rewrite.get("one").user_preview, "rewritten");
    writeFileSync(chat.path + ".new", lines([chat.header, message("replacement", null, "user", "new inode")]));
    renameSync(chat.path + ".new", chat.path);
    const replacement = indexed(database, chat);
    assert.notEqual(replacement.row.generation, rewrite.row.generation);
    assert.equal(replacement.get("one"), undefined);
    assert.ok(replacement.get("replacement"));
    appendFileSync(chat.path, lines([message("uncommitted", "replacement", "user", "race")]));
    const fd = openSync(chat.path, "r");
    try {
      const beforeRace = sessionFileStat(fd);
      let mutated = false;
      const result = database.ensureIndexed(fd, chat.path, beforeRace, chat.identity, () => {
        if (!mutated) { mutated = true; appendFileSync(chat.path, " "); }
      });
      assert.equal(result, null);
      assert.equal(database.getSession(chat.identity.pathKey).indexed_byte_offset, replacement.row.indexed_byte_offset);
    } finally { closeSync(fd); }
  } finally { database.close(); }
});

test("an interactive read reuses a cold scan and a captured append while a WAL writer holds the lock", () => {
  const entries = Array.from({ length: 25 }, (_, i) => message("e" + i, i ? "e" + (i - 1) : null,
    "user", "c".repeat(1_000), { clientPromptId: "receipt-" + i }));
  const chat = fixture(entries);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  const writer = new DatabaseSync(chat.index.dbPath);
  const calls = [];
  const read = (fd, offset, length) => { calls.push({ offset, length }); return readBytes(fd, offset, length); };
  try {
    writer.exec("BEGIN IMMEDIATE");
    try {
      const snapshot = indexed(database, chat, { read, waitForWriter: false, captureTail: true });
      assert.equal(snapshot.get("e24").entry_id, "e24");
      assert.equal(snapshot.hasReceipt("receipt-17"), true);
      assert.equal(snapshot.row.indexed_byte_offset, readFileSync(chat.path).length);
      assert.equal(calls.reduce((sum, item) => sum + item.length, 0), snapshot.row.file_size);
      assert.equal(database.getSession(chat.identity.pathKey), undefined);
    } finally { writer.exec("ROLLBACK"); }
    const prior = indexed(database, chat).row;
    const append = lines([message("late", "e24", "user", "append", { clientPromptId: "late-receipt" })]);
    appendFileSync(chat.path, append);
    calls.length = 0;
    writer.exec("BEGIN IMMEDIATE");
    try {
      const snapshot = indexed(database, chat, { read, waitForWriter: false });
      try {
        assert.equal(snapshot.get("late").parent_id, "e24");
        assert.ok(snapshot.get("e0"));
        assert.deepEqual(snapshot.receiptIds(), [...entries.map(entry => entry.message.clientPromptId), "late-receipt"]);
        assert.deepEqual(calls, [
          { offset: 0, length: 4096 }, { offset: prior.file_size - 4096, length: 4096 },
          { offset: prior.file_size, length: Buffer.byteLength(append) },
        ]);
        assert.equal(database.getSession(chat.identity.pathKey).indexed_byte_offset, prior.indexed_byte_offset);
      } finally { snapshot.release(); }
    } finally { writer.exec("ROLLBACK"); }
    assert.equal(indexed(database, chat).get("late").parent_id, "e24");
  } finally { writer.close(); database.close(); }
});

test("a cold large page and its next lookups work before SQLite commits the page's snapshot", async () => {
  const messages = Array.from({ length: 512 }, (_, index) => message("m" + index, index ? "m" + (index - 1) : null,
    index % 2 ? "assistant" : "user", "text ".repeat(100), { clientPromptId: "prompt-" + index }));
  const entries = [...messages, note("compaction", "compact", "m511", { summary: "brief", firstKeptEntryId: "m499" }),
    message("latest", "compact", "user", "latest prompt", { clientPromptId: "latest-prompt" })];
  const chat = fixture(entries);
  const page = { turns: 40, bytes: 256 * 1024, deferPayloads: true, includeCompacted: true, timeline: "page" };
  const observer = new SessionIndexDatabase(chat.index.dbPath);
  const lock = new DatabaseSync(chat.index.dbPath);
  try {
    const tail = chat.read("sessionPage", page);
    assert.equal(tail.entries.at(-1).id, "latest");
    assert.equal(tail.totalVisibleCount, 514);
    assert.equal(observer.getSession(chat.identity.pathKey), undefined, "return the first page before inserting its rows");
    lock.exec("BEGIN IMMEDIATE");
    try {
      const older = { ...page, before: tail.before, generation: tail.generation };
      assert.ok(tail.before);
      assert.deepEqual(chat.read("sessionPage", older), chat.read("sessionPage", older, { mode: "memory" }));
      assert.deepEqual(chat.read("sessionReceipts", { ids: ["latest-prompt", "missing"], anchors: ["latest"], includeCompacted: true }),
        { ids: ["latest-prompt"], activeAnchorIds: ["latest"] });
      assert.deepEqual(chat.read("sessionPayload", { entryId: "m12" }).entry, messages[12]);
      await wait(45);
      assert.equal(observer.getSession(chat.identity.pathKey), undefined, "the active revision is never partially visible");
    } finally { lock.exec("ROLLBACK"); }
    const durable = await waitForRow(observer, chat.identity.pathKey, row => row.leaf_entry_id === "latest");
    assert.equal(durable.generation, tail.generation);
    closeSessionIndexes();
    assert.deepEqual(chat.read("sessionPage", page), tail);
  } finally { lock.close(); observer.close(); }
});

test("appending before a cold index is committed reuses the already scanned prefix", async () => {
  const entries = Array.from({ length: 512 }, (_, index) => message("m" + index, index ? "m" + (index - 1) : null,
    "user", "content ".repeat(30)));
  const chat = fixture(entries);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  const lock = new DatabaseSync(chat.index.dbPath);
  const completions = [];
  const onDurable = path => completions.push(path);
  try {
    const cold = indexed(database, chat, { deferColdWrite: true, waitForWriter: false, onDurable });
    assert.equal(cold.uncommitted, true);
    assert.deepEqual(completions, []);
    lock.exec("BEGIN IMMEDIATE");
    try {
      const update = lines([message("latest", "m511", "user", "updated", { clientPromptId: "tail-prompt" })]);
      appendFileSync(chat.path, update);
      const reads = [];
      const next = indexed(database, chat, { waitForWriter: false, onDurable, read(fd, offset, length) {
        reads.push({ offset, length });
        return readBytes(fd, offset, length);
      } });
      assert.equal(next.row.generation, cold.row.generation);
      assert.equal(next.get("latest").parent_id, "m511");
      assert.equal(next.hasReceipt("tail-prompt"), true);
      assert.deepEqual(reads, [
        { offset: 0, length: 4096 },
        { offset: cold.row.file_size - 4096, length: 4096 },
        { offset: cold.row.file_size, length: Buffer.byteLength(update) },
      ]);
    } finally { lock.exec("ROLLBACK"); }
    const durable = await waitForRow(database, chat.identity.pathKey, row => row.leaf_entry_id === "latest");
    assert.equal(durable.next_seq, 513);
    assert.equal(durable.indexed_byte_offset, readFileSync(chat.path).length);
    assert.deepEqual(completions, [chat.index.dbPath]);
  } finally { lock.close(); database.close(); }
});

test("closing or replacing a staged cold scan cannot publish obsolete offsets", async () => {
  const entries = Array.from({ length: 350 }, (_, index) => message("m" + index, index ? "m" + (index - 1) : null, "user", "cold"));
  const chat = fixture(entries);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  const observer = new SessionIndexDatabase(chat.index.dbPath);
  try {
    try {
      const first = indexed(database, chat, { deferColdWrite: true });
      assert.equal(first.uncommitted, true);
      await nextTurn();
      assert.equal(observer.getSession(chat.identity.pathKey), undefined, "a partial transaction must not replace the visible index");
      writeFileSync(chat.path, lines([chat.header, message("replaced", null, "user", "current file")]));
      const replacement = indexed(database, chat, { deferColdWrite: true, waitForWriter: false });
      assert.notEqual(replacement.row.generation, first.row.generation);
      assert.equal(replacement.get("m0"), undefined);
      assert.equal(replacement.get("replaced").user_preview, "current file");
    } finally { database.close(); }
    await wait(45);
    assert.equal(observer.getSession(chat.identity.pathKey).leaf_entry_id, "replaced");
  } finally { observer.close(); }
});

test("a complete EOF record is readable without committing it, and repeated reads leave the database alone", () => {
  const chat = fixture([message("one", null, "user", "first")]);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  try {
    const prior = indexed(database, chat).row;
    const eof = message("two", "one", "user", "valid EOF", { clientPromptId: "eof-receipt" });
    const serialized = JSON.stringify(eof);
    appendFileSync(chat.path, serialized.slice(0, -2));
    assert.deepEqual(chat.read("sessionPage", { turns: 40, bytes: 256 * 1024 }).entries.map(entry => entry.id), ["one"]);
    appendFileSync(chat.path, serialized.slice(-2));
    assert.deepEqual(chat.read("sessionPage", { turns: 40, bytes: 256 * 1024 }).entries.map(entry => entry.id), ["one", "two"]);
    assert.deepEqual(chat.read("sessionPayload", { entryId: "two" }).entry, eof);
    assert.deepEqual(chat.read("sessionReceipts", { ids: ["eof-receipt"], anchors: ["two"], includeCompacted: true }),
      { ids: ["eof-receipt"], activeAnchorIds: ["two"] });
    const observer = new DatabaseSync(chat.index.dbPath, { readOnly: true });
    try {
      const version = observer.prepare("PRAGMA data_version").get().data_version;
      assert.equal(indexed(database, chat, { read: () => assert.fail("the same EOF revision must not rescan the source") }).get("two"), undefined);
      assert.equal(database.getSession(chat.identity.pathKey).indexed_byte_offset, prior.indexed_byte_offset);
      assert.equal(observer.prepare("PRAGMA data_version").get().data_version, version);
    } finally { observer.close(); }
    assert.equal(readFileSync(chat.path, "utf8").endsWith(serialized), true);
    appendFileSync(chat.path, "\n");
    assert.equal(indexed(database, chat).get("two").byte_offset, prior.indexed_byte_offset);
  } finally { database.close(); }
});

test("the derived SQLite store is rebuilt after deletion, version changes and corruption; an inaccessible store falls back", () => {
  const chat = fixture([message("one", null, "user", "visible")]);
  const page = () => chat.read("sessionPage", { turns: 40, bytes: 256 * 1024 });
  assert.deepEqual(page().entries.map(entry => entry.id), ["one"]);
  closeSessionIndexes();
  rmSync(chat.index.dbPath);
  assert.deepEqual(page().entries.map(entry => entry.id), ["one"]);
  closeSessionIndexes();
  const old = new DatabaseSync(chat.index.dbPath);
  old.exec("UPDATE meta SET value='0' WHERE key='schema_version'");
  old.close();
  assert.deepEqual(page().entries.map(entry => entry.id), ["one"]);
  closeSessionIndexes();
  const bad = "this is not a SQLite database";
  writeFileSync(chat.index.dbPath, bad);
  assert.deepEqual(page().entries.map(entry => entry.id), ["one"]);
  const directory = dirname(chat.index.dbPath);
  const quarantined = readdirSync(directory).find(name => name.includes(".corrupt.") && !/-wal$|-shm$/.test(name));
  assert.equal(readFileSync(join(directory, quarantined), "utf8"), bad);
  const reopened = new DatabaseSync(chat.index.dbPath, { readOnly: true });
  try { assert.equal(reopened.prepare("SELECT COUNT(*) AS value FROM session_entries").get().value, 1); }
  finally { reopened.close(); }
  assert.deepEqual(chat.read("sessionPage", { turns: 40, bytes: 256 * 1024 }, { ...chat.index, dbPath: chat.path + "/unwritable.sqlite" }).entries.map(entry => entry.id), ["one"]);
});

test("SQLite and fallback agree on side boundaries, compacted history, branch notices and deleted receipts", () => {
  const chat = fixture([
    message("parent", null, "user", "parent"),
    note("custom_message", "side", "parent", { customType: "piora-side-boundary", content: "hidden" }),
    message("old", "side", "user", "old", { clientPromptId: "old-receipt" }),
    message("reply", "old", "assistant", "old reply", { provider: "fixture", model: "first" }),
    message("kept", "reply", "user", "kept"),
    note("compaction", "compact", "kept", { summary: "summary", firstKeptEntryId: "kept", tokensBefore: 200 }),
    note("model_change", "switch", "compact", { provider: "fixture", modelId: "second" }),
    note("custom", "deleted", "switch", { customType: "piora-deleted-message", data: { deletedUser: true, clientPromptId: "deleted-receipt" } }),
    message("end", "deleted", "assistant", "answer", { provider: "fixture", model: "second", usage: { totalTokens: 300 } }),
    message("branch", "reply", "user", "other branch"),
  ]);
  for (const includeCompacted of [true, false]) {
    const options = { leafId: "end", includeCompacted, timeline: "all", turns: 40, bytes: 256 * 1024 };
    const durable = chat.read("sessionPage", options);
    assert.deepEqual(durable, chat.read("sessionPage", options, { ...chat.index, mode: "memory" }));
    assert.deepEqual(durable.entries.map(entry => entry.id),
      includeCompacted ? ["old", "reply", "kept", "compact", "deleted", "end"] : ["compact", "kept", "deleted", "end"]);
    assert.deepEqual(durable.timeline.map(entry => entry.entryId), ["old", "kept"]);
    assert.equal(durable.modelChanges[0].afterEntryId, includeCompacted ? "compact" : "kept");
    assert.deepEqual(durable.contextUsageSeed, { tokens: 300, source: "usage" });
    assert.deepEqual(chat.read("sessionReceipts", { leafId: "end", includeCompacted, ids: ["old-receipt", "deleted-receipt"], anchors: ["parent", "old", "kept", "branch"] }), {
      ids: ["old-receipt", "deleted-receipt"], activeAnchorIds: includeCompacted ? ["kept", "old"] : ["kept"],
    });
  }
  assert.deepEqual(chat.read("sessionTimeline", { leafId: "branch" }).timeline.map(entry => entry.entryId), ["old", "branch"]);
});

test("an empty agent catalog does not create or hold open an unused SQLite file", () => {
  const agent = mkdtempSync(join(tmpdir(), "piora-empty-catalog-"));
  roots.push(agent);
  const root = join(agent, "sessions");
  const dbPath = join(agent, "piora", "session-index.sqlite");
  const index = { dbPath, sessionsRoot: root };
  assert.deepEqual(readCatalogSnapshot({ root, index }, check), { unavailable: true });
  assert.equal(existsSync(dbPath), false);
  assert.deepEqual(readCatalog({ root, index }, check), { entries: [] });
  mkdirSync(join(root, "empty"), { recursive: true });
  assert.deepEqual(readCatalog({ root, index }, check), { entries: [] });
  assert.equal(existsSync(dbPath), false);
});

test("a restarted catalog reuses durable entries and removes deleted sessions", () => {
  const chat = fixture([message("one", null, "user", "a".repeat(500))]);
  const list = () => readCatalog({ root: chat.index.sessionsRoot, index: chat.index }, check).entries;
  const first = list();
  assert.equal(first.length, 1);
  assert.equal(first[0].firstMessage.length, 240);
  closeSessionIndexes();
  assert.deepEqual(list(), first);
  rmSync(chat.path);
  assert.deepEqual(list(), []);
  const database = new SessionIndexDatabase(chat.index.dbPath);
  try { assert.equal(database.getSession(chat.identity.pathKey), undefined); }
  finally { database.close(); }
});
