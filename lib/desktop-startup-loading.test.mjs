import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";
const { runOptionalStartupTask } = await createJiti(import.meta.url).import("../desktop/src/startup-tasks.ts");
const { isStartupDocumentUrl } = await createJiti(import.meta.url).import("../desktop/src/startup-scene.ts");
const { navigateToApplicationUrl } = await createJiti(import.meta.url).import("../desktop/src/startup-navigation.ts");

const coordinator = readFileSync(new URL("../desktop/src/startup-coordinator.ts", import.meta.url), "utf8");
const source = coordinator.slice(coordinator.indexOf("function createStartupWindow("));
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture({ failedLoad = false, failedWrite = false, delayedLoad = false, abortOnStop = false, failedStop = false, smoke = false, development = false, packaged = false, sameVersion = false } = {}) {
  const window = new EventEmitter(); window.webContents = new EventEmitter();
  const webContents = window.webContents;
  let destroyed = false;
  let settleLoad, rejectLoad; let stopped = false;
  window.webContents.mainFrame = { url: pathToFileURL(resolve(".verification/startup-fixture/startup.html")).href };
  window.webContents.isDestroyed = () => false;
  window.webContents.stop = () => { stopped = true; if (failedStop) throw new Error("renderer exited"); if (abortOnStop) rejectLoad(Object.assign(new Error("ERR_ABORTED (-3)"), { code: "ERR_ABORTED", errno: -3 })); };
  Object.assign(window, { isDestroyed: () => false, show() {}, maximize() {}, loadFile: async (path) => { loaded.push(path); if (failedLoad) throw new Error("load failed"); if (delayedLoad) await new Promise((resolve, reject) => { settleLoad = resolve; rejectLoad = reject; }); } });
  window.isDestroyed = webContents.isDestroyed = () => destroyed;
  Object.defineProperty(window, "webContents", { get() {
    if (destroyed) throw new TypeError("Object has been destroyed");
    return webContents;
  } });
  for (const emitter of [window, webContents]) {
    const remove = emitter.removeListener.bind(emitter);
    emitter.removeListener = (...args) => {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return remove(...args);
    };
  }
  window.destroy = () => {
    // Deliver close after native handles have gone away, including when
    // quitAndInstall interrupts the startup handoff.
    const closing = window.listeners("closed");
    window.removeAllListeners(); webContents.removeAllListeners();
    destroyed = true;
    for (const callback of closing) callback();
  };
  const loaded = [], writes = [], timers = [];
  let documentOptions, mediaLoads = 0;
  const bindings = {
    createMainWindowShell: () => ({ window, initialState: { maximized: false } }),
    readLastLaunchedVersion: () => sameVersion ? "beta.7" : "beta.5", app: { getPath: () => resolve(".verification/startup-fixture"), getVersion: () => "beta.7", getLocale: () => "en", isPackaged: packaged },
    process: { resourcesPath: resolve(".branding/resources"), env: { PI_DESKTOP_DEV_SERVER_URL: development ? "http://127.0.0.1:30141/" : undefined } },
    join, resolve, pathToFileURL, isStartupDocumentUrl, setImmediate, __dirname: resolve("desktop/src"),
    loadStartupMedia: (_directory, play) => {
      if (play) { mediaLoads++; return { video: "packaged-video", poster: "local-poster" }; }
      return { poster: "local-poster" };
    }, createStartupDocument: options => { documentOptions = options; return "x".repeat(8_200_000); },
    STARTUP_MEDIA_TIMEOUT_MS: 10000, STARTUP_CONTINUE_CHANNEL: "pi:startup-continue", runOptionalStartupTask, PORTABLE_SMOKE_TEST: smoke,
    writeFileSync: (path, content) => { if (failedWrite) throw new Error("read-only"); writes.push({ path, size: content.length }); },
    setTimeout: (callback, delay) => { const timer = { delay, cleared: false, run() { if (!timer.cleared) callback(); }, unref() {} }; timers.push(timer); return timer; }, clearTimeout(timer) { timer.cleared = true; },
  };
  const start = new Function(...Object.keys(bindings), compiled + ";return createStartupWindow;")(...Object.values(bindings));
  return { ...start({ warn() {}, info() {} }, bindings.createMainWindowShell, smoke), webContents, loaded, writes, timers, settleLoad: () => settleLoad(), stopped: () => stopped, documentOptions: () => documentOptions, mediaLoads: () => mediaLoads };
}

test("live development skips release media while packaged startup cannot bypass it", async () => {
  const development = fixture({ development: true });
  assert.equal(development.mediaLoads(), 0);
  assert.equal(development.documentOptions().video, undefined);
  development.window.emit("ready-to-show");
  await development.finished;
  for (const options of [{}, { sameVersion: true }, { packaged: true, development: true }]) {
    const normal = fixture(options);
    assert.equal(normal.mediaLoads(), 1);
    assert.equal(normal.documentOptions().video, "packaged-video");
    let finished = false;
    void normal.finished.then(() => { finished = true; });
    normal.window.emit("ready-to-show");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    normal.timers[0].run();
    await normal.finished;
  }
  {
    const smokeRun = fixture({ smoke: true });
    assert.equal(smokeRun.mediaLoads(), 0);
    assert.equal(smokeRun.documentOptions().video, undefined);
    assert.equal(smokeRun.documentOptions().poster, "local-poster");
    smokeRun.window.emit("ready-to-show");
    await smokeRun.finished;
  }
});

test("closing the main window after intro handoff does not access its destroyed native object", async () => {
  const f = fixture();
  f.timers[0].run(); await f.finished;
  f.webContents.emit("did-navigate", {}, "http://127.0.0.1:30141/");
  assert.doesNotThrow(() => f.window.destroy());
});

test("closing during the intro or its completion callback safely releases the handoff", async () => {
  for (const completing of [false, true]) {
    const f = fixture();
    if (completing) f.webContents.emit("ipc-message", { senderFrame: f.webContents.mainFrame }, "pi:startup-continue");
    assert.doesNotThrow(() => f.window.destroy());
    await f.finished;
    assert.equal(f.stopped(), false, "closed renderers must not receive native stop calls");
    for (const event of ["will-navigate", "did-navigate", "ipc-message"]) assert.equal(f.webContents.listenerCount(event), 0);
  }
});
test("large startup media loads from a file and does not end the intro on its own navigation", async () => {
  const f = fixture(); let finished = false; void f.finished.then(() => { finished = true; });
  assert.ok(f.writes[0].size > 8_000_000); assert.equal(f.loaded[0], f.writes[0].path);
  f.window.webContents.emit("did-navigate", {}, pathToFileURL(f.loaded[0]).href);
  await Promise.resolve(); assert.equal(finished, false);
  f.window.emit("ready-to-show"); await f.ready;
  f.window.webContents.emit("ipc-message", { senderFrame: f.window.webContents.mainFrame }, "pi:startup-continue");
  await f.finished;
  assert.equal(f.window.webContents.listenerCount("ipc-message"), 0);
  assert.equal(f.window.webContents.listenerCount("will-navigate"), 1, "guard survives until app commit");
  f.window.webContents.emit("did-navigate", {}, "http://127.0.0.1:30141/");
  assert.equal(f.window.webContents.listenerCount("will-navigate"), 0);
});
test("load failure, file-write failure and a renderer that never becomes ready release startup", async () => {
  await fixture({ failedLoad: true }).finished;
  await fixture({ failedWrite: true }).finished;
  const stalled = fixture();
  assert.equal(stalled.timers.length, 1, "watchdog starts before ready-to-show");
  stalled.timers[0].run(); await stalled.finished;
});

test("watchdog handoff stops and settles a pending navigation before releasing the app page", async () => {
  const f = fixture({ delayedLoad: true });
  let released = false; void f.finished.then(() => { released = true; });
  f.timers[0].run(); await Promise.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.stopped(), true);
  assert.equal(released, false, 'main navigation must wait for the cancelled file navigation to settle');
  f.settleLoad(); await f.finished;
  assert.equal(released, true);
  assert.equal(f.window.webContents.listenerCount('will-navigate'), 1);
});


test("aborted and permanently pending animation loads both release the application", { timeout: 3000 }, async () => {
  const aborted = fixture({ delayedLoad: true, abortOnStop: true });
  aborted.timers[0].run(); await aborted.finished;
  const stuck = fixture({ delayedLoad: true });
  stuck.timers[0].run(); await stuck.finished;
  assert.equal(stuck.stopped(), true);
  await fixture({ failedLoad: true, failedStop: true }).finished;
});

test("only the startup main frame can finish the intro; late legacy navigation remains blocked", async () => {
  const f = fixture(); let finished = false;
  void f.finished.then(() => { finished = true; });
  for (const senderFrame of [null, { url: f.window.webContents.mainFrame.url }]) {
    f.window.webContents.emit("ipc-message", { senderFrame }, "pi:startup-continue");
  }
  const frame = f.window.webContents.mainFrame;
  const startupUrl = frame.url;
  frame.url = "https://untrusted.invalid";
  f.window.webContents.emit("ipc-message", { senderFrame: frame }, "pi:startup-continue");
  frame.url = startupUrl;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  f.window.webContents.emit("ipc-message", { senderFrame: frame }, "pi:startup-continue");
  await f.finished;
  let blocked = false;
  f.window.webContents.emit("will-navigate", { preventDefault() { blocked = true; } }, "piora-startup://continue");
  assert.equal(blocked, true);
  f.window.webContents.emit("did-navigate", {}, "http://127.0.0.1:30141/");
  assert.equal(f.window.webContents.listenerCount("will-navigate"), 0);
});

test("successful application load can reveal a recovered shell without ready-to-show", async () => {
  const f = fixture({ failedWrite: true });
  let shows = 0;
  f.window.show = () => { shows++; };
  await f.finished;
  f.ensureVisible();
  assert.equal(typeof await f.ready, "number");
  f.ensureVisible();
  f.window.emit("ready-to-show");
  assert.equal(shows, 1, "late readiness must not reopen a window the user has hidden");
});

 test("startup document identity accepts equivalent URL encoding and rejects other documents", () => {
  const expected = resolve(".verification/RUNNER~1/user data/startup.html");
  const encoded = pathToFileURL(expected).href.replaceAll("~", "%7E");
  assert.equal(isStartupDocumentUrl(encoded, expected), true);
  assert.equal(isStartupDocumentUrl(encoded.replaceAll("%7E", "~"), expected), true);
  assert.equal(isStartupDocumentUrl(pathToFileURL(resolve("other/startup.html")).href, expected), false);
  assert.equal(isStartupDocumentUrl("http://127.0.0.1/startup.html", expected), false);
  assert.equal(isStartupDocumentUrl("not a url", expected), false);
});

test("application handoff navigates directly without about:blank and stops in-flight startup loads", async () => {
  const target = new URL("http://127.0.0.1:30141/");
  const loadedUrls = [];
  let loading = true;
  let stops = 0;
  const win = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      isLoading: () => loading,
      stop: () => { stops++; loading = false; },
    },
    loadURL: async (nextUrl) => { loadedUrls.push(nextUrl); },
  };
  await navigateToApplicationUrl(win, target, { info() {}, warn() {}, error() {} });
  assert.equal(stops, 1);
  assert.deepEqual(loadedUrls, [target.href]);
});

test("application handoff retries a late ERR_ABORTED once and preserves real errors and destroyed guards", async () => {
  const target = new URL("http://127.0.0.1:30141/");
  const log = { info() {}, warn() {}, error() {} };

  // 1. Late ERR_ABORTED recovers on the single retry.
  {
    const loadedUrls = [];
    let attempts = 0;
    const win = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, isLoading: () => false, stop() {} },
      loadURL: async (nextUrl) => {
        loadedUrls.push(nextUrl);
        attempts++;
        if (attempts === 1) throw Object.assign(new Error("ERR_ABORTED (-3) loading " + nextUrl), { code: "ERR_ABORTED", errno: -3 });
      },
    };
    await navigateToApplicationUrl(win, target, log);
    assert.deepEqual(loadedUrls, [target.href, target.href]);
  }

  // 2. Repeated ERR_ABORTED stops after a single retry.
  {
    let attempts = 0;
    const win = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, isLoading: () => false, stop() {} },
      loadURL: async () => {
        attempts++;
        throw Object.assign(new Error("ERR_ABORTED (-3)"), { code: "ERR_ABORTED", errno: -3 });
      },
    };
    await assert.rejects(() => navigateToApplicationUrl(win, target, log), /ERR_ABORTED/);
    assert.equal(attempts, 2);
  }

  // 3. Real load errors are not retried.
  {
    let attempts = 0;
    const win = {
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, isLoading: () => false, stop() {} },
      loadURL: async () => {
        attempts++;
        throw Object.assign(new Error("ERR_CONNECTION_REFUSED (-102)"), { code: "ERR_CONNECTION_REFUSED", errno: -102 });
      },
    };
    await assert.rejects(() => navigateToApplicationUrl(win, target, log), /ERR_CONNECTION_REFUSED/);
    assert.equal(attempts, 1);
  }

  // 4. Destroyed windows do not retry ERR_ABORTED.
  {
    let destroyed = false;
    let attempts = 0;
    const win = {
      isDestroyed: () => destroyed,
      webContents: { isDestroyed: () => destroyed, isLoading: () => false, stop() {} },
      loadURL: async () => {
        attempts++;
        destroyed = true;
        throw Object.assign(new Error("ERR_ABORTED (-3)"), { code: "ERR_ABORTED", errno: -3 });
      },
    };
    await assert.rejects(() => navigateToApplicationUrl(win, target, log), /ERR_ABORTED/);
    assert.equal(attempts, 1);
  }

  // 5. Closing during initial stop() / setImmediate rejects without touching destroyed handles or calling loadURL.
  {
    let destroyed = false;
    let attempts = 0;
    const webContents = {
      isDestroyed: () => destroyed,
      isLoading: () => true,
      stop: () => { destroyed = true; },
    };
    const win = {
      isDestroyed: () => destroyed,
      get webContents() {
        if (destroyed) throw new TypeError("Object has been destroyed");
        return webContents;
      },
      loadURL: async () => {
        attempts++;
        throw new TypeError("loadURL must not be called on a destroyed window");
      },
    };
    await assert.rejects(() => navigateToApplicationUrl(win, target, log), /Application window closed during startup handoff/);
    assert.equal(attempts, 0);
  }

  // 6. Closing during retry stop() / setImmediate skips the second loadURL and propagates ERR_ABORTED.
  {
    let destroyed = false;
    let loading = false;
    let attempts = 0;
    const webContents = {
      isDestroyed: () => destroyed,
      isLoading: () => loading,
      stop: () => { destroyed = true; },
    };
    const win = {
      isDestroyed: () => destroyed,
      get webContents() {
        if (destroyed) throw new TypeError("Object has been destroyed");
        return webContents;
      },
      loadURL: async () => {
        attempts++;
        loading = true;
        throw Object.assign(new Error("ERR_ABORTED (-3)"), { code: "ERR_ABORTED", errno: -3 });
      },
    };
    await assert.rejects(() => navigateToApplicationUrl(win, target, log), /ERR_ABORTED/);
    assert.equal(attempts, 1);
  }
});

test("parallel startup overlay waits for app load, render-ready IPC, and minimum play time before fading out", async () => {
  const overlaySrc = readFileSync(new URL("../desktop/src/startup-overlay.ts", import.meta.url), "utf8");
  const overlayFnSrc = overlaySrc.slice(overlaySrc.indexOf("export function createParallelStartupWindow(")).replace(/^export\s+/, "");
  const overlayCompiled = ts.transpileModule(overlayFnSrc, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

  function buildOverlayFixture({ minPlayMs = 2400, fadeOutMs = 380 } = {}) {
    const window = new EventEmitter();
    const mainWebContents = new EventEmitter();
    const overlayWebContents = new EventEmitter();
    let destroyed = false;
    let overlayClosed = false;
    let focusedMain = 0;
    let addedViews = 0;
    let removedViews = 0;
    const executedJs = [];
    const timers = [];
    const startupPath = resolve(".verification/startup-overlay-fixture/startup.html");

    mainWebContents.mainFrame = { url: "http://127.0.0.1:30141/" };
    mainWebContents.isDestroyed = () => destroyed;
    mainWebContents.focus = () => { focusedMain += 1; };

    overlayWebContents.mainFrame = { url: pathToFileURL(startupPath).href };
    overlayWebContents.isDestroyed = () => overlayClosed;
    overlayWebContents.loadFile = async () => {};
    overlayWebContents.executeJavaScript = async (code) => { executedJs.push(code); };
    overlayWebContents.close = () => { overlayClosed = true; };

    const overlayView = {
      webContents: overlayWebContents,
      setBackgroundColor() {},
      setBounds() {},
    };

    Object.assign(window, {
      webContents: mainWebContents,
      contentView: {
        addChildView() { addedViews += 1; },
        removeChildView() { removedViews += 1; },
      },
      isDestroyed: () => destroyed,
      getContentBounds: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
      show() {},
      maximize() {},
      destroy() {
        const closing = window.listeners("closed");
        destroyed = true;
        for (const cb of closing) cb();
      },
    });

    const bindings = {
      app: { getPath: () => resolve(".verification/startup-overlay-fixture"), getVersion: () => "0.6.7", getLocale: () => "zh-CN", isPackaged: true },
      WebContentsView: function FakeView() { return overlayView; },
      writeFileSync() {},
      join,
      resolve,
      __dirname: resolve("desktop/src"),
      process: { resourcesPath: resolve(".branding/resources"), env: {} },
      readLastLaunchedVersion: () => "0.6.7",
      createStartupWindow: () => { throw new Error("unexpected fallback"); },
      createStartupDocument: () => "<html><body></body></html>",
      isStartupDocumentUrl,
      loadStartupMedia: () => ({ video: "packaged-video", poster: "local-poster" }),
      STARTUP_CONTINUE_CHANNEL: "pi:startup-continue",
      STARTUP_RENDER_READY_CHANNEL: "pi:startup-render-ready",
      STARTUP_FADE_OUT_MS: fadeOutMs,
      STARTUP_MEDIA_TIMEOUT_MS: 10000,
      STARTUP_MINIMUM_PLAY_MS: minPlayMs,
      STARTUP_POST_LOAD_RENDER_WAIT_MS: 8000,
      setTimeout: (cb, delay) => {
        const t = { delay, cleared: false, run() { if (!t.cleared) cb(); }, unref() {} };
        timers.push(t);
        return t;
      },
      clearTimeout: (t) => { if (t) t.cleared = true; },
    };

    const createParallel = new Function(...Object.keys(bindings), overlayCompiled + ";return createParallelStartupWindow;")(...Object.values(bindings));
    const handoff = createParallel(
      { info() {}, warn() {} },
      () => ({ window, initialState: { maximized: false } }),
      false,
      { createView: () => overlayView, minPlayMs, fadeOutMs, writeFile: () => {} },
    );

    return {
      handoff,
      window,
      mainWebContents,
      overlayWebContents,
      timers,
      executedJs,
      stats: () => ({ addedViews, removedViews, overlayClosed, focusedMain }),
    };
  }

  // 1. Waits for app load + render-ready + minPlayMs, then fades out cleanly
  {
    const f = buildOverlayFixture();
    let done = false;
    void f.handoff.finished.then(() => { done = true; });
    assert.equal(f.handoff.usesOverlay, true);
    assert.equal(f.stats().addedViews, 1);

    f.overlayWebContents.emit("did-finish-load");
    await f.handoff.ready;
    f.handoff.markAppLoaded();
    await Promise.resolve();
    assert.equal(done, false, "overlay stays up until renderer signals ready");

    f.mainWebContents.emit("ipc-message", { senderFrame: f.mainWebContents.mainFrame }, "pi:startup-render-ready");
    await Promise.resolve();
    assert.equal(done, false, "overlay finishes minimum smooth playback before fading out");

    const minTimer = f.timers.find((t) => t.delay === 2400 && !t.cleared);
    assert.ok(minTimer, "min play timer should be active");
    minTimer.run();
    assert.ok(f.executedJs.some((code) => code.includes("leaving")), "triggers CSS opacity fade-out");
    assert.equal(done, false, "waits for fade-out transition before removing view");

    const fadeTimer = f.timers.find((t) => t.delay === 380 && !t.cleared);
    assert.ok(fadeTimer, "fade-out timer should be scheduled");
    fadeTimer.run();
    await f.handoff.finished;
    assert.equal(done, true);
    assert.equal(f.stats().removedViews, 1);
    assert.equal(f.stats().overlayClosed, true);
    assert.equal(f.stats().focusedMain, 1);
  }

  // 2. Skip button dismisses immediately once app is loaded
  {
    const f = buildOverlayFixture();
    f.overlayWebContents.emit("did-finish-load");
    await f.handoff.ready;
    f.handoff.markAppLoaded();
    f.overlayWebContents.emit("ipc-message", { senderFrame: f.overlayWebContents.mainFrame }, "pi:startup-continue");
    await f.handoff.finished;
    assert.equal(f.stats().removedViews, 1);
    assert.equal(f.stats().overlayClosed, true);
  }

  // The last shot remains visible if the service is still loading. An explicit
  // skip bypasses the fade; playback completion hands off via the CSS fade.
  for (const reason of ["ended", undefined]) {
    const f = buildOverlayFixture();
    f.overlayWebContents.emit("did-finish-load");
    await f.handoff.ready;
    f.overlayWebContents.emit("ipc-message", { senderFrame: f.mainWebContents.mainFrame }, "pi:startup-continue", reason);
    assert.deepEqual(f.executedJs, [], "a foreign frame cannot complete the intro");
    f.overlayWebContents.emit("ipc-message", { senderFrame: f.overlayWebContents.mainFrame }, "pi:startup-continue", reason);
    assert.equal(f.stats().removedViews, 0);
    assert.ok(f.executedJs.some(code => code.includes("正在进入工作区")));
    f.handoff.markAppLoaded();
    if (reason === "ended") {
      assert.equal(f.stats().removedViews, 0);
      assert.ok(f.executedJs.some(code => code.includes("leaving")));
      f.timers.find(t => t.delay === 380 && !t.cleared).run();
    }
    assert.equal(f.stats().removedViews, 1);
    await f.handoff.finished;
  }

  // Closing window mid-startup cleanly releases without throwing
  {
    const f = buildOverlayFixture();
    assert.doesNotThrow(() => f.window.destroy());
    await f.handoff.finished;
    assert.equal(f.stats().overlayClosed, true);
  }
});
