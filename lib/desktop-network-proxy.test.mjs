import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);

test("application proxy applies to shell, browser, updater and default sessions without closing live connections", async () => {
  const main = await readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
  const source = ts.transpileModule(main.slice(main.indexOf("function parseDesktopNetworkProxySettings("), main.indexOf("function registerNetworkProxyHandler(")), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const calls = [];
  const target = name => ({ setProxy: async config => { calls.push({ name, config }); }, closeAllConnections: () => { throw new Error("must preserve active traffic"); } });
  const shell = target("shell"), browser = target("browser"), updater = target("updater"), defaultSession = target("default");
  const apply = new Function("electronSession", "DESKTOP_PARTITION", "BROWSER_PARTITION", "autoUpdater", "logger", "desktopBrowserManager", "let dshPetProxy;" + source + ";return Object.assign(applyDesktopNetworkProxy, { petProxy: () => dshPetProxy });")({
    defaultSession, fromPartition: name => name === "shell" ? shell : browser,
  }, "shell", "browser", { netSession: updater }, { warn() {} });
  assert.equal(await apply({ mode: "manual", proxyUrl: "http://127.0.0.1:7890", bypass: "internal.test" }), true);
  assert.deepEqual(calls.map(({ name }) => name).sort(), ["browser", "default", "shell", "updater"]);
  for (const { config } of calls) {
    assert.equal(config.mode, "fixed_servers");
    assert.equal(config.proxyRules, "http://127.0.0.1:7890");
    assert.match(config.proxyBypassRules, /localhost,127\.0\.0\.1,\[::1\],internal.test/);
  }
  assert.deepEqual(apply.petProxy(), { mode: "manual", proxyUrl: "http://127.0.0.1:7890", bypass: "internal.test" });
  calls.length = 0;
  assert.equal(await apply({ mode: "system", proxyUrl: "", bypass: "" }), true);
  assert.deepEqual(Object.fromEntries(calls.map(({ name, config }) => [name, config.mode])), {
    shell: "direct", browser: "system", default: "system", updater: "system",
  });
  assert.deepEqual(apply.petProxy(), { mode: "system", proxyUrl: "", bypass: "" });
  calls.length = 0;
  assert.equal(await apply({ mode: "direct", proxyUrl: "", bypass: "" }), true);
  assert.ok(calls.every(({ config }) => config.mode === "direct"));
  assert.deepEqual(apply.petProxy(), { mode: "direct", proxyUrl: "", bypass: "" });
});

test("Electron bypasses a 504 gateway for the local shell and preserves in-flight chunks on proxy changes", {
  skip: process.platform !== "win32", timeout: 40000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-proxy-electron-"));
  t.after(async () => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep) && root.split(sep).at(-1).startsWith("piora-proxy-electron-"));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const main = await readFile(new URL("../desktop/src/main.ts", import.meta.url), "utf8");
  const source = ts.transpileModule(main.slice(main.indexOf("function parseDesktopNetworkProxySettings("), main.indexOf("function registerNetworkProxyHandler(")), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const probe = async function (source) {
    const assert = require("node:assert/strict");
    const { app, BrowserWindow, session } = require("electron");
    const { createServer } = require("node:http");
    const { join } = require("node:path");
    app.setPath("userData", join(__dirname, "user-data"));
    require("node:fs").mkdirSync(app.getPath("userData"), { recursive: true });
    app.on("window-all-closed", () => {});
    console.log("PROXY_WAITING_FOR_ELECTRON");
    await app.whenReady();
    const updater = session.fromPartition("proxy-updater-fixture");
    const shell = session.fromPartition("proxy-fixture");
    const intercepted = [];
    const gateway = createServer((req, res) => {
      intercepted.push(req.url);
      res.writeHead(504, { "Cache-Control": "no-store" });
      res.end("Gateway timeout");
    });
    await new Promise(resolve => gateway.listen(0, "127.0.0.1", resolve));
    // Simulate an inherited route that explicitly sends loopback to a gateway.
    // Never change the machine's proxy or contact a real PAC server.
    const inherited = { mode: "fixed_servers", proxyRules: "http://127.0.0.1:" + gateway.address().port, proxyBypassRules: "<-loopback>" };
    const withSystemRoute = target => ({
      setProxy: config => target.setProxy(config.mode === "system" ? inherited : config),
    });
    const sessions = { defaultSession: withSystemRoute(session.defaultSession), fromPartition: name => withSystemRoute(session.fromPartition(name)) };
    const apply = new Function("electronSession", "DESKTOP_PARTITION", "BROWSER_PARTITION", "autoUpdater", "logger", "desktopBrowserManager", "let dshPetProxy;" + source + ";return applyDesktopNetworkProxy;")(sessions, "proxy-fixture", "proxy-browser-fixture", { netSession: withSystemRoute(updater) }, { warn() {} });
    let scriptResponse, started;
    const server = createServer((request, response) => {
      response.setHeader("Cache-Control", "no-store");
      if (request.url === "/_next/static/chunks/blocked.js") {
        response.setHeader("Content-Type", "application/javascript");
        response.end("window.RECOVERED_CHUNK = true;");
      } else if (request.url === "/_next/static/chunks/lazy.js") {
        scriptResponse = response;
        response.setHeader("Content-Type", "application/javascript");
        response.write("// script is still arriving\n");
        started();
      } else {
        response.setHeader("Content-Type", "text/html");
        response.end('<main>Application shell</main>');
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const window = new BrowserWindow({ show: false, webPreferences: { partition: "proxy-fixture", sandbox: true } });
    try {
      const origin = "http://127.0.0.1:" + server.address().port;
      const probeUrl = origin + "/_next/static/chunks/blocked.js";
      await shell.setProxy(inherited);
      const blocked = await shell.fetch(probeUrl);
      assert.equal(blocked.status, 504);
      assert.equal(await blocked.text(), "Gateway timeout");
      assert.deepEqual(intercepted, [probeUrl]);
      const system = { mode: "system", proxyUrl: "", bypass: "" };
      assert.equal(await apply(system), true);
      const routes = new Map();
      const assertLoopback = async () => {
        for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
          const route = await shell.resolveProxy("http://" + host + ":" + server.address().port + "/_next/static/chunks/lazy.js");
          assert.equal(route, "DIRECT");
          routes.set(host, route);
        }
      };
      await assertLoopback();
      for (const settings of [
        { mode: "direct", proxyUrl: "", bypass: "" },
        { mode: "manual", proxyUrl: "http://127.0.0.1:9", bypass: "internal.test; <-loopback>" },
        system,
      ]) {
        console.log("PROXY_SCENARIO " + settings.mode);
        await window.loadURL(origin + "/");
        assert.equal(await window.webContents.executeJavaScript("document.body.innerText"), "Application shell");
        const requested = new Promise(resolve => { started = resolve; });
        const loaded = window.webContents.executeJavaScript(`new Promise(resolve => {
          const script = document.createElement('script');
          script.onload = () => resolve(window.STARTUP_CHUNK_LOADED === true);
          script.onerror = () => resolve(false);
          script.src = '/_next/static/chunks/lazy.js'; document.head.append(script);
        })`);
        await requested;
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(await apply(settings), true);
        await assertLoopback();
        for (const target of [session.defaultSession, shell, session.fromPartition("proxy-browser-fixture"), updater]) {
          if (settings.mode === "system" && target !== shell) assert.equal(await target.resolveProxy("https://target.invalid"), "PROXY 127.0.0.1:" + gateway.address().port);
          if (settings.mode === "manual") assert.equal(await target.resolveProxy("https://target.invalid"), "PROXY 127.0.0.1:9");
          if (settings.mode === "direct") assert.equal(await target.resolveProxy("https://target.invalid"), "DIRECT");
        }
        console.log("PROXY_APPLIED");
        scriptResponse.end("window.STARTUP_CHUNK_LOADED = true;");
        assert.equal(await loaded, true, settings.mode + " must not abort a loading chunk");
      }
      const retry = await shell.fetch(probeUrl);
      assert.equal(retry.status, 200);
      assert.equal(await retry.text(), "window.RECOVERED_CHUNK = true;");
      const executed = await window.webContents.executeJavaScript(`new Promise(resolve => {
        const script = document.createElement('script');
        script.onload = () => resolve(window.RECOVERED_CHUNK === true);
        script.onerror = () => resolve(false);
        script.src = '/_next/static/chunks/blocked.js'; document.head.append(script);
      })`);
      assert.equal(executed, true, "the previously blocked asset must execute after returning to system mode");
      assert.deepEqual(intercepted, [probeUrl], "no local UI or chunk request leaked to the gateway");
      if (process.env.PIORA_ISSUE_SCREENSHOTS) {
        const report = ["Electron  /  本机网关回归测试", probeUrl,
          "模拟网关    HTTP " + blocked.status, "跟随系统    HTTP " + retry.status,
          ...Array.from(routes, ([host, route]) => host + "    " + route),
          "window.RECOVERED_CHUNK    " + executed];
        await window.webContents.executeJavaScript(`document.body.style.cssText="padding:28px;background:#101c2c;color:#e2f6ff;font:18px/2.5 monospace;white-space:pre-wrap";document.body.textContent=${JSON.stringify(report.join("\n"))}`);
        await window.webContents.executeJavaScript("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
        const capture = await window.webContents.capturePage();
        require("node:fs").writeFileSync(join(process.env.PIORA_ISSUE_SCREENSHOTS, "877-electron.png"), capture.toPNG());
      }
      console.log("PROXY_ASSERTIONS_PASSED");
    } finally {
      window.destroy();
      gateway.closeAllConnections();
      await new Promise(resolve => gateway.close(resolve));
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  };
  await writeFile(join(root, "probe.cjs"), `(${probe.toString()})(${JSON.stringify(source)}).then(()=>require('electron').app.quit()).catch(error=>{console.error(error);require('electron').app.exit(1);});`);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require("electron"), [join(root, "probe.cjs")], { cwd: root, env, windowsHide: true, encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PROXY_ASSERTIONS_PASSED/);
});
