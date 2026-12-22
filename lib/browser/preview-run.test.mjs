import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { beginPromptRun, finishPromptRun, getActivePromptRun, promptBrowserPreview } = await jiti.import("../prompt-run-registry.ts");
const { BrowserPreviewRun, withBrowserPreview } = await jiti.import("./preview-run.ts");
const { changeControl, getFrame, getPreview } = await jiti.import("./preview-api.ts");
const { BrowserPreview, isPreviewRequest } = await jiti.import("../../desktop/src/browser/preview.ts");
const { writeLaboratorySettings } = await jiti.import("../laboratory-settings.ts");

test.beforeEach(async t => {
  const previous = process.env.PI_CODING_AGENT_DIR;
  const directory = await mkdtemp(join(tmpdir(), "piora-preview-test-"));
  process.env.PI_CODING_AGENT_DIR = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  writeLaboratorySettings({ browserPreviewEnabled: true });
});

function start(t, sessionId = randomUUID(), context) {
  const run = beginPromptRun(sessionId, context);
  t.after(() => finishPromptRun(run, "destroy"));
  return run;
}

// Exercise the real registry, preview run, and main-process lease handler. Only
// the Electron host and IPC transport are stubs. No browser profile is opened.
function desktop(t, id) {
  const run = start(t, id);
  const tab = { sessionId: run.sessionId, id: "tab", webContentsId: 42, url: "https://studio.test/classes?q=private" };
  const host = {
    mainWebContentsId: 1, isShowing: () => false, navigationToken: () => "first",
    previewReady: () => true, executeIsolated: async () => true,
    capturePreview: async () => Buffer.from("fixture-image").toString("base64"),
  };
  const native = new BrowserPreview(host, {
    target: session => session === tab.sessionId ? tab : undefined,
    waiting: () => false, busy: () => false, invalidate: () => {},
  });
  const bridgeCalls = [];
  const preview = promptBrowserPreview(run.sessionId, identity => new BrowserPreviewRun(identity, () => undefined, async request => {
    const message = { ...request, requestId: randomUUID(), type: "pi-desktop:browser-agent-request" };
    assert.ok(isPreviewRequest(message));
    bridgeCalls.push(message.action);
    return native.handle(message);
  }));
  const result = { details: { backend: "desktop", tabId: tab.id } };
  const execute = (callId, action = "open", turn = "first", perform = async () => result, signal) =>
    preview.execute(turn, callId, typeof action === "string" ? { action } : action, signal, perform);
  return { run, tab, host, native, preview, execute, bridgeCalls };
}

test("turning off the experiment blocks new bindings and pixels without forfeiting manual control", async t => {
  const { run, execute, preview } = desktop(t);
  const other = start(t);
  await execute("open");
  const state = await preview.state();
  writeLaboratorySettings({ browserPreviewEnabled: false });
  const result = await withBrowserPreview({
    sessionId: other.sessionId, turn: "first", toolCallId: "open", params: { action: "open" }, page: () => undefined,
  }, async () => ({ details: { backend: "desktop" } }));
  assert.equal(result.details.browserPreview, undefined);
  assert.equal(promptBrowserPreview(other.sessionId), undefined);
  assert.equal(await preview.state(), null);
  assert.equal(await preview.frame(state, "card"), null);
  assert.equal(await preview.control("take", state), false);
  writeLaboratorySettings({ browserPreviewEnabled: true });
  assert.equal(await preview.control("take", await preview.state()), true);
  writeLaboratorySettings({ browserPreviewEnabled: false });
  const human = await preview.state();
  assert.equal(human.phase, "human");
  assert.equal(await preview.control("return", human), true);
  assert.equal(await preview.state(), null);
  await assert.rejects(withBrowserPreview({
    sessionId: run.sessionId, turn: "first", toolCallId: "click", params: { action: "click" }, page: () => undefined,
  }, async () => assert.fail("must recheck the original tab")), /fresh snapshot/i);
});

test("only admitted standalone prompts own a card, with one binding per turn", async t => {
  const sessionId = randomUUID();
  const browser = () => withBrowserPreview({
    sessionId, turn: "turn", toolCallId: "same", params: { action: "open" }, page: () => undefined,
  }, async () => ({ details: { backend: "desktop" } }));
  assert.equal((await browser()).details.browserPreview, undefined);
  start(t, sessionId, { source: "room", roomContext: { roomId: "room", messageId: "message" } });
  assert.equal((await browser()).details.browserPreview, undefined);
  assert.equal(promptBrowserPreview(sessionId), undefined);

  const a = desktop(t), b = desktop(t);
  const first = await a.execute("same");
  assert.deepEqual(first.details.browserPreview, { v: 1, action: "open" });
  await b.execute("same");
  const state = await a.preview.state();
  const other = await b.preview.state();
  assert.equal(other.canPreview, true);
  assert.equal(other.toolCallId, state.toolCallId);
  assert.equal(state.host, "studio.test");
  assert.doesNotMatch(JSON.stringify(state), /classes|q=private|fixture-image/);
  assert.equal(await b.preview.frame(state, "card"), null);
  assert.equal(await b.preview.control("take", state), false);
  assert.deepEqual(b.bridgeCalls, ["preview_state"]);
  await a.execute("next", "scroll");
  const next = await a.preview.state();
  assert.equal(next.previewId, state.previewId);
  assert.deepEqual(next.callIds, ["same", "next"]);
  assert.equal(await a.preview.frame(state, "card"), null);
  await a.execute("next", "open", "second");
  const second = await a.preview.state();
  assert.notEqual(second.previewId, state.previewId);
  assert.deepEqual(second.callIds, ["next"]);
  assert.equal(await a.preview.control("take", next), false);
  assert.equal(await a.preview.frame(next, "expanded"), null);
});

test("idle frames expire, and a new operation renews the preview without reviving the previous page", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 500_000 });
  const { execute, preview } = desktop(t);
  await execute("first");
  const state = await preview.state();
  assert.equal(state.phase, "active");
  t.mock.timers.tick(3000);
  assert.equal((await preview.state()).phase, "idle");
  assert.ok(await preview.frame(state, "card"));
  t.mock.timers.tick(7000);
  assert.equal((await preview.state()).canPreview, false);
  assert.equal(await preview.frame(state, "expanded"), null);
  await execute("background", "open", "first", async () => ({ details: { backend: "playwright" } }));
  await execute("desktop", "open");
  const fresh = await preview.state();
  assert.notEqual(fresh.previewId, state.previewId);
  assert.equal(fresh.canPreview, true);
  assert.equal(fresh.steps, 3);
  assert.equal(await preview.frame(state, "card"), null);
  assert.ok(await preview.frame(fresh, "card"));
});

test("a shared capture is discarded if a new operation starts before it resolves", async t => {
  const { preview, execute, host, bridgeCalls } = desktop(t);
  await execute("open");
  const state = await preview.state();
  const started = Promise.withResolvers(), capture = Promise.withResolvers();
  host.capturePreview = () => { started.resolve(); return capture.promise; };
  const first = preview.frame(state, "card");
  const second = preview.frame(state, "card");
  await started.promise;
  assert.equal(bridgeCalls.filter(call => call === "preview_frame").length, 1);
  assert.equal(await preview.frame(state, "expanded"), null);
  await execute("new", "snapshot");
  capture.resolve(Buffer.from("obsolete").toString("base64"));
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(await preview.control("take", state), false);
});

test("navigation, protected pages, and agent-requested handoffs invalidate the previous preview", async t => {
  const { preview, execute, host, tab } = desktop(t);
  await execute("open");
  const initial = await preview.state();
  host.navigationToken = () => "second";
  assert.equal(await preview.frame(initial, "card"), null);
  const navigated = await preview.state();
  assert.notEqual(navigated.pageToken, initial.pageToken);
  tab.vaultProtected = true;
  const masked = await preview.state();
  assert.equal(masked.phase, "private");
  assert.equal(masked.canPreview || masked.canTakeOver, false);
  assert.equal(masked.host, undefined);
  assert.equal(await preview.control("take", navigated), false);
  tab.vaultProtected = false;
  const restored = await preview.state();
  assert.notEqual(restored.pageToken, navigated.pageToken);
  const wait = await execute("wait", "wait_for_user");
  assert.equal(wait.details.browserPreview, undefined);
  assert.equal(preview.withheld, true);
  assert.equal((await preview.state()).phase, "private");
  assert.equal(await preview.frame(restored, "card"), null);
});

test("takeover fences queued work, failed return retains control, then only a fresh main-page snapshot unlocks actions", async t => {
  const { preview, execute, host, tab, native, run } = desktop(t);
  await execute("open");
  const original = await preview.state();
  const take = preview.control("take", original);
  assert.equal((await preview.state()).phase, "draining");
  const perform = t.mock.fn(async () => ({ details: { backend: "desktop", tabId: tab.id } }));
  const stale = assert.rejects(execute("old", "click", "first", perform), /take a fresh snapshot/i);
  assert.equal(await take, true);
  const human = await preview.state();
  assert.equal(human.phase, "human");
  assert.equal(human.canPreview, false);
  assert.equal(human.leaseId, undefined);
  assert.equal(await preview.control("return", original), false);
  assert.equal(await preview.frame(human, "card"), null);
  assert.ok(native.owns(run.sessionId));
  const cancel = new AbortController();
  const cancelled = assert.rejects(execute("cancelled", "upload", "first", perform, cancel.signal), /aborted/i);
  cancel.abort();
  await cancelled;
  host.executeIsolated = async () => false;
  await assert.rejects(preview.control("return", human), /private|not ready/i);
  assert.equal((await preview.state()).phase, "human");
  assert.equal(perform.mock.callCount(), 0);
  host.executeIsolated = async () => true;
  host.navigationToken = () => "user-navigation";
  assert.equal(await preview.control("return", human), true);
  await stale;
  assert.equal(native.owns(run.sessionId), true, "Native input stays fenced until the snapshot succeeds");
  assert.throws(() => native.assertAvailable(run.sessionId, "click"));
  assert.equal((await preview.state()).phase, "rechecking");
  for (const action of ["click", "open", "evaluate", { action: "snapshot", frame: "child" }, { action: "snapshot", tabId: "other" }]) {
    await assert.rejects(execute("replay", action, "first", perform), /take a fresh snapshot/i);
  }
  assert.equal(perform.mock.callCount(), 0);
  for (const details of [{ backend: "desktop", tabId: "other" }, { backend: "playwright" }]) {
    await assert.rejects(execute("wrong", "snapshot", "first", async () => ({ details })), /take a fresh snapshot/i);
    assert.equal(preview.withheld, true);
  }
  await execute("fresh", "snapshot", "first", async tabId => {
    assert.equal(tabId, tab.id);
    return native.snapshot({ sessionId: run.sessionId, tabId }, async () => ({ details: { backend: "desktop", tabId } }));
  });
  assert.equal(native.owns(run.sessionId), false);
  assert.equal(preview.withheld, false);
  await execute("new", "click", "first", perform);
  assert.equal(perform.mock.callCount(), 1);
});

test("destroying a run revokes the lease and cannot attach late operations to a replacement run", async t => {
  const { preview, execute, run, native } = desktop(t);
  await execute("open");
  const original = await preview.state();
  assert.ok(await preview.control("take", original));
  const pending = assert.rejects(execute("old", "click"), /not executed/i);
  await finishPromptRun(run, "destroy");
  await pending;
  assert.equal(native.owns(run.sessionId), false);
  assert.equal(promptBrowserPreview(run.sessionId), undefined);
  const replacement = desktop(t, run.sessionId);
  await replacement.execute("open");
  assert.equal(await preview.state(), null);
  assert.equal(await replacement.preview.control("take", original), false);
  assert.equal(await replacement.preview.frame(original, "card"), null);
  await assert.rejects(execute("old", "snapshot"), /control has ended/i);
});

test("an unattended 15-minute handoff stops automation rather than silently returning control", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { preview, execute, run, native } = desktop(t);
  await execute("open");
  assert.ok(await preview.control("take", await preview.state()));
  const human = await preview.state();
  const queued = assert.rejects(execute("old", "click"), /not executed/i);
  t.mock.timers.tick(15 * 60_000 - 1);
  assert.ok(native.owns(run.sessionId));
  t.mock.timers.tick(1);
  await queued;
  assert.equal(native.owns(run.sessionId), false);
  assert.equal((await preview.state()).phase, "stopped");
  assert.equal(await preview.control("return", human), false);
  await assert.rejects(execute("new", "snapshot"), /control has ended/i);
});

test("Playwright stays read-only and drops a frame if the page navigates while capturing", async t => {
  const run = start(t);
  const page = Object.assign(new EventEmitter(), {
    isClosed: () => false, frames: () => [page], url: () => "https://studio.test/classes",
    locator: () => ({ count: async () => 0 }),
    screenshot: async () => { page.emit("framenavigated"); return Buffer.from("old"); },
  });
  await withBrowserPreview({
    sessionId: run.sessionId, turn: "turn", toolCallId: "open", params: { action: "open" }, page: () => page,
  }, async () => ({ details: { backend: "playwright" } }));
  const preview = promptBrowserPreview(run.sessionId);
  const initial = await preview.state();
  assert.equal(initial.canPreview, true);
  assert.equal(initial.canTakeOver, false);
  assert.equal(await preview.control("take", initial), false);
  assert.equal(await preview.frame(initial, "card"), null);
  assert.notEqual((await preview.state()).pageToken, initial.pageToken);
  page.url = () => "https://studio.test/login";
  assert.equal((await preview.state()).phase, "private");
  await finishPromptRun(run, "idle");
  assert.equal(page.listenerCount("framenavigated"), 0);
  assert.equal(page.listenerCount("close"), 0);
});

const local = "127.0.0.1:30141";
const token = "fixture-desktop";
const auth = { "x-pi-desktop-token": token };
const owner = { ...auth, "X-Piora-Browser-Owner": token };
function credentials(t, desktopToken, webPassword) {
  for (const [key, value] of [["PI_DESKTOP_TOKEN", desktopToken], ["PI_WEB_PASSWORD", webPassword]]) {
    const original = process.env[key];
    const set = v => { if (v === undefined) delete process.env[key]; else process.env[key] = v; };
    t.after(() => set(original));
    set(value);
  }
}

function request(headers, body) {
  return new Request("http://" + local + "/api/agent/session/browser-preview", {
    headers: { host: local, origin: "http://" + local, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}
const context = id => ({ params: Promise.resolve({ id }) });
const target = ({ runId, previewId, toolCallId, pageToken }) => ({ runId, previewId, toolCallId, pageToken });

test("preview reads on the Web require loopback or configured authentication and never grant control", async t => {
  credentials(t);
  const { run, execute, bridgeCalls } = desktop(t);
  const ctx = context(run.sessionId);
  const remote = { host: "192.0.2.10", origin: "http://192.0.2.10" };
  assert.equal((await getPreview(request(), ctx)).status, 204);
  const cold = randomUUID();
  assert.equal((await getPreview(request(), context(cold))).status, 204);
  assert.equal(getActivePromptRun(cold), undefined);
  await execute("open");
  assert.equal((await getPreview(request(remote), ctx)).status, 403);
  assert.equal((await getPreview(request({ "sec-fetch-site": "cross-site" }), ctx)).status, 403);
  assert.deepEqual(bridgeCalls, []);
  assert.equal((await getPreview(request(), ctx)).status, 200);
  process.env.PI_WEB_PASSWORD = "fixture-password";
  assert.equal((await getPreview(request(), ctx)).status, 403);
  const headers = { ...remote, authorization: "Basic " + Buffer.from("pi:fixture-password").toString("base64") };
  const state = await getPreview(request(headers), ctx);
  assert.equal(state.status, 200);
  assert.equal(state.headers.get("cache-control"), "private, no-store");
  const body = { action: "take", ...target(await state.json()) };
  assert.equal((await changeControl(request({ ...headers, ...owner }, body), ctx)).status, 403);
  assert.equal(bridgeCalls.includes("preview_take"), false);
});

test("frame endpoint checks session, binding, size and desktop authentication before capture", async t => {
  credentials(t, token);
  const a = desktop(t), b = desktop(t);
  await a.execute("open");
  await b.execute("open");
  const ctx = context(a.run.sessionId);
  assert.equal((await getPreview(request(), ctx)).status, 403);
  const state = await (await getPreview(request(auth), ctx)).json();
  const frame = { "X-Preview-Run": state.runId, "X-Preview-Id": state.previewId,
    "X-Preview-Call": state.toolCallId, "X-Preview-Page": state.pageToken, "X-Preview-Size": "card" };
  const headers = { ...frame, ...auth };
  assert.equal((await getFrame(request(frame), ctx)).status, 403);
  assert.equal((await getFrame(request({ ...headers, "X-Preview-Size": "raw" }), ctx)).status, 400);
  assert.equal((await getFrame(request(headers), context(b.run.sessionId))).status, 409);
  assert.equal((await getFrame(request(headers), context(randomUUID()))).status, 404);
  for (const key of ["Run", "Id", "Call", "Page"]) {
    const rejected = await getFrame(request({ ...headers, ["X-Preview-" + key]: "old" }), ctx);
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body, null);
  }
  assert.deepEqual(a.bridgeCalls, ["preview_state"]);
  assert.deepEqual(b.bridgeCalls, []);
  const response = await getFrame(request(headers), ctx);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-preview-id"), state.previewId);
  assert.equal(response.headers.get("x-preview-page"), state.pageToken);
  assert.equal(await response.text(), "fixture-image");
  await finishPromptRun(a.run, "idle");
  assert.equal((await getPreview(request(auth), ctx)).status, 204);
  assert.equal((await getFrame(request(headers), ctx)).status, 404);
});

test("control POST requires trusted owner and desktop headers, valid origin, bounded JSON and current target", async t => {
  credentials(t, token);
  const a = desktop(t), b = desktop(t);
  await a.execute("open");
  await b.execute("open");
  const ctx = context(a.run.sessionId);
  const state = await a.preview.state();
  const take = { action: "take", ...target(state) };
  const post = async (headers, body = take, scope = ctx) => (await changeControl(request(headers, body), scope)).status;
  for (const headers of [{}, auth, { "X-Piora-Browser-Owner": token }, { ...auth, "X-Piora-Browser-Owner": "invalid" },
    { ...owner, origin: "https://other.test" }, { ...owner, "sec-fetch-site": "cross-site" }]) {
    assert.equal(await post(headers), 403);
  }
  assert.equal(await post({ ...owner, "content-type": "text/plain" }), 415);
  assert.equal(await post(owner, "{"), 400);
  assert.equal(await post(owner, { ...take, padding: "x".repeat(4096) }), 413);
  assert.equal(await post(owner, { ...take, action: "click" }), 400);
  assert.equal(await post(owner, { ...take, pageToken: "" }), 400);
  assert.equal(await post(owner, take, context("invalid")), 400);
  assert.equal(await post(owner, take, context(randomUUID())), 404);
  assert.equal(await post(owner, take, context(b.run.sessionId)), 409);
  for (const key of Object.keys(target(state))) assert.equal(await post(owner, { ...take, [key]: "old" }), 409);
  assert.deepEqual(a.bridgeCalls, ["preview_state"]);
  assert.deepEqual(b.bridgeCalls, []);
  assert.equal(await post(owner), 204);
  const human = await (await getPreview(request(auth), ctx)).json();
  assert.equal(human.phase, "human");
  assert.equal(human.leaseId, undefined);
  assert.equal(await post(owner), 409);
  const giveBack = { action: "return", ...target(human) };
  assert.equal(await post(auth, giveBack), 403);
  assert.equal(await post(owner, { ...take, action: "return" }), 409);
  assert.equal(await post(owner, giveBack), 204);
  assert.equal(await post(owner, giveBack), 409);
  assert.equal((await a.preview.state()).phase, "rechecking");
});
