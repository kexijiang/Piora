import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright-core";

const jiti = createJiti(import.meta.url);
const { createBrowserAgentControl } = await jiti.import("../desktop/src/browser-agent-control.ts");
const { EVALUATE_PAGE_CHANGED_ERROR, formatNavigationToken } = await jiti.import("../desktop/src/browser-agent-logic.ts");
const extension = await jiti.import("../extensions/piora-browser.ts");

function requestId(n) {
  return `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`;
}

async function startFixtureServers() {
  let portA = 0;
  let portB = 0;

  const serverA = createServer((req, res) => {
    const url = req.url || "/";
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (url === "/drawer") {
      res.end(`<!doctype html><html><head><title>Detail Drawer</title></head><body style="margin:0;padding:8px;font-family:sans-serif;">
        <button id="export-btn" onclick="document.getElementById('drawer-status').textContent='exported'">Export CSV</button>
        <div id="drawer-status">idle</div>
      </body></html>`);
      return;
    }
    if (url === "/sibling-a") {
      res.end(`<!doctype html><html><head><title>Sibling A</title></head><body style="margin:0;padding:8px;font-family:sans-serif;">
        <button id="btn-a" onclick="document.getElementById('status-a').textContent='clicked-a'">Action A</button>
        <div id="status-a">idle</div>
      </body></html>`);
      return;
    }
    if (url === "/siblings") {
      res.end(`<!doctype html><html><head><title>Sibling Frames</title></head><body style="margin:0;padding:12px;font-family:sans-serif;">
        <div id="sibling-container" style="display:flex;flex-direction:column;gap:12px;">
          <iframe id="sib-b" name="sib-b" src="http://localhost:${portB}/sibling-b" style="order:1;width:320px;height:110px;border:2px solid #333;"></iframe>
          <iframe id="sib-a" name="sib-a" src="http://127.0.0.1:${portA}/sibling-a" style="order:2;width:320px;height:110px;border:2px solid #666;"></iframe>
        </div>
      </body></html>`);
      return;
    }
    res.end(`<!doctype html><html><head><title>Ops Portal</title></head><body style="margin:0;padding:0;font-family:sans-serif;">
      <div style="height:420px;padding:12px;">
        <button id="outer-btn" onclick="document.getElementById('outer-status').textContent='outer-clicked'">Outer Action</button>
        <div id="outer-status">ready</div>
      </div>
      <iframe
        name="ops-console"
        src="http://localhost:${portB}/ops"
        style="display:block;margin-left:48px;border:10px solid #444;padding:14px;width:760px;height:480px;background:#fff;"
      ></iframe>
      <iframe name="hidden-tracker" src="http://localhost:${portB}/hidden" style="display:none;width:0;height:0;"></iframe>
    </body></html>`);
  });

  const serverB = createServer((req, res) => {
    const url = req.url || "/";
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (url === "/hidden") {
      res.end(`<!doctype html><html><body><button>Should Not Appear</button></body></html>`);
      return;
    }
    if (url === "/sibling-b") {
      res.end(`<!doctype html><html><head><title>Sibling B</title></head><body style="margin:0;padding:8px;font-family:sans-serif;">
        <button id="btn-b" onclick="document.getElementById('status-b').textContent='clicked-b'">Action B</button>
        <div id="status-b">idle</div>
      </body></html>`);
      return;
    }
    res.end(`<!doctype html><html><head><title>SLS Ops Console</title></head><body style="margin:0;padding:10px;font-family:sans-serif;">
      <textarea id="spl-input" placeholder="Enter SPL query" style="width:320px;height:44px;"></textarea>
      <button id="run-spl" onclick="document.getElementById('spl-out').textContent='ran:' + document.getElementById('spl-input').value">Run SPL</button>
      <div id="spl-out">idle</div>
      <div style="margin-top:8px;">
        <input id="log-file" type="file" onchange="document.getElementById('file-out').textContent=Array.from(this.files).map(f=>f.name).join(',')" />
        <span id="file-out">none</span>
      </div>
      <div id="log-scroll" style="margin-top:8px;height:90px;overflow-y:auto;border:1px solid #999;">
        <div style="height:600px;padding:6px;">Scrollable log rows</div>
      </div>
      <iframe
        name="detail-drawer"
        src="http://127.0.0.1:${portA}/drawer"
        style="display:block;margin-top:10px;margin-left:20px;border:6px solid #888;padding:8px;width:300px;height:110px;"
      ></iframe>
    </body></html>`);
  });

  await new Promise((resolve) => serverA.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => serverB.listen(0, "127.0.0.1", resolve));
  portA = serverA.address().port;
  portB = serverB.address().port;

  return {
    portalUrl: `http://127.0.0.1:${portA}/`,
    opsUrl: `http://localhost:${portB}/ops`,
    drawerUrl: `http://127.0.0.1:${portA}/drawer`,
    siblingsUrl: `http://127.0.0.1:${portA}/siblings`,
    async close() {
      await Promise.all([
        new Promise((resolve) => serverA.close(resolve)),
        new Promise((resolve) => serverB.close(resolve)),
      ]);
    },
  };
}

function browserLaunchOptions(extraArgs = []) {
  return {
    headless: true,
    ...(process.env.PIORA_BROWSER_EXECUTABLE
      ? { executablePath: process.env.PIORA_BROWSER_EXECUTABLE }
      : process.platform === "win32"
        ? { channel: "msedge" }
        : {}),
    args: extraArgs,
  };
}

const FIXTURE_FRAME_READY_TIMEOUT_MS = 10_000;

async function waitForPortalFixtureReady(page, timeout = FIXTURE_FRAME_READY_TIMEOUT_MS) {
  const opsFrame = page.frameLocator('iframe[name="ops-console"]');
  await opsFrame.locator("#spl-input").waitFor({ state: "visible", timeout });
  await opsFrame.frameLocator('iframe[name="detail-drawer"]').locator("#export-btn").waitFor({ state: "visible", timeout });
  await page.locator('iframe[name="hidden-tracker"]').waitFor({ state: "attached", timeout });
  await page.frameLocator('iframe[name="hidden-tracker"]').locator("button").waitFor({ state: "attached", timeout });
}

async function waitForSiblingsFixtureReady(page, timeout = FIXTURE_FRAME_READY_TIMEOUT_MS) {
  await Promise.all([
    page.frameLocator('iframe[name="sib-a"]').locator("#btn-a").waitFor({ state: "visible", timeout }),
    page.frameLocator('iframe[name="sib-b"]').locator("#btn-b").waitFor({ state: "visible", timeout }),
  ]);
}

/**
 * Minimal raw CDP WebSocket client mirroring Electron's `webContents.debugger.sendCommand(method, params, sessionId)`
 * and `webContents.debugger.on("message", (_, method, params, sessionId))` against a real Chromium page target.
 */
class RawCdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
        else entry.resolve(msg.result ?? {});
        return;
      }
      if (typeof msg.method === "string") {
        for (const fn of [...this.listeners]) fn(msg.method, msg.params, msg.sessionId);
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("Failed to open CDP WebSocket")), { once: true });
    });
    return new RawCdpClient(ws);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = { id, method, params, ...(sessionId ? { sessionId } : {}) };
      this.ws.send(JSON.stringify(payload));
    });
  }

  onMessage(handler) {
    this.listeners.add(handler);
    return () => { this.listeners.delete(handler); };
  }

  close() {
    for (const entry of this.pending.values()) entry.reject(new Error("CDP closed"));
    this.pending.clear();
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

test("Playwright browser tool inspects and operates real nested cross-origin OOPIF frames (A -> B -> A)", { timeout: 45_000 }, async (t) => {
  const servers = await startFixtureServers();
  const tempDir = await mkdtemp(join(tmpdir(), "piora-iframe-pw-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousDesktopDataDir = process.env.PIORA_DESKTOP_DATA_DIR;
  process.env.PI_CODING_AGENT_DIR = tempDir;
  process.env.PIORA_DESKTOP_DATA_DIR = join(tempDir, "desktop-data");
  let browser = null;
  t.after(async () => {
    await globalThis.__pioraBrowserRuntime?.persistChain?.catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await globalThis.__pioraBrowserRuntime?.persistChain?.catch(() => undefined);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousDesktopDataDir === undefined) delete process.env.PIORA_DESKTOP_DATA_DIR;
    else process.env.PIORA_DESKTOP_DATA_DIR = previousDesktopDataDir;
    await servers.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  await mkdir(join(tempDir, "piora", "browser-profile"), { recursive: true });
  const uploadFile = join(tempDir, "sample-log.txt");
  await writeFile(uploadFile, "error line 1\n");
  browser = await chromium.launch(browserLaunchOptions());

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  let tool;
  extension.default({ registerTool: (value) => { tool = value; }, on() {} });
  const runtime = globalThis.__pioraBrowserRuntime;
  const sessionId = "pw-iframe-test";
  runtime.sessions.set(sessionId, { context, page, pages: [page] });
  t.after(() => { runtime.sessions.delete(sessionId); });
  const ctx = { cwd: tempDir, sessionManager: { getSessionId: () => sessionId } };

  await tool.execute("open", { action: "open", url: servers.portalUrl }, undefined, undefined, ctx);
  // Wait for nested cross-origin iframes and controls to be ready.
  await waitForPortalFixtureReady(page);

  // 1. frames lists f0 -> f1 (cross-origin localhost) -> f2 (nested 127.0.0.1) + hidden f3
  const framesRes = await tool.execute("frames", { action: "frames" }, undefined, undefined, ctx);
  const framesText = framesRes.content[0].text;
  assert.match(framesText, /- f0 \(main\):/);
  assert.match(framesText, /f1 \(iframe name="ops-console", cross-origin\): http:\/\/localhost:/);
  assert.match(framesText, /f2 \(iframe name="detail-drawer"\): http:\/\/127\.0\.0\.1:.*\/drawer/);
  assert.match(framesText, /hidden-tracker.*hidden/);

  // 2. unified snapshot includes controls from f0, cross-origin f1, and 2nd-level nested f2 (and omits hidden iframe)
  const snapRes = await tool.execute("snap", { action: "snapshot" }, undefined, undefined, ctx);
  const snapText = snapRes.content[0].text;
  assert.match(snapText, /\[e1\] button — Outer Action/);
  assert.match(snapText, /\[f1:e1\] textarea — Enter SPL query/);
  assert.match(snapText, /\[f1:e2\] button — Run SPL/);
  assert.match(snapText, /\[f1:e3\] input type=file/);
  assert.match(snapText, /\[f2:e1\] button — Export CSV/);
  assert.doesNotMatch(snapText, /Should Not Appear/);

  // 3. type into cross-origin f1 textarea and click f1 Run SPL button
  await tool.execute("type", { action: "type", ref: "f1:e1", text: "level:ERROR | stats count" }, undefined, undefined, ctx);
  await tool.execute("click-f1", { action: "click", ref: "f1:e2" }, undefined, undefined, ctx);
  const splResult = await tool.execute("eval-f1", { action: "evaluate", frame: "ops-console", text: "({ host: location.hostname, out: document.getElementById('spl-out').textContent })" }, undefined, undefined, ctx);
  assert.deepEqual(JSON.parse(splResult.content[0].text), {
    host: "localhost",
    out: "ran:level:ERROR | stats count",
  });

  // 4. click 2nd-level nested iframe f2 button
  await tool.execute("click-f2", { action: "click", ref: "f2:e1" }, undefined, undefined, ctx);
  const drawerStatus = await tool.execute("eval-f2", { action: "evaluate", frame: "f2", text: "document.getElementById('drawer-status').textContent" }, undefined, undefined, ctx);
  assert.equal(JSON.parse(drawerStatus.content[0].text), "exported");

  // 5. scroll inside cross-origin f1 scrollable container
  await tool.execute("scroll-f1", { action: "scroll", frame: "f1", selector: "#log-scroll", deltaY: 220 }, undefined, undefined, ctx);
  const scrollTop = await tool.execute("eval-scroll", { action: "evaluate", frame: "f1", text: "document.getElementById('log-scroll').scrollTop" }, undefined, undefined, ctx);
  assert.ok(JSON.parse(scrollTop.content[0].text) > 100);

  // 6. upload real file into cross-origin f1 file input (supplying outer portal URL)
  await tool.execute("upload-f1", {
    action: "upload",
    url: servers.portalUrl,
    ref: "f1:e3",
    files: ["sample-log.txt"],
  }, undefined, undefined, ctx);
  const fileOut = await tool.execute("eval-file", { action: "evaluate", frame: "f1", text: "document.getElementById('file-out').textContent" }, undefined, undefined, ctx);
  assert.equal(JSON.parse(fileOut.content[0].text), "sample-log.txt");

  // 7. Regression (#624): swapping visual order of two visible different-site siblings and re-running frames
  // must never route a prior ref to the other sibling (must click original target or explicitly reject).
  await tool.execute("open-siblings", { action: "open", url: servers.siblingsUrl }, undefined, undefined, ctx);
  await waitForSiblingsFixtureReady(page);

  const sibSnapRes = await tool.execute("snap-siblings", { action: "snapshot" }, undefined, undefined, ctx);
  const sibSnapText = sibSnapRes.content[0].text;
  const refBMatch = sibSnapText.match(/\[(f\d+:e\d+)\]\s+button\s+—\s+Action B/);
  assert.ok(refBMatch, `expected Action B ref in snapshot:\n${sibSnapText}`);
  const oldRefB = refBMatch[1];

  await page.evaluate(() => {
    document.getElementById("sib-b").style.order = "2";
    document.getElementById("sib-a").style.order = "1";
  });
  await tool.execute("frames-reordered", { action: "frames" }, undefined, undefined, ctx);

  let clickReorderedError = null;
  try {
    await tool.execute("click-old-ref-b", { action: "click", ref: oldRefB }, undefined, undefined, ctx);
  } catch (err) {
    clickReorderedError = err;
  }
  const sibAFrame = page.frames().find((f) => f.url().includes("/sibling-a"));
  const sibBFrame = page.frames().find((f) => f.url().includes("/sibling-b"));
  assert.ok(sibAFrame && sibBFrame);
  assert.equal(await sibAFrame.locator("#status-a").textContent(), "idle", "old ref must never click the swapped sibling iframe");
  if (!clickReorderedError) {
    assert.equal(await sibBFrame.locator("#status-b").textContent(), "clicked-b", "accepted old ref must still click the original target iframe");
  }
});

test("Desktop BrowserAgentControl + BrowserFrameRegistry operate real scrolled/bordered OOPIFs over live Chromium CDP", { timeout: 45_000 }, async (t) => {
  const servers = await startFixtureServers();
  const tempDir = await mkdtemp(join(tmpdir(), "piora-iframe-cdp-"));
  const uploadFile = join(tempDir, "oopif-upload.csv");
  await writeFile(uploadFile, "col1,col2\n1,2\n");

  // Pick a free ephemeral port for Chromium's remote debugging HTTP/WS endpoint.
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const debugPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const browser = await chromium.launch(browserLaunchOptions([
    `--remote-debugging-port=${debugPort}`,
    "--remote-debugging-address=127.0.0.1",
  ]));
  let cdp = null;
  t.after(async () => {
    cdp?.close();
    await browser.close().catch(() => undefined);
    await servers.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(servers.portalUrl, { waitUntil: "networkidle" });
  // Scroll outer page so the bordered+padded cross-origin iframe is partially scrolled.
  await page.evaluate(() => window.scrollTo(0, 260));

  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json());
  const pageTarget = targets.find((item) => item.type === "page" && item.url === servers.portalUrl);
  assert.ok(pageTarget?.webSocketDebuggerUrl, "Chromium page target WebSocket URL must exist");
  cdp = await RawCdpClient.connect(pageTarget.webSocketDebuggerUrl);

  let mainIsolatedContextId = null;
  let mainFrameId = null;
  let attached = true;
  const tabState = {
    id: "tab-real-1",
    sessionId: "sess-real-cdp",
    webContentsId: 99,
    closed: false,
    url: servers.portalUrl,
    title: "Ops Portal",
    unloaded: false,
  };

  const host = {
    mainWebContentsId: 1,
    now: () => Date.now(),
    platform: process.platform,
    log: { info() {}, warn() {} },
    listTabs: () => [{ ...tabState, url: page.url() }],
    ensureReady: async () => undefined,
    createTab: () => ({ ...tabState }),
    closeTab: () => { tabState.closed = true; },
    loadURL: async (_tabId, url) => {
      mainIsolatedContextId = null;
      mainFrameId = null;
      await page.goto(url, { waitUntil: "networkidle" });
      tabState.url = page.url();
    },
    goBack: async () => { await page.goBack(); },
    goForward: async () => { await page.goForward(); },
    reload: async () => { await page.reload(); },
    discardTab: () => undefined,
    restoreTab: async () => undefined,
    isShowing: () => true,
    panelBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }),
    deviceInputScale: () => 1,
    setBounds: () => undefined,
    attach: () => undefined,
    detach: () => undefined,
    setBackgroundThrottling: () => undefined,
    capturePage: async () => ({ byteLength: 8, base64: "YQ==" }),
    navigationToken: (tabId) => formatNavigationToken(tabId, 0, page.url()),
    executeIsolated: async (_tabId, _worldId, code, userGesture) => {
      if (!mainFrameId) {
        const tree = await cdp.send("Page.getFrameTree", {});
        mainFrameId = tree.frameTree.frame.id;
      }
      if (!mainIsolatedContextId) {
        const created = await cdp.send("Page.createIsolatedWorld", { frameId: mainFrameId, worldName: "piora-main-test" });
        mainIsolatedContextId = created.executionContextId;
      }
      const res = await cdp.send("Runtime.evaluate", {
        contextId: mainIsolatedContextId,
        expression: code,
        returnByValue: true,
        ...(userGesture ? { userGesture: true } : {}),
      });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result?.value;
    },
    executeMain: async (_tabId, code) => page.evaluate((src) => globalThis.eval(src), code),
    debuggerAttach: () => { attached = true; },
    debuggerDetach: () => { attached = false; },
    debuggerIsAttached: () => attached,
    debuggerSend: (_tabId, method, params, sessionId) => cdp.send(method, params ?? {}, sessionId),
    onTabEvent: (_tabId, event, handler) => {
      if (event === "cdp-event") {
        return cdp.onMessage((method, params, sessionId) => handler({ method, params, ...(sessionId ? { sessionId } : {}) }));
      }
      if (event === "file-chooser-opened") {
        return cdp.onMessage((method, params, sessionId) => {
          if (method === "Page.fileChooserOpened") {
            handler({ ...(params && typeof params === "object" ? params : {}), ...(sessionId ? { sessionId } : {}) });
          }
        });
      }
      return () => undefined;
    },
    pushActivity: () => undefined,
  };

  const control = createBrowserAgentControl(host);
  t.after(() => control.destroy());

  let seq = 1;
  const call = (action, extra = {}) => control.handleRequest({
    type: "pi-desktop:browser-agent-request",
    requestId: requestId(seq++),
    sessionId: tabState.sessionId,
    tabId: tabState.id,
    action,
    ...extra,
  });

  // 1. frames discovers real OOPIF hierarchy over live Chromium flat CDP sessions
  const framesRes = await call("frames");
  assert.equal(framesRes.ok, true, framesRes.error || "frames failed");
  const f1 = framesRes.value.frames.find((f) => f.id === "f1");
  assert.ok(f1 && f1.crossOrigin && f1.cdpSessionId && f1.url.includes("localhost"), `unexpected frames: ${JSON.stringify(framesRes.value.frames)}`);
  assert.equal(framesRes.value.frames.some((f) => f.id === "f2" && f.parentId === "f1" && f.url.includes("/drawer")), true, `unexpected frames: ${JSON.stringify(framesRes.value.frames)}`);
  assert.equal(framesRes.value.frames.some((f) => f.name === "hidden-tracker" && f.visible === false), true, `unexpected frames: ${JSON.stringify(framesRes.value.frames)}`);

  // 2. unified snapshot collects f0 + cross-origin OOPIF f1 + 2nd-level nested OOPIF f2 in isolated worlds
  const snapRes = await call("snapshot");
  assert.equal(snapRes.ok, true);
  assert.match(snapRes.value.text, /\[f1:e1\] textarea — Enter SPL query/);
  assert.match(snapRes.value.text, /\[f1:e2\] button — Run SPL/);
  assert.match(snapRes.value.text, /\[f1:e3\] input type=file/);
  assert.match(snapRes.value.text, /\[f2:e1\] button — Export CSV/);
  assert.doesNotMatch(snapRes.value.text, /Should Not Appear/);

  // Verify page main world inside OOPIF cannot see __pioraRefs or data-piora-ref!
  const opsFrame = page.frames().find((f) => f.url().includes("localhost") && f.url().includes("/ops"));
  assert.ok(opsFrame);
  const leaked = await opsFrame.evaluate(() => ({
    hasMap: Boolean(globalThis.__pioraRefs),
    hasAttr: Boolean(document.querySelector("[data-piora-ref]")),
  }));
  assert.deepEqual(leaked, { hasMap: false, hasAttr: false });

  // 3. type into scrolled/bordered cross-origin OOPIF textarea + click Run SPL via projected coordinates
  const typeRes = await call("type", { ref: "f1:e1", text: "service:auth | head 5" });
  assert.equal(typeRes.ok, true);
  const clickF1 = await call("click", { ref: "f1:e2" });
  assert.equal(clickF1.ok, true);
  assert.equal(await opsFrame.locator("#spl-out").textContent(), "ran:service:auth | head 5");

  // 4. click 2nd-level nested OOPIF (A -> B -> A) button through 2 layers of border+padding+scroll projection
  const clickF2 = await call("click", { ref: "f2:e1" });
  assert.equal(clickF2.ok, true);
  const drawerFrame = page.frames().find((f) => f.url().includes("/drawer"));
  assert.ok(drawerFrame);
  assert.equal(await drawerFrame.locator("#drawer-status").textContent(), "exported");

  // 5. scroll inside cross-origin OOPIF scrollable div
  const scrollRes = await call("scroll", { frame: "f1", selector: "#log-scroll", deltaY: 200 });
  assert.equal(scrollRes.ok, true);
  const innerScrollTop = await opsFrame.evaluate(() => document.getElementById("log-scroll").scrollTop);
  assert.ok(innerScrollTop > 100);

  // 6. evaluate_check + evaluate in cross-origin OOPIF main world via CDP Runtime.evaluate
  const checkRes = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(checkRes.ok, true);
  const evalRes = await call("evaluate", {
    frame: "ops-console",
    confirmed: true,
    navigationToken: checkRes.value.navigationToken,
    text: "({ origin: location.origin, out: document.getElementById('spl-out').textContent })",
  });
  assert.equal(evalRes.ok, true);
  const evalPayload = JSON.parse(evalRes.value.text);
  assert.match(evalPayload.origin, /^http:\/\/localhost:/);
  assert.equal(evalPayload.out, "ran:service:auth | head 5");

  // 7. upload real file into cross-origin OOPIF <input type="file"> over real CDP fileChooserOpened + DOM.setFileInputFiles
  const uploadRes = await call("upload", {
    url: servers.portalUrl,
    ref: "f1:e3",
    files: [uploadFile],
  });
  assert.equal(uploadRes.ok, true, uploadRes.error || "OOPIF upload should succeed");
  assert.equal(await opsFrame.locator("#file-out").textContent(), "oopif-upload.csv");

  // 8. Regression (#624): same-URL child frame reload changes performance.timeOrigin, rejects prior evaluate token,
  // and recovers after a fresh evaluate_check and snapshot.
  const beforeTimeOrigin = await opsFrame.evaluate(() => performance.timeOrigin);
  const preReloadCheck = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(preReloadCheck.ok, true);

  await Promise.all([
    opsFrame.waitForNavigation({ waitUntil: "load" }),
    opsFrame.evaluate(() => { setTimeout(() => location.reload(), 0); }),
  ]);
  const afterTimeOrigin = await opsFrame.evaluate(() => performance.timeOrigin);
  assert.notEqual(afterTimeOrigin, beforeTimeOrigin, "same-URL reload must create a new document timeOrigin");

  const staleReloadEval = await call("evaluate", {
    frame: "ops-console",
    confirmed: true,
    navigationToken: preReloadCheck.value.navigationToken,
    text: "performance.timeOrigin",
  });
  assert.equal(staleReloadEval.ok, false);
  assert.equal(staleReloadEval.error, EVALUATE_PAGE_CHANGED_ERROR);

  const postReloadCheck = await call("evaluate_check", { frame: "ops-console" });
  assert.equal(postReloadCheck.ok, true);
  assert.notEqual(postReloadCheck.value.navigationToken, preReloadCheck.value.navigationToken);
  const recoveredEval = await call("evaluate", {
    frame: "ops-console",
    confirmed: true,
    navigationToken: postReloadCheck.value.navigationToken,
    text: "performance.timeOrigin",
  });
  assert.equal(recoveredEval.ok, true);
  assert.equal(JSON.parse(recoveredEval.value.text), afterTimeOrigin);

  const recoveredSnap = await call("snapshot");
  assert.equal(recoveredSnap.ok, true);
  assert.match(recoveredSnap.value.text, /\[f1:e2\] button — Run SPL/);

  // 9. Regression (#624): swapping visual order of two visible different-site siblings and re-running frames
  // must never route a prior ref to the other sibling (must click original target or explicitly reject).
  const openSiblings = await call("open", { url: servers.siblingsUrl });
  assert.equal(openSiblings.ok, true, openSiblings.error || "open siblings failed");
  await waitForSiblingsFixtureReady(page);

  const sibSnap = await call("snapshot");
  assert.equal(sibSnap.ok, true, sibSnap.error || "siblings snapshot failed");
  const refBMatch = sibSnap.value.text.match(/\[(f\d+:e\d+)\]\s+button\s+—\s+Action B/);
  assert.ok(refBMatch, `expected Action B ref in snapshot:\n${sibSnap.value.text}`);
  const oldRefB = refBMatch[1];

  await page.evaluate(() => {
    document.getElementById("sib-b").style.order = "2";
    document.getElementById("sib-a").style.order = "1";
  });
  const reorderedFrames = await call("frames");
  assert.equal(reorderedFrames.ok, true);

  const clickOldRef = await call("click", { ref: oldRefB });
  const sibAFrame = page.frames().find((f) => f.url().includes("/sibling-a"));
  const sibBFrame = page.frames().find((f) => f.url().includes("/sibling-b"));
  assert.ok(sibAFrame && sibBFrame);
  assert.equal(await sibAFrame.locator("#status-a").textContent(), "idle", "old ref must never click the swapped sibling iframe");
  if (clickOldRef.ok) {
    assert.equal(await sibBFrame.locator("#status-b").textContent(), "clicked-b", "accepted old ref must still click the original target iframe");
  } else {
    assert.ok(clickOldRef.error, "rejected click must return an explicit error");
  }
});
