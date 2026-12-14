import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const { GET: state } = await jiti.import("../app/api/sessions/[id]/state/route.ts");
const { GET: permissions } = await jiti.import("../app/api/sessions/[id]/permissions/route.ts");
const { GET: reviews } = await jiti.import("../app/api/sessions/[id]/tool-reviews/route.ts");
const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("./session-reader.ts");
const { SessionControlStore } = await jiti.import("./session-control-store.ts");
const { writeToolPermission } = await jiti.import("./tool-permission-store.ts");
const { saveToolReview } = await jiti.import("./tool-review-store.ts");
const { chatTimingPromptIds, fetchChatStateBundle, fetchChatStateFallback } = await jiti.import("../hooks/session/session-state-client.ts");
const { GET: history } = await jiti.import("../app/api/sessions/[id]/route.ts");
const { closeReadWorkers, readInWorker } = await jiti.import("./read-worker.ts");
const { sessionIndexLocation } = await jiti.import("./session-index/location.ts");

const { dialogReplay } = await jiti.import("./session-index/dialog-replay.ts");
const dialog = { type: "extension_ui_request", method: "confirm", id: "one", title: "Run?", message: "outstanding decision" };

test("transient dialog replay keeps an ordered queue or defers it all to the stream", () => {
  assert.equal(dialogReplay(), undefined);
  assert.equal(dialogReplay([{ ...dialog, method: "close" }]), undefined);
  const queue = Array.from({ length: 64 }, (_, i) => ({ ...dialog, id: String(i) }));
  assert.deepEqual(dialogReplay(queue), queue);
  assert.equal(dialogReplay([...queue, dialog]), undefined);
  assert.equal(dialogReplay([dialog, { ...dialog, id: "large", message: "x".repeat(256 * 1024) }]), undefined);
});

test("only the opening client consumes transient dialogs and never passes them to runtime state", async t => {
  const initialDialogs = [dialog];
  const valid = { sessionId: "sid", running: true, toolPermission: { mode: "ask" }, toolReviews: [],
    commandSnapshot: { items: [] }, taskTimings: [], timingPromptIds: [], initialDialogs };
  const received = [];
  let body = valid;
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    urls.push(new URL(url, "http://localhost").searchParams.get("dialogs"));
    assert.equal(options.cache, "no-store");
    return Response.json(body);
  });
  const read = (signal = new AbortController().signal, receive = true) =>
    fetchChatStateBundle("sid", ["prompt"], signal, [], receive ? list => received.push(list) : undefined);
  assert.equal("initialDialogs" in await read(undefined, false), false);
  assert.deepEqual(received, []);
  assert.equal("initialDialogs" in await read(), false);
  assert.deepEqual(received, [initialDialogs]);
  assert.deepEqual(urls, [null, "initial"]);
  assert.equal(await read(AbortSignal.abort()), null);
  body = { ...valid, sessionId: "other" };
  assert.equal(await read(), null);
  for (const change of [{ running: false }, { initialDialogs: [dialog, null] },
    { initialDialogs: [dialog, { ...dialog, method: "close" }] }, { initialDialogs: [ { ...dialog, id: "" } ] }]) {
    body = { ...valid, ...change };
    assert.equal("initialDialogs" in await read(), false);
  }
  assert.deepEqual(received, [initialDialogs]);
});

test("chat state combines workflow, permissions, reviews and bounded current-page timings", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-state-bundle-"));
  assert.equal(dirname(root), resolve(tmpdir()));
  const environment = Object.fromEntries(["PI_CODING_AGENT_DIR", "PIORA_SESSION_CONTROL_ROOT", "PIORA_SESSION_INDEX_DB"].map(key => [key, process.env[key]]));
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.PIORA_SESSION_CONTROL_ROOT = join(root, "control");
  process.env.PIORA_SESSION_INDEX_DB = join(root, "index.sqlite");
  const id = "fixture-state-bundle";
  const timestamp = "2026-01-01T00:00:00.000Z";
  const path = join(root, id + ".jsonl");
  await writeFile(path, JSON.stringify({ type: "session", version: 3, id, cwd: root, timestamp }) + "\n");
  cacheSessionPath(id, path);
  const previousSessions = globalThis.__piSessions;
  t.after(async () => {
    await closeReadWorkers();
    globalThis.__piSessions = previousSessions;
    invalidateSessionPathCache(id);
    for (const [name, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  writeToolPermission(id, "ask", process.env.PI_CODING_AGENT_DIR);
  saveToolReview(process.env.PI_CODING_AGENT_DIR, {
    id: "review-1", sessionId: id, schemaVersion: 1, status: "approved", startedAt: 1, updatedAt: 2, reason: "fixture",
  });
  const journal = new SessionControlStore().commandsPath(id);
  await mkdir(dirname(journal), { recursive: true });
  const rows = Array.from({ length: 200 }, (_, i) => ({ kind: "command", command: {
    commandId: "command-" + i, idempotencyKey: "prompt-" + i, targetSessionId: id, source: "ui", delivery: "next_turn",
    content: "private journal message ".repeat(200), acceptedAt: i, status: i === 199 ? "queued" : "completed",
    taskTiming: { commandId: "command-" + i, sessionId: id, startedAt: i, finishedAt: i + 1, outcome: "completed" },
  } }));
  await writeFile(journal, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const context = { params: Promise.resolve({ id }) };
  const url = "http://localhost/api/sessions/" + id;
  const request = suffix => new Request(url + suffix, { headers: { host: "localhost" } });
  const params = new URLSearchParams({ view: "chat", include: "bundle" });
  for (const i of Array.from({ length: 200 }, (_, i) => i)) params.append("timingPromptId", "prompt-" + i);
  const response = await state(request("/state?" + params), context);
  assert.equal(response.status, 200, response.ok ? undefined : await response.text());
  const snapshot = await response.json();
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.state, undefined);
  assert.equal(snapshot.workflowSnapshot.sessionId, id);
  assert.equal(snapshot.workflowStateStatus, "ok");
  assert.deepEqual(snapshot.toolPermission, await (await permissions(request("/permissions"), context)).json());
  assert.deepEqual(snapshot.toolReviews, (await (await reviews(request("/tool-reviews"), context)).json()).reviews);
  assert.equal(snapshot.toolReviews[0].status, "interrupted");
  assert.equal(snapshot.commandSnapshot.items.length, 1);
  assert.equal(snapshot.commandSnapshot.items[0].status, "queued");
  assert.equal(snapshot.commandSnapshot.items[0].preview.length, 180);
  assert.equal(snapshot.commandSnapshot.taskTiming.commandId, "command-199");
  assert.equal(snapshot.taskTimings.length, 80);
  assert.equal(snapshot.timingPromptIds.length, 80);
  assert.deepEqual(snapshot.taskTimings.map(item => item.idempotencyKey), rows.slice(0, 80).map(item => item.command.idempotencyKey));
  assert.deepEqual(chatTimingPromptIds(rows.map(item => ({ role: "user", clientPromptId: item.command.idempotencyKey }))),
    rows.slice(-80).map(item => item.command.idempotencyKey));
  const legacy = await (await state(request("/state?view=chat"), context)).json();
  assert.equal(legacy.commandSnapshot, undefined);
  assert.equal(legacy.workflowSnapshot.sessionId, id);

  const runtime = { runtime: "idle", contextUsage: { tokens: 817 }, extensionWidgets: [{ id: "known" }],
    systemPrompt: "retained runtime prompt", thinkingLevel: "high", queuedMessages: { steering: [], followUp: [] } };
  let runtimeReads = 0;
  globalThis.__piSessions = new Map([[id, { isAlive: () => true, isRunning: () => false, sessionFile: path,
    send: command => { runtimeReads++; assert.deepEqual(command, { type: "get_state", view: "chat" }); return runtime; },
    getRuntimeToolReviews: () => [],
  }]]);
  const idle = await (await state(request("/state?view=chat&include=bundle"), context)).json();
  assert.equal(idle.running, false, "a warm idle wrapper has no running lease");
  assert.deepEqual(idle.state, runtime);
  assert.equal(runtimeReads, 1);
  const live = globalThis.__piSessions.get(id);
  const next = { type: "extension_ui_request", method: "request_user_input", id: "two", title: "Question", questions: [] };
  let dialogReads = 0;
  live.getPendingUiRequests = () => {
    dialogReads++;
    return [dialog, { ...dialog, method: "custom", id: "not-a-dialog" }, next];
  };
  const initial = "/state?view=chat&include=bundle&dialogs=initial";
  assert.equal((await (await state(request(initial), context)).json()).initialDialogs, undefined);
  live.isRunning = () => true;
  assert.equal((await (await state(request("/state?view=chat&include=bundle"), context)).json()).initialDialogs, undefined);
  assert.equal((await state(new Request(url + initial, { headers: { host: "invalid.nonlocal.invalid" } }), context)).status, 403);
  assert.equal(dialogReads, 0);
  const opened = await state(request(initial), context);
  assert.equal(opened.headers.get("cache-control"), "no-store");
  const first = await opened.json();
  assert.deepEqual(first.initialDialogs, [dialog, next]);
  assert.deepEqual(first.state, runtime);
  assert.equal(dialogReads, 1);
  let reads = 0;
  live.isRunning = () => reads++ === 0;
  assert.equal((await (await state(request(initial), context)).json()).initialDialogs, undefined, "the run ended during the read");
  assert.equal(dialogReads, 1);
  live.isRunning = () => false;

  const saved = [JSON.parse(await readFile(path, "utf8"))];
  for (let i = 0; i < 400; i++) {
    saved.push({ type: "message", id: String(i + 1), parentId: i ? String(i) : null, timestamp,
      message: i % 2 ? { role: "assistant", provider: "fixture", model: "model", content: [{ type: "text", text: "reply" }] }
        : { role: "user", content: "question", clientPromptId: "prompt-" + i / 2 } });
  }
  await writeFile(path, saved.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  await readInWorker("sessionEntry", { path, entryId: "1", index: sessionIndexLocation() });
  const worker = globalThis.__pioraReadWorker.interactive;
  let pageReads = 0;
  worker.run = ((run) => (operation, ...args) => {
    if (operation === "sessionPage") pageReads++;
    return run(operation, ...args);
  })(worker.run.bind(worker));
  const [coldResponse, pageResponse] = await Promise.all([
    state(request("/state?view=chat&include=bundle&timingSource=tail"), context),
    history(request("?view=chat&deferPayloads=1&deferThinking=1&deferMedia=1&includeCompacted=1"), context),
  ]);
  assert.equal(coldResponse.status, 200);
  assert.equal(pageResponse.status, 200);
  const cold = await coldResponse.json();
  const page = await pageResponse.json();
  assert.deepEqual(cold.timingPromptIds, chatTimingPromptIds(page.context.messages));
  assert.deepEqual(cold.timingPromptIds, Array.from({ length: 40 }, (_, index) => "prompt-" + (160 + index)));
  assert.equal(cold.taskTimings.length, 40);
  assert.equal(pageReads, 1, "cold history and bundle share the same page read");

  // On a smaller branch the two representations have different numbers of
  // messages and timing IDs. Never fix deduplication by merging those keys.
  await writeFile(path, saved.slice(0, 241).map(entry => JSON.stringify(entry)).join("\n") + "\n");
  for (const fitted of [true, false]) {
    const extra = fitted ? "&fitBranch=1" : "";
    const before = pageReads;
    const [metadata, historyPage] = await Promise.all([
      state(request("/state?view=chat&include=bundle&timingSource=tail" + extra), context),
      history(request("?view=chat&deferPayloads=1&deferThinking=1&deferMedia=1&includeCompacted=1" + extra), context),
    ]);
    assert.equal(metadata.status, 200);
    assert.equal(historyPage.status, 200);
    const timings = await metadata.json();
    const { context: displayed } = await historyPage.json();
    assert.equal(displayed.messages.length, fitted ? 240 : 80);
    const expected = Array.from({ length: fitted ? 80 : 40 }, (_, index) => "prompt-" + ((fitted ? 40 : 80) + index));
    assert.deepEqual(timings.timingPromptIds, expected);
    assert.deepEqual(timings.timingPromptIds, chatTimingPromptIds(displayed.messages));
    assert.deepEqual(timings.taskTimings.map(item => item.idempotencyKey), expected);
    assert.equal(pageReads - before, 1, "one read for each distinct page representation");
  }
});

test("bundle timeout recovery uses independent authoritative runtime, permission and review reads", async () => {
  const fetched = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async path => {
    fetched.push(path);
    if (path.endsWith("/state?view=chat")) return Response.json({ running: true, state: { isCompacting: true } });
    if (path.endsWith("/permissions")) return Response.json({ mode: "ask", revision: 7 });
    return Response.json({ reviews: [{ id: "review" }] });
  };
  try {
    assert.deepEqual(await fetchChatStateFallback("fixture", new AbortController().signal),
      { running: true, state: { isCompacting: true }, toolPermission: { mode: "ask", revision: 7 }, toolReviews: [{ id: "review" }] });
    assert.equal(new Set(fetched).size, 3);
  } finally { globalThis.fetch = previous; }
});
