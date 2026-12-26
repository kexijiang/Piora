import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const exec = promisify(execFile);

async function exerciseBrowserProfiles() {
  const assert = require("node:assert/strict");
  const { app, BrowserWindow, webContents } = require("electron");
  const { mkdirSync } = require("node:fs");
  const { join } = require("node:path");
  const { setTimeout } = require("node:timers/promises");
  const { DesktopBrowserManager } = require("./dist/browser-manager.js");
  const origin = process.env.PIORA_PROFILE_PROBE_ORIGIN;
  const scenario = process.env.PIORA_PROFILE_PROBE_SCENARIO;
  const userData = join(__dirname, "browser-data");
  mkdirSync(userData, { recursive: true });
  app.setPath("userData", userData);
  app.setPath("sessionData", userData);
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const window = new BrowserWindow({ show: false, webPreferences: { preload: join(__dirname, "dist", "preload.js"), sandbox: true } });
  const vault = {
    allowedUrl: url => new URL(url).origin === origin,
    rememberedStatus: () => ({ enabled: true, entries: [] }),
    candidates: () => [], automaticCredential: () => undefined,
  };
  const manager = new DesktopBrowserManager(window, { info() {}, warn(...args) { console.warn(...args); } },
    event => event.sender === window.webContents && event.senderFrame.url === origin + "/shell",
    { agentDirectory: () => join(userData, "agent"), credentialVault: () => vault },
  );
  const action = input => window.webContents.executeJavaScript(`window.piDesktop.browser.action(${JSON.stringify(input)})`);
  const select = sessionId => action({ action: "set_session", sessionId });
  async function pageAt(url) {
    for (let i = 0; i < 200; i++) {
      const contents = webContents.getAllWebContents().find(view => view.getURL() === url && !view.isLoadingMainFrame());
      if (contents && await contents.executeJavaScript("typeof readSite === 'function'")) return contents;
      await setTimeout(25);
    }
    throw new Error(`Profile page failed to load for ${url}`);
  }
  async function open(group) {
    await select(group);
    const url = `${origin}/site?${group}`;
    await action({ action: "new_tab", url });
    return pageAt(url);
  }
  const read = contents => contents.executeJavaScript("readSite()");
  async function checkLoginSignal(contents, isolated) {
    const signals = [];
    const input = contents.debugger;
    const tab = manager.tabs.find(tab => tab.view.webContents === contents);
    const { view } = tab;
    // Give the hidden fixture a real viewport for trusted mouse input.
    window.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 650, height: 460 });
    view.setVisible(true);
    const observe = (_event, channel, value) => {
      if (["piora:private-login-submitted", "piora:remember-login-candidate", "piora:login-username", "piora:login-capture-rejected"].includes(channel)) {
        signals.push([channel, value !== undefined]);
      }
    };
    assert.equal(input.isAttached(), false);
    contents.on("ipc-message", observe);
    try {
      // sendInputEvent requires a focused BrowserWindow. This fixture stays
      // hidden, so dispatch trusted input directly to this renderer.
      input.attach("1.3");
      await contents.executeJavaScript(`
        document.body.innerHTML = '<form method="post"><input autocomplete="username" value="fixture-user"><input type="password" value="fixture-password"><button style="position:fixed;top:0;left:0;width:100px;height:60px">Sign in</button></form>';
        document.querySelector("button").onclick = event => { window.trustedClick = event.isTrusted; };
        document.querySelector("form").onsubmit = event => {
          event.preventDefault();
          window.trustedSubmit = event.isTrusted;
        };
        void 0;
      `);
      const ready = () => contents.executeJavaScript("document.elementFromPoint(30,30)?.tagName === 'BUTTON'");
      for (let i = 0; i < 80 && !await ready(); i++) await setTimeout(25);
      assert.ok(await ready(), `Missing sign-in button at ${contents.getURL()}`);
      const mouse = type => input.sendCommand("Input.dispatchMouseEvent", { type, x: 30, y: 30, button: "left", clickCount: 1 });
      await mouse("mousePressed");
      await mouse("mouseReleased").catch(error => {
        // protectCredentialTab may detach CDP before Chromium acknowledges
        // mouseReleased. Only accept that error after the tab was protected.
        if (!tab.vaultProtected || input.isAttached() || !/target closed while handling command/i.test(error.message)) throw error;
      });
      assert.ok(await contents.executeJavaScript("window.trustedClick && window.trustedSubmit"), `Missing trusted submit at ${contents.getURL()}`);
      for (let i = 0; i < 80 && signals.length === 0; i++) await setTimeout(25);
      assert.deepEqual(signals, isolated ? [["piora:private-login-submitted", false]] : [["piora:remember-login-candidate", true]]);
      assert.equal(tab.vaultProtected, true);
      assert.equal(input.isAttached(), false);
    } finally {
      contents.off("ipc-message", observe);
      if (input.isAttached()) input.detach();
      view.setVisible(false);
      window.contentView.removeChildView(view);
    }
  }
  const write = (contents, value) => contents.executeJavaScript(`writeSite(${JSON.stringify(value)})`);
  const blank = { cookie: "", tab: null, local: null, db: null };
  const saved = (value, afterRestart = false) => ({
    cookie: "login=" + value,
    tab: afterRestart ? null : value,
    local: value,
    db: value,
  });
  try {
    await window.loadURL(origin + "/shell");
    await manager.applyProxy({ mode: "fixed_servers", proxyRules: "http://127.0.0.1:9" });
    if (scenario === "seed") {
      for (const [id, label] of [["A", "Production"], ["B", "Staging"]]) {
        const before = await select(id);
        assert.deepEqual(before.profile, { isolated: true, label: "" });
        assert.equal(before.tabs.length, 0);
        await action({ action: "set_profile", sessionId: id, profile: { isolated: true, label } });
      }
      const a = await open("A");
      await write(a, "prod");
      const b = await open("B");
      assert.notEqual(a.session, b.session);
      assert.equal(await b.session.resolveProxy("https://fixture.invalid"), "PROXY 127.0.0.1:9");
      assert.deepEqual(await read(b), blank);
      await write(b, "staging");
      await select("shared");
      await action({ action: "set_profile", sessionId: "shared", profile: { isolated: false, label: "" } });
      const shared = await open("shared");
      assert.equal(shared.session, manager.profiles.get("").session);
      assert.notEqual(shared.session, a.session);
      assert.deepEqual(await read(shared), blank);
      await write(shared, "shared");
      assert.equal((await select("A")).profile.label, "Production");
      assert.deepEqual(await read(a), saved("prod"));
      assert.deepEqual(await read(b), saved("staging"));
      await assert.rejects(action({ action: "set_profile", sessionId: "A", profile: { isolated: false, label: "" } }), /Close this conversation/);
      await assert.rejects(action({ action: "set_profile", sessionId: "B", profile: { isolated: true, label: "" } }), /conversation changed/);
      const agent = manager.createAgentHost();
      const url = origin + "/site?agent-A";
      const created = agent.createTab("A", url);
      await agent.ensureReady(created.id);
      await agent.loadURL(created.id, url);
      const agentTab = webContents.fromId(created.webContentsId);
      assert.ok(agentTab);
      assert.equal(agentTab.session, a.session);
      assert.deepEqual(await read(agentTab), saved("prod", true));
      const popupUrl = origin + "/site?popup-A";
      await a.executeJavaScript(`window.open(${JSON.stringify(popupUrl)}, "_blank"); void 0`, true);
      const popup = await pageAt(popupUrl);
      assert.equal(popup.session, a.session);
      assert.equal((await read(popup)).cookie, "login=prod");
      await checkLoginSignal(a, true);
      await checkLoginSignal(popup, true);
      await checkLoginSignal(shared, false);
      // No set_profile call: a new conversation must be private from first use.
      const first = await open("default-isolation");
      const profile = manager.tabs.find(tab => tab.view.webContents === first).profile;
      assert.ok(profile.id);
      assert.deepEqual(await read(first), blank);
      await write(first, "isolated");
      const secondUrl = origin + "/site?second";
      await action({ action: "new_tab", url: secondUrl });
      const second = await pageAt(secondUrl);
      assert.equal(second.session, first.session);
      assert.deepEqual(await read(second), saved("isolated", true));
      const close = contents => action({ action: "close_tab", tabId: manager.tabs.find(tab => tab.view.webContents === contents).id });
      await close(first);
      assert.equal(manager.profiles.get(profile.id), profile);
      await close(second);
      assert.equal(manager.profiles.has(profile.id), false);
      for (let i = 0; i < 100 && (!first.isDestroyed() || !second.isDestroyed()); i++) await setTimeout(25);
      assert.ok(first.isDestroyed() && second.isDestroyed());
      const reopened = await open("default-isolation");
      assert.deepEqual(await read(reopened), saved("isolated", true));
      await reopened.executeJavaScript('document.cookie = "login=; Max-Age=0; Path=/"');
      await close(reopened);
      assert.equal((await read(await open("default-isolation"))).cookie, "");
      assert.equal((await read(a)).cookie, "login=prod");
      assert.equal((await read(shared)).cookie, "login=shared");
    } else {
      assert.deepEqual((await select("A")).profile, { isolated: true, label: "Production" });
      const a = await open("A");
      assert.deepEqual(await read(a), saved("prod", true));
      assert.deepEqual((await select("B")).profile, { isolated: true, label: "Staging" });
      const b = await open("B");
      assert.deepEqual(await read(b), saved("staging", true));
      assert.deepEqual((await select("shared")).profile, { isolated: false, label: "" });
      const shared = await open("shared");
      assert.equal(shared.session, manager.profiles.get("").session);
      assert.deepEqual(await read(shared), saved("shared", true));
      await select("B");
      const cleared = await window.webContents.executeJavaScript(`(async () => {
        const preview = await window.piDesktop.browser.tools("clearPreview", { range: "all", categories: ["sites"] });
        return window.piDesktop.browser.tools("clearApply", preview.token);
      })()`);
      assert.deepEqual(cleared, { done: ["sites"], failed: [] });
      assert.deepEqual(await read(b), blank);
      assert.deepEqual(await read(a), saved("prod", true));
      assert.deepEqual(await read(shared), saved("shared", true));
    }
    await manager.flushStorage();
    console.log(`PROFILES_OK ${scenario}`);
  } finally {
    manager.destroy();
    window.destroy();
  }
}

test("Electron isolates and restores same-origin site data per conversation", {
  skip: process.platform !== "win32", timeout: 210_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-browser-profiles-"));
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (request.url === "/shell") return response.end("<title>Shell fixture</title>");
    response.end(`<!doctype html><title>Storage fixture</title><script>
      async function database(mode, value) {
        const open = indexedDB.open("site-state", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("settings");
        const db = await new Promise((resolve, reject) => {
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        try {
          const transaction = db.transaction("settings", mode);
          const store = transaction.objectStore("settings");
          const result = mode === "readwrite" ? store.put(value, "account") : store.get("account");
          return await new Promise((resolve, reject) => {
            transaction.oncomplete = () => resolve(result.result ?? null);
            transaction.onerror = () => reject(transaction.error);
          });
        } finally { db.close(); }
      }
      async function readSite() {
        return { cookie: document.cookie, tab: sessionStorage.getItem("tab"), local: localStorage.getItem("account"), db: await database("readonly") };
      }
      async function writeSite(value) {
        document.cookie = "login=" + value + "; Path=/; SameSite=Lax";
        sessionStorage.setItem("tab", value);
        localStorage.setItem("account", value);
        await database("readwrite", value);
      }
    </script>`);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.equal(dirname(root), resolve(tmpdir()));
    assert.ok(basename(root).startsWith("piora-browser-profiles-"));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const repo = resolve(import.meta.dirname, "..");
  const tsc = resolve(require.resolve("@typescript/native/package.json"), "../lib/tsc.js");
  await exec(process.execPath, [tsc, "-p", join(repo, "desktop", "tsconfig.json"), "--outDir", join(root, "dist")]);
  const script = join(root, "probe.cjs");
  await writeFile(script, `const { app } = require("electron"); (${exerciseBrowserProfiles.toString()})().then(() => app.quit(), error => { console.error(error); app.exit(1); });`);
  for (const scenario of ["seed", "restore"]) {
    const env = {
      ...process.env,
      NODE_PATH: join(repo, "node_modules"),
      PIORA_PROFILE_PROBE_ORIGIN: `http://127.0.0.1:${server.address().port}`,
      PIORA_PROFILE_PROBE_SCENARIO: scenario,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    // The initial scenario also opens four views to verify close, reopen and
    // logout. Keep a separate wall clock for each real Electron process.
    const { stdout } = await exec(require("electron"), [script], {
      cwd: root, env, windowsHide: true, timeout: scenario === "seed" ? 90_000 : 60_000,
    });
    assert.match(stdout, new RegExp(`^PROFILES_OK ${scenario}$`, "m"));
  }
});
