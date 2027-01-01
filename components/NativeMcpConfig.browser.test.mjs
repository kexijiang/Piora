import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
const require = createRequire(import.meta.url), repo = path.resolve(import.meta.dirname, "..");
const { webpack } = require("next/dist/compiled/webpack/webpack.js");

test("native MCP configuration shows live ownership, explicit connection actions and private scoped configuration", { timeout: 180000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-native-mcp-ui-")); let browser;
  t.after(async () => { await browser?.close(); await rm(root, { recursive: true, force: true }); });
  await writeFile(path.join(root, "loader.cjs"), `const ts=require(${JSON.stringify(require.resolve("typescript"))});module.exports=s=>ts.transpileModule(s,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText`);
  await writeFile(path.join(root, "css.cjs"), 'module.exports=s=>"export default "+JSON.stringify(Object.fromEntries([...s.matchAll(/\\.([a-zA-Z][\\w-]*)/g)].map(m=>[m[1],m[1]])))');
  await writeFile(path.join(root, "stubs.tsx"), `import {nativeMcpEn} from "@/lib/i18n/messages/native-mcp";export const useI18n=()=>({t:(key,params={})=>{const text=({...nativeMcpEn,"i18n.loading":"Loading","i18n.save":"Save","i18n.reloadSession":"Reload task"})[key];if(!text)throw Error("Missing translation "+key);return text.replace(/\\{([\\w.-]+)\\}/g,(token,name)=>params[name]??token)}});export const sendAgentCommand=async(id,command)=>{window.commands.push({id,command});await window.onFixtureCommand?.(command);};`);
  await writeFile(path.join(root, "entry.tsx"), `
    import React,{useState} from "react";
    import {createRoot} from "react-dom/client";
    import {NativeMcpConfig} from "@/components/NativeMcpConfig";
    import {SettingsRow} from "@/components/settings/SettingsPrimitives";
    function Fixture(){
      const[session,setSession]=useState("fixture-session");
      const[open,setOpen]=useState(true);
      window.setFixtureOpen=setOpen;window.setFixtureSession=setSession;window.reloadEvents??=0;
      return open ? <>
        <NativeMcpConfig cwd="/fixture-workspace" sessionId={session} onReloaded={()=>window.reloadEvents++} onOpenProjectTools={server=>window.toolsFocus=server}/>
        <div id="feedback-fixture" style={{maxWidth:620}}>
          <SettingsRow title="Private token" description="Feedback credentials">
            <div style={{display:'flex',gap:8,flexWrap:'wrap',width:255}}>
              <input type="password" className="input" style={{width:'100%'}}/>
              {['Save token','Generate','Remove'].map(label=><button key={label} className="button">{label}</button>)}
            </div>
          </SettingsRow>
        </div>
      </> : null;
    }
    createRoot(document.getElementById("root")).render(<Fixture/>);`);
  const compiler = webpack({ mode: "development", target: "web", devtool: false, entry: path.join(root, "entry.tsx"), output: { path: root, filename: "bundle.js" }, resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.join(repo, "node_modules")], alias: { "@/hooks/useI18n": path.join(root, "stubs.tsx"), "@/lib/agent-client": path.join(root, "stubs.tsx"), "@": repo } }, module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: path.join(root, "loader.cjs") }, { test: /\.css$/, use: path.join(root, "css.cjs") }] } });
  await new Promise((resolve, reject) => compiler.run((error, stats) => compiler.close(() => error || stats.hasErrors() ? reject(error || Error(stats.toString({ all: false, errors: true }))) : resolve())));
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chromium", headless: true, ...(process.env.PIORA_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.PIORA_TEST_BROWSER_EXECUTABLE } : {}) });
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } }), errors = [], mutations = [];
  const theme = await readFile(path.join(repo, "app/globals.css"), "utf8");
  const settings = await readFile(path.join(repo, "components/SettingsDialog.module.css"), "utf8");
  const css = theme.slice(theme.indexOf(":root {"), theme.indexOf("html.dark {"))
    + settings.slice(settings.indexOf(".dialog {"), settings.indexOf(":global(html.dark)"))
    + "body{margin:0;padding:16px;font:var(--text-sm) var(--ui-font-family);color:var(--text)}body>.dialog{height:auto;overflow:visible}button,input,textarea{font:inherit}"
    + (await readFile(path.join(repo, "components/settings/SettingsPrimitives.module.css"), "utf8"))
    + (await readFile(path.join(repo, "components/PluginsConfig.module.css"), "utf8"));
  let pendingPut, releasePut;
  t.after(() => releasePut?.());
  page.on("pageerror", error => errors.push(error.message)); await page.addInitScript(() => { window.commands = []; });
  const state = { enabled: false, projectTrusted: false, owner: "native", live: true, reloadRequired: false, diagnostics: [],
    paths: { global: "/fixture-agent/mcp.json", preferences: "/fixture-agent/piora/mcp-native.json" },
    servers: [{ name: "fixture-http", source: "/fixture-agent/mcp.json", scope: "global", enabled: true, exposure: "codemode", transport: "http", signIn: "oauth", endpoint: "https://fixture.invalid", state: "needs-auth", tools: [], resources: false }] };
  await page.route("http://fixture.local/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/") { await route.fulfill({ contentType: "text/html", body: '<meta charset="utf-8"><style>*{box-sizing:border-box}' + css + '</style><div class="dialog" id="root"></div><script src="/bundle.js"></script>' }); return; }
    if (url.pathname === "/bundle.js") { await route.fulfill({ contentType: "application/javascript", body: await readFile(path.join(root, "bundle.js"), "utf8") }); return; }
    if (url.pathname === "/fixture-reloaded") { state.reloadRequired = false; state.servers[0].configurationCurrent = true; await route.fulfill({ json: {} }); return; }
    if (url.pathname === "/api/mcp") {
      if (route.request().method() === "PUT") { const body = route.request().postDataJSON(); mutations.push(body); state.reloadRequired = true; if (body.action === "integration") state.enabled = body.enabled; if (body.action === "server" && body.name === "fixture-http") {
        const server = state.servers[0];
        if (body.restoreInheritance) { delete server.override; Object.assign(server, server.globalSettings); }
        else { server.exposure = body.exposure ?? server.exposure; if (body.scope === "project") server.override = "/fixture-workspace/.pi/mcp.json"; }
      } }
      if (route.request().method() === "PUT" && pendingPut) await pendingPut;
      await route.fulfill({ json: state }); return;
    }
    await route.fulfill({ status: 404, body: "fixture" });
  });
  await page.goto("http://fixture.local/");
  const panel = page.locator("[data-native-mcp-settings]");
  const exposure = page.getByRole("group", { name: "fixture-http Tool exposure" });
  const editScope = page.getByRole("group", { name: "fixture-http Apply changes to" });
  const discoverOnDemand = exposure.getByRole("button", { name: "Discover on demand", exact: true });
  await page.evaluate(() => { window.onFixtureCommand = async command => { if (command.type === "reload") await fetch("/fixture-reloaded"); }; }); await page.getByText("Sign-in required", { exact: true }).waitFor();
  const scopeRowAlignment = await editScope.evaluate(group => {
    const { children: [copy, controls] } = group.closest(".row");
    return Math.abs(copy.getBoundingClientRect().top - controls.getBoundingClientRect().top);
  });
  assert.ok(scopeRowAlignment <= 1, "settings copy and the controls share a top edge");
  const switchRowAlignment = await page.getByRole("switch", { name: "fixture-http Server enabled" }).evaluate(button => {
    const { children: [copy, controls] } = button.closest(".row");
    const center = element => element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2;
    return Math.abs(center(copy) - center(controls));
  });
  assert.ok(switchRowAlignment <= 1, "a standalone switch and its single-line label stay centered");
  const wrapped = await page.locator("#feedback-fixture").evaluate(container => {
    const top = selector => container.querySelector(selector).getBoundingClientRect().top;
    return { difference: Math.abs(top(".rowTitle") - top("input")), wrapped: top("button") > top("input") };
  });
  assert.ok(wrapped.wrapped && wrapped.difference <= 1, "a wrapped token control stays aligned with the title");
  await page.getByText("Configuration files", { exact: true }).click();
  await page.getByText("/fixture-agent/piora/mcp-native.json", { exact: true }).waitFor();
  await page.getByText("/fixture-agent/mcp.json", { exact: true }).waitFor();
  await page.getByText(/Codemode is the default/).waitFor();
  await page.getByText("Enable native MCP connections first.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Sign in", exact: true }).isDisabled(), true);
  await page.getByRole("switch", { name: "Enable native MCP connections", exact: true }).click();
  await page.getByRole("switch", { name: "Enable native MCP connections", checked: true, exact: true }).waitFor();
  await page.getByRole("button", { name: "Reload task", exact: true }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  assert.deepEqual((await page.evaluate(() => window.commands)).map(c => c.command), [{ type: "reload" }, { type: "prompt", message: "/mcp login fixture-http" }, { type: "prompt", message: "/mcp reconnect fixture-http" }]);
  await discoverOnDemand.click();
  state.servers[0].configurationCurrent = false;
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByText("Saved configuration differs from the live connection. Calls are revoked until reload.", { exact: true }).waitFor();
  await page.evaluate(() => window.setFixtureOpen(false));
  await panel.waitFor({ state: "detached" });
  await page.evaluate(() => window.setFixtureOpen(true));
  await page.getByRole("button", { name: "Reload task", exact: true }).waitFor();
  assert.equal(await discoverOnDemand.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Reload task", exact: true }).click();
  await page.getByRole("button", { name: "Reload task", exact: true }).waitFor({ state: "detached" });
  await page.evaluate(() => window.setFixtureOpen(false));
  await panel.waitFor({ state: "detached" });
  await page.evaluate(() => window.setFixtureOpen(true));
  await page.getByRole("button", { name: "Refresh status", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Reload task", exact: true }).count(), 0);
  assert.equal(await page.getByText("Native MCP connections and tools follow Pi defaults. Settings → Project tools can restrict individual tools and server resources.", { exact: true }).count(), 1);
  const openRawJson = async () => {
    await page.getByText("Advanced: raw JSON", { exact: true }).click();
    const rawToggle = page.getByRole("switch", { name: "Submit raw JSON", exact: true });
    if ((await rawToggle.getAttribute("aria-checked")) !== "true") await rawToggle.click();
  };
  await openRawJson();
  await page.getByLabel("Server name", { exact: true }).fill("fixture-private");
  const editor = page.getByLabel("Server definition (strict JSON)", { exact: true });
  await editor.fill('{"url":"https://fixture.invalid/mcp","headers":{"Authorization":"FIXTURE_PRIVATE_HEADER"},"enabled":false}');
  assert.equal(await page.locator("form").getByRole("group", { name: "Scope", exact: true }).getByRole("button", { name: "Current project", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("textarea").value === "");
  assert.ok(mutations.some(m => m.config?.headers?.Authorization === "FIXTURE_PRIVATE_HEADER" && m.scope === "global"));
  assert.equal(await page.getByText("FIXTURE_PRIVATE_HEADER", { exact: false }).count(), 0);
  for (const [revoked, hint] of [
    [{ enabled: false }, "Enable this server and reload the task."],
    [{ state: "approval-required" }, "Allow this extension server to connect, then reload the task."],
    [{ configurationCurrent: false }, "Reload the task to use the updated configuration."],
    [{ connectionAuthorized: false }, "This task cannot use the saved server configuration. Check it and reload the task."],
    [{ approvalRequired: true }, "Allow this extension server to connect, then reload the task."],
    [{ state: "closed" }, "This connection has closed. Reload the task."],
  ]) {
    const previous = { ...state.servers[0] }; Object.assign(state.servers[0], revoked);
    await page.getByRole("button", { name: "Refresh status", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].filter(button => ["Reconnect", "Sign in"].includes(button.textContent)).every(button => button.disabled));
    await page.getByText(hint, { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Reconnect", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Sign in", exact: true }).isDisabled(), true);
    state.servers[0] = previous;
  }
  state.servers[0].configurationCurrent = true; state.servers[0].connectionAuthorized = true;
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByRole("button", { name: "Reconnect", exact: true }).waitFor();
  const commandsBefore = (await page.evaluate(() => window.commands)).length;
  const reloadEventsBefore = await page.evaluate(() => window.reloadEvents);
  await page.evaluate(() => {
    window.onFixtureCommand = () => new Promise(resolve => { window.releaseFixtureCommand = resolve; });
    const button = [...document.querySelectorAll("button")].find(button => button.textContent === "Reload task");
    button.click(); button.click();
  });
  await page.waitForFunction(count => window.commands.length === count + 1, commandsBefore);
  assert.equal((await page.evaluate(() => window.commands)).length, commandsBefore + 1);
  await page.evaluate(() => window.setFixtureOpen(false));
  await panel.waitFor({ state: "detached" });
  await page.evaluate(() => window.setFixtureOpen(true));
  await page.getByRole("button", { name: "Reload task", exact: true }).waitFor();
  await page.evaluate(() => window.releaseFixtureCommand());
  assert.equal(await page.evaluate(() => window.reloadEvents), reloadEventsBefore);
  pendingPut = new Promise(resolve => { releasePut = resolve; });
  const putsBefore = mutations.length;
  const savedResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/mcp" && response.request().method() === "PUT");
  await openRawJson();
  await page.getByLabel("Server name", { exact: true }).fill("pending-server");
  await editor.fill('{"command":"node","enabled":false}');
  await page.evaluate(() => { const form = document.querySelector("form"); form.requestSubmit(); form.requestSubmit(); });
  await page.waitForFunction(() => document.querySelector('button[type="submit"]').disabled);
  await page.getByRole("button", { name: "Refresh status", exact: true }).waitFor();
  await page.evaluate(() => window.setFixtureOpen(false));
  await panel.waitFor({ state: "detached" });
  await page.evaluate(() => window.setFixtureOpen(true));
  await page.getByRole("button", { name: "Refresh status", exact: true }).waitFor();
  await openRawJson();
  await page.getByLabel("Server name", { exact: true }).fill("fresh-name");
  await editor.fill('{"command":"fresh-editor","enabled":false}');
  releasePut(); pendingPut = undefined;
  await (await savedResponse).finished();
  // A subsequent status refresh settles after the delayed response; old saves
  // must not clear the newly mounted editor or enqueue a duplicate operation.
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('button[type="submit"]').disabled);
  assert.equal(mutations.length, putsBefore + 1);
  assert.equal(await editor.inputValue(), '{"command":"fresh-editor","enabled":false}');
  assert.equal(await page.getByRole("alert").count(), 0);
  state.projectTrusted = true; state.servers[0].globalSettings = { enabled: true, exposure: "deferred" };
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByRole("button", { name: "Create project override", exact: true }).click();
  await page.getByRole("button", { name: "Restore global inheritance", exact: true }).waitFor();
  assert.equal(await editScope.getByRole("button", { name: "Only this project" }).getAttribute("aria-pressed"), "true");
  await exposure.getByRole("button", { name: "Hidden", exact: true }).click();
  await page.getByText("Effective in this project: Enabled · Hidden · Source: Project", { exact: true }).waitFor();
  assert.deepEqual(mutations.at(-1), { cwd: "/fixture-workspace", sessionId: "fixture-session", action: "server", scope: "project", name: "fixture-http", exposure: "hidden" });
  await editScope.getByRole("button", { name: "Global defaults (all projects)", exact: true }).click();
  assert.equal(await discoverOnDemand.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "Restore global inheritance", exact: true }).click();
  await page.getByRole("button", { name: "Create project override", exact: true }).waitFor();
  assert.equal(mutations.at(-1).restoreInheritance, true);
  await page.getByRole("button", { name: "Open project tools", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.toolsFocus), { name: "fixture-http", toolNames: [] });
  state.owner = "replacement"; state.reloadRequired = false;
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByText("Configuration files", { exact: true }).click();
  await page.getByText("Connection owner: Replacement extension", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Reconnect", exact: true }).isDisabled(), true);
  await page.getByText(/Native MCP did not start with this task/).waitFor();
  await page.evaluate(() => { window.onFixtureCommand = null; });
  state.owner = "native";
  state.servers[0].signIn = "cookie";
  await page.getByRole("button", { name: "Reload task", exact: true }).click();
  await page.getByText(/This server uses a Cookie header/).waitFor();
  assert.equal(await page.getByRole("button", { name: /Sign in|Try OAuth sign-in/ }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Reconnect", exact: true }).isEnabled(), true);
  if (process.env.PIORA_TEST_SCREENSHOT) await panel.screenshot({ path: process.env.PIORA_TEST_SCREENSHOT.replace(/\.png$/, "-cookie.png") });
  assert.deepEqual((await page.evaluate(() => window.commands.at(-1))).command, { type: "reload" });
  state.servers[0].signIn = "discover";
  state.servers[0].commandIssue = "metadata";
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByRole("button", { name: "Try OAuth sign-in", exact: true }).waitFor();
  await page.getByRole("alert").filter({ hasText: "OAuth discovery failed" }).waitFor();
  delete state.servers[0].commandIssue;
  state.running = true;
  await page.getByRole("button", { name: "Refresh status", exact: true }).click();
  await page.getByText("Wait for the task to finish before changing the connection.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Reconnect", exact: true }).isDisabled(), true);
  state.running = false;
  state.live = false; state.owner = "not-started";
  await page.evaluate(() => window.setFixtureSession(null)); await page.getByText("Configuration only. Open a normal task to see actual connection status.", { exact: true }).waitFor();
  await page.setViewportSize({ width: 420, height: 900 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (process.env.PIORA_TEST_SCREENSHOT) await page.screenshot({ path: process.env.PIORA_TEST_SCREENSHOT, fullPage: true });
  assert.deepEqual(errors, []);
});
