import assert from "node:assert/strict";
import { appendFile, copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";
import { buildEntriesFromFiles, filterFileEntries } from "../lib/read-runtime/file-ranking.mjs";

const root = await mkdtemp(join(tmpdir(), "piora-local-read-benchmark-"));
assert.equal(dirname(root), resolve(tmpdir()));
process.env.PI_CODING_AGENT_DIR = join(root, "agent");
process.env.PIORA_SESSION_CONTROL_ROOT = join(root, "control");
process.env.PIORA_SESSION_INDEX_DB = join(root, "agent", "piora", "session-index.sqlite");
delete process.env.PIORA_SESSION_INDEX_MODE;
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const { GET } = await jiti.import("../app/api/sessions/[id]/route.ts");
const { GET: readSubmissions } = await jiti.import("../app/api/sessions/[id]/submissions/route.ts");
const { cacheSessionPath } = await jiti.import("../lib/session-reader.ts");
const { SessionControlStore } = await jiti.import("../lib/session-control-store.ts");
const { HISTORY_PAGE_BYTES } = await jiti.import("../lib/session-read-repository.ts");
const { SessionCatalogIndex } = await jiti.import("../lib/session-catalog-index.ts");
const { closeReadWorkers } = await jiti.import("../lib/read-worker.ts");
const { sessionResponseCache } = await jiti.import("../lib/session-index/history-response.ts");
const { chatHistoryUrl } = await jiti.import("../lib/chat-history-client.ts");
const store = new SessionControlStore();
const report = { node: process.version, platform: process.platform, sessions: [], fileSearch: [], catalog: {} };

const rounded = value => Number(value.toFixed(2));
const percentile = (samples, ratio) => rounded(samples.slice().sort((left, right) => left - right)[Math.ceil(samples.length * ratio) - 1]);
const serialized = values => values.map(value => JSON.stringify(value)).join("\n") + "\n";
const timestamp = "2026-01-01T00:00:00.000Z";

async function timed(operation) {
  const started = performance.now();
  const result = await operation();
  return { result, ms: performance.now() - started };
}

const entryId = number => number.toString(16).padStart(8, "0");

function messageEntry(index, content) {
  return {
    type: "message", id: entryId(index + 1), parentId: index ? entryId(index) : null, timestamp,
    message: index % 2 ? { role: "assistant", content: [{ type: "text", text: content }],
      stopReason: "stop", model: "fixture", provider: "fixture" } : { role: "user", content },
  };
}

async function writeSession(id, count, textLength) {
  const file = join(root, id + ".jsonl");
  const content = "a".repeat(textLength);
  const entries = Array.from({ length: count }, (_, index) => messageEntry(index, content));
  await writeFile(file, serialized([{ type: "session", version: 3, id, cwd: root, timestamp }, ...entries]));
  cacheSessionPath(id, file);
  return { id, file };
}

function request(id, path, etag) {
  return GET(new Request("http://local" + path, { headers: etag ? { "if-none-match": etag } : {} }), {
    params: Promise.resolve({ id }),
  });
}

async function waitForDurableTail(id) {
  const database = new DatabaseSync(process.env.PIORA_SESSION_INDEX_DB, { readOnly: true });
  try {
    const durable = database.prepare("SELECT 1 FROM sessions WHERE session_id=? AND indexed_byte_offset=file_size");
    const deadline = performance.now() + 15_000;
    while (!durable.get(id)) {
      assert.ok(performance.now() < deadline, "the cold index must become durable after returning the page");
      await delay(5);
    }
  } finally { database.close(); }
}

async function readTail(id, count, samples) {
  const get = (etag) => request(id, chatHistoryUrl(id), etag);
  sessionResponseCache().clear();
  const timer = timed(() => delay(0));
  const start = performance.now();
  const cold = await timed(() => get());
  const eventLoopDelay = (await timer).ms;
  assert.equal(cold.result.status, 200);
  const etag = cold.result.headers.get("etag");
  assert.ok(etag);
  const text = await cold.result.text();
  assert.ok(Buffer.byteLength(text) < HISTORY_PAGE_BYTES, "chat payload must stay below 256 KiB");
  const { context, historyPage } = JSON.parse(text);
  assert.equal(context.entryIds.at(-1), entryId(count));
  assert.equal(historyPage.totalVisibleCount, count);
  assert.equal(historyPage.isTail, true);
  assert.ok(context.entryIds.length <= 80);
  await waitForDurableTail(id);
  const durableIndexMs = rounded(performance.now() - start);
  await closeReadWorkers();
  const cached = [], indexed = [], revalidated = [];
  for (let index = 0; index < samples; index++) {
    const hit = await timed(() => get());
    cached.push(hit.ms);
    assert.equal(hit.result.status, 200);
    await hit.result.arrayBuffer();
    const notModified = await timed(() => get(etag));
    assert.equal(notModified.result.status, 304);
    revalidated.push(notModified.ms);
    sessionResponseCache().clear();
    const query = await timed(() => get());
    indexed.push(query.ms);
    assert.equal(query.result.status, 200);
    await query.result.arrayBuffer();
  }
  return {
    pageBytes: Buffer.byteLength(text), pageColdMs: rounded(cold.ms), durableIndexMs, coldTimerMs: rounded(eventLoopDelay),
    pageP50: percentile(cached, 0.5), pageP95: percentile(cached, 0.95),
    sqliteP50: percentile(indexed, 0.5), sqliteP95: percentile(indexed, 0.95),
    revalidateP50: percentile(revalidated, 0.5), revalidateP95: percentile(revalidated, 0.95),
  };
}

async function benchmarkLargeTail() {
  const messages = 30_000;
  const { id, file } = await writeSession("benchmark-50m", messages, 1600);
  const trials = 11;
  const prefetchIds = Array.from({ length: trials }, (_, index) => "benchmark-prefetch-" + index);
  for (const prefetchId of prefetchIds) {
    const alias = join(root, prefetchId + ".jsonl");
    // Distinct paths are cold to the index even on filesystems that support hard links.
    await link(file, alias).catch(() => copyFile(file, alias));
    cacheSessionPath(prefetchId, alias);
  }
  const fileBytes = (await stat(file)).size;
  assert.ok(fileBytes >= 49_000_000 && fileBytes < 57_000_000);
  const tail = await readTail(id, messages, 200);
  const appended = messageEntry(messages, "appended after indexing");
  await appendFile(file, serialized([appended]));
  const refresh = await timed(() => request(id, chatHistoryUrl(id)));
  assert.equal(refresh.result.status, 200);
  const fresh = await refresh.result.json();
  assert.equal(fresh.context.entryIds.at(-1), appended.id);
  assert.equal(fresh.historyPage.totalVisibleCount, messages + 1);

  const clicks = [];
  let overlapping = 0;
  for (const prefetchId of prefetchIds) {
    let finished = false;
    const prefetch = request(prefetchId, chatHistoryUrl(prefetchId, { priority: "prefetch" })).finally(() => { finished = true; });
    await delay(8);
    sessionResponseCache().clear();
    const click = await timed(() => request(id, chatHistoryUrl(id)));
    if (!finished) overlapping++;
    assert.equal(click.result.status, 200);
    assert.equal((await click.result.json()).context.entryIds.at(-1), appended.id);
    clicks.push(click.ms);
    const hovered = await prefetch;
    assert.equal(hovered.status, 200);
    await hovered.arrayBuffer();
  }
  assert.ok(overlapping >= trials - 1, "foreground samples must run while the cold prefetch is pending");
  return { messages, fileBytes, warmSamples: 200, ...tail, appendMs: rounded(refresh.ms),
    concurrentPrefetch: { trials, overlapping, clickP50: percentile(clicks, 0.5), clickP95: percentile(clicks, 0.95) } };
}

try {
  // Preserve the original data and full/transcript requests for comparison.
  for (const size of [1000, 10_000, 30_000]) {
    const { id } = await writeSession("benchmark-" + size, size, 1024);
    const get = (view, etag) => request(id, "/api/sessions/" + id + "?deferThinking=1&deferMedia=1" + (view ? "&view=" + view : ""), etag);
    const fullTimer = timed(() => new Promise(resolveTimer => setTimeout(resolveTimer, 0)));
    const readFull = await timed(() => get());
    const fullTimerMs = (await fullTimer).ms;
    assert.equal(readFull.result.status, 200);
    const raw = await readFull.result.arrayBuffer();
    const tail = await readTail(id, size, 21);
    const readTranscript = await timed(() => get("transcript"));
    assert.equal(readTranscript.result.status, 200);
    const transcriptText = await readTranscript.result.text();
    const transcript = JSON.parse(transcriptText);
    assert.equal(transcript.context.messages.length, size);
    assert.deepEqual(transcript.context.entryIds, Array.from({ length: size }, (_, index) => entryId(index + 1)));
    assert.equal(transcript.historyPage, undefined);
    assert.equal((await get("transcript", readTranscript.result.headers.get("etag"))).status, 304);
    report.sessions.push({ messages: size, fullBytes: raw.byteLength, fullColdMs: rounded(readFull.ms), fullTimerMs: rounded(fullTimerMs),
      ...tail, transcriptBytes: Buffer.byteLength(transcriptText), transcriptColdMs: rounded(readTranscript.ms) });
  }
  report.largeSession = await benchmarkLargeTail();

  const journal = store.commandsPath("benchmark-journal");
  await mkdir(dirname(journal), { recursive: true });
  const rows = Array.from({ length: 10_000 }, (_, index) => {
    const command = { commandId: "cmd-" + index, targetSessionId: "benchmark-journal", source: "ui", idempotencyKey: "receipt-" + index,
      delivery: "next_turn", status: "accepted", content: index === 0 ? "/fixture" : "text".repeat(256), acceptedAt: index,
      taskTiming: { commandId: "cmd-" + index, sessionId: "benchmark-journal", startedAt: index, finishedAt: index + 1, outcome: "completed" } };
    return [{ kind: "command", command }, { kind: "status", commandId: command.commandId, status: "completed" }];
  }).flat();
  await writeFile(journal, serialized(rows));
  const receipt = () => store.queryCompletedSlashPromptIds("benchmark-journal", new Set(["receipt-0", "missing"]));
  const journalTimer = timed(() => new Promise(resolveTimer => setTimeout(resolveTimer, 0)));
  const cold = await timed(receipt);
  const journalTimerMs = (await journalTimer).ms;
  assert.deepEqual(cold.result, ["receipt-0"]);
  const warm = [];
  for (let index = 0; index < 21; index++) {
    const hit = await timed(receipt);
    assert.deepEqual(hit.result, cold.result);
    warm.push(hit.ms);
  }
  const operations = await readSubmissions(new Request("http://local/api/sessions/benchmark-journal/submissions?view=operations&scope=chat&timingPromptId=receipt-0"), {
    params: Promise.resolve({ id: "benchmark-journal" }),
  });
  assert.equal(operations.status, 200);
  const operationsText = await operations.text();
  const scoped = JSON.parse(operationsText);
  assert.deepEqual(scoped.items, []);
  assert.equal(scoped.taskTiming.commandId, "cmd-9999");
  assert.deepEqual(scoped.taskTimings.map(item => item.idempotencyKey), ["receipt-0"]);
  assert.ok(Buffer.byteLength(operationsText) < 2048, "operation polling must not transfer every historical timer");
  report.journal = { commands: 10_000, coldIndexMs: rounded(cold.ms), coldTimerMs: rounded(journalTimerMs),
    receiptP50: percentile(warm, 0.5), receiptP95: percentile(warm, 0.95), operationsBytes: Buffer.byteLength(operationsText) };

  for (const count of [50_000, 200_000]) {
    const files = Array.from({ length: count }, (_, index) => "packages/package-" + String(index % 240).padStart(3, "0")
      + "/src/" + ["components", "hooks", "local", "desktop"][Math.floor(index / 240) % 4]
      + "/" + (index % 13 === 0 ? "StatusPanel" : "Module") + String(index).padStart(6, "0") + ".tsx");
    const build = await timed(() => buildEntriesFromFiles(files));
    const hits = [], misses = [];
    for (let index = 0; index < 11; index++) {
      const hit = await timed(() => filterFileEntries(build.result, "statuspanel"));
      assert.equal(hit.result.length, 20);
      hits.push(hit.ms);
      const miss = await timed(() => filterFileEntries(build.result, "xxnohitzz"));
      assert.deepEqual(miss.result, []);
      misses.push(miss.ms);
    }
    report.fileSearch.push({ paths: count, buildMs: rounded(build.ms), matchedP50: percentile(hits, 0.5), matchedP95: percentile(hits, 0.95),
      unmatchedP50: percentile(misses, 0.5), unmatchedP95: percentile(misses, 0.95) });
  }

  const catalogRoot = join(process.env.PI_CODING_AGENT_DIR, "sessions");
  const catalogFolder = join(catalogRoot, "project");
  await mkdir(catalogFolder, { recursive: true });
  for (let start = 0; start < 2500; start += 32) {
    await Promise.all(Array.from({ length: Math.min(32, 2500 - start) }, (_, index) => {
      const id = String(start + index);
      return writeFile(join(catalogFolder, id + ".jsonl"), serialized([{ type: "session", version: 3, id, cwd: root, timestamp }]));
    }));
  }
  const index = new SessionCatalogIndex();
  const coldList = await timed(() => index.list(catalogRoot));
  const warmList = await timed(() => index.list(catalogRoot));
  assert.equal(coldList.result.length, 2500);
  assert.deepEqual(warmList.result, coldList.result);
  await closeReadWorkers();
  const restarted = new SessionCatalogIndex();
  const restart = await timed(() => restarted.readStored(catalogRoot));
  assert.deepEqual(restart.result, coldList.result);
  const validation = await timed(() => restarted.list(catalogRoot));
  assert.deepEqual(validation.result, coldList.result);
  await Promise.all(Array.from({ length: 10 }, (_, index) => appendFile(join(catalogFolder, index + ".jsonl"), serialized([
    { type: "session_info", id: "00000001", parentId: null, name: "changed-" + index, timestamp },
  ]))));
  const changed = await timed(() => restarted.list(catalogRoot));
  assert.equal(changed.result.length, 2500);
  assert.equal(changed.result.filter(item => item.name === "changed-" + item.id).length, 10);
  report.catalog = { files: 2500, initialMs: rounded(coldList.ms), repeatMs: rounded(warmList.ms),
    restartMs: rounded(restart.ms), restartValidationMs: rounded(validation.ms), changedFiles: 10, tenChangesMs: rounded(changed.ms) };
  report.rssMiBAtEnd = rounded(process.memoryUsage().rss / 1024 / 1024);
  console.log(JSON.stringify(report, null, 2));
} finally {
  try { await closeReadWorkers(); }
  finally { await rm(root, { recursive: true, force: true }); }
}
