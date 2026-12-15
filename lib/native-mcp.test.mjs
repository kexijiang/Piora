import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createJiti } from "jiti";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Type } from "typebox";
import { createAssistantMessageEventStream, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSessionServices, createAgentSessionFromServices, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createFixtureServer } from "./native-mcp-fixture.mjs";
import { StreamableHttpTransport, McpHttpError } from "@earendil-works/pi-mcp";
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const { NativeMcpController } = await jiti.import("./native-mcp.ts");
const cfg = await jiti.import("./native-mcp-config.ts");
const { AgentSessionWrapper } = await jiti.import("./rpc-manager.ts");
const caps = await jiti.import("./session-capabilities.ts");
const usage = { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const wait = async predicate => { const limit = Date.now() + 12000; while (!predicate()) { if (Date.now() > limit) throw new Error("Timed out waiting for native MCP boundary"); await new Promise(r => setTimeout(r, 15)); } };

async function httpFixture(t, state = { calls: [], cancelled: 0, withdrawn: false }) {
  const peers = new Map();
  const http = createServer(async (req, res) => {
    state.requests ??= []; state.requests.push({ method: req.method, url: req.url });
    state.secretEcho = [req.headers.authorization, req.headers.authorization?.replace(/^Bearer /i, ""), req.headers["x-fixture-secret"], new URL(req.url, "http://fixture.local").searchParams.get("api_key")].filter(Boolean).join(" | ");
    if (state.oauth) {
      const origin = `http://127.0.0.1:${http.address().port}`;
      const json = (value, status = 200, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
      if (req.url.startsWith("/.well-known/oauth-protected-resource")) { json({ resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read", "write"] }); return; }
      if (state.incompleteMetadata && req.url.startsWith("/.well-known/")) { json({ issuer: origin, note: "PRIVATE_METADATA" }); return; }
      if (req.url.startsWith("/.well-known/")) { json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post", "none"] }); return; }
      if (req.url === "/token") {
        let text = ""; for await (const chunk of req) text += chunk;
        const args = new URLSearchParams(text); state.tokenRequests.push(Object.fromEntries(args));
        if (args.get("grant_type") === "refresh_token") state.refreshes++;
        state.token = `fixture-access-${state.tokenRequests.length}`; state.expired = false;
        json({ access_token: state.token, refresh_token: `fixture-refresh-${state.tokenRequests.length}`, token_type: "Bearer", expires_in: 3600, scope: state.requestedScope ?? "read" }); return;
      }
      if (req.headers.authorization !== `Bearer ${state.token}` || state.expired || state.requireWrite) {
        const scope = state.requireWrite ? ', error="insufficient_scope", scope="write"' : "";
        json({ error: "Fixture authorization required", secret: state.token }, state.requireWrite ? 403 : 401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"${scope}` }); return;
      }
    }
    const existing = peers.get(req.headers["mcp-session-id"]);
    if (existing) {
      let body; if (req.method === "POST") { let text = ""; for await (const chunk of req) text += chunk; body = JSON.parse(text); }
      if (body?.method === "tools/call" && state.failureResponse) {
        const error = `PUBLIC_HTTP_ERROR ${state.secretEcho}`;
        res.writeHead(state.failureResponse === "http" ? 500 : 200, { "content-type": "application/json" });
        res.end(state.failureResponse === "http" ? error : JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32603, message: error, data: { nested: { detail: state.secretEcho } } } })); return;
      }
      await existing.transport.handleRequest(req, res, body); return;
    }
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    let text = ""; for await (const chunk of req) text += chunk;
    const server = createFixtureServer(state);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, enableJsonResponse: false,
      onsessioninitialized: id => peers.set(id, { server, transport }) });
    await server.connect(transport);
    await transport.handleRequest(req, res, JSON.parse(text));
  });
  await new Promise(resolve => http.listen(0, "127.0.0.1", resolve));
  t.after(async () => { for (const peer of peers.values()) await peer.server.close(); http.closeAllConnections(); await new Promise(r => http.close(r)); });
  return { state, url: `http://127.0.0.1:${http.address().port}/mcp` };
}

async function fixture(t, servers, { enabled, mcpSettings = {}, settings = {}, extension = () => {}, controllerOptions, policy, profile = "normal", notes = false, toolNameCeiling, projectManaged = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "piora-native-mcp-"));
  const cwd = join(root, "workspace"), agentDir = join(root, "agent");
  await mkdir(cwd); await mkdir(agentDir);
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR = agentDir;
  if (enabled !== undefined) cfg.writeNativeMcpPreferences(agentDir, { enabled, approvedRegistered: [] });
  await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
  await writeFile(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: servers, ...mcpSettings }));
  const sessions = [], requests = [], calls = [], events = []; let ordinaryCalls = 0;
  const create = async (manager, suppliedPolicy = policy) => {
    const control = new NativeMcpController(cwd, agentDir, controllerOptions);
    const services = await createAgentSessionServices({ cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir), resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [...control.factories, pi => {
        pi.registerProvider("mcp-fixture", { api: "mcp-fixture", baseUrl: "https://unused.invalid", apiKey: "local-fixture", models: [{ id: "model", name: "Controlled MCP fixture", reasoning: false, input: ["text", "image"], contextWindow: 128000, maxTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }], streamSimple(model, context) {
          requests.push({ messages: structuredClone(context.messages), tools: getCurrentTools(context.messages) });
          const content = calls.shift() ?? [{ type: "text", text: "FIXTURE_DONE" }];
          const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content, timestamp: Date.now(), usage, stopReason: content.some(c => c.type === "toolCall") ? "toolUse" : "stop" };
          const stream = createAssistantMessageEventStream();
          queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason: message.stopReason, message }); });
          return stream;
        } });
        pi.registerTool({ name: "ordinary_probe", label: "Ordinary fixture", description: "An ordinary Piora extension tool", parameters: Type.Object({}), execute: async () => { ordinaryCalls++; return { content: [{ type: "text", text: "ORDINARY_EXECUTED" }] }; } });
        extension(pi);
      }],
    } });
    manager ??= SessionManager.create(cwd, join(agentDir, "sessions"));
    if (notes) manager.appendCustomEntry("piora-remote-policy", { policy: "notes" });
    const { session } = await createAgentSessionFromServices({ services, sessionManager: manager, model: services.modelRuntime.getModel("mcp-fixture", "model") });
    const wrapper = new AgentSessionWrapper(session, profile, { policy: suppliedPolicy, nativeMcp: control, toolNameCeiling, projectManaged });
    control.bind(name => wrapper.isToolAllowedByCapability(name), server => wrapper.isMcpResourceServerAllowed(server), () => wrapper.refreshNativeMcpCapabilities());
    sessions.push({ session, wrapper, control });
    session.setAutoRetryEnabled(false); session.setAutoCompactionEnabled(false);
    session.subscribe(event => events.push(event));
    wrapper.onEvent(event => { if (event.type === "extension_ui_request" || event.type === "extension_error") events.push(event); });
    wrapper.initializeSessionCapabilities(); wrapper.start(); wrapper.beginExtensionBinding(); await wrapper.waitUntilReady();
    return { session, wrapper, control };
  };
  t.after(async () => { if (t.passed === false) console.error("Native MCP fixture diagnosis", JSON.stringify(sessions.map(s => ({ status: s.control.snapshot(), tools: s.session.getAllTools().map(t => t.name) }))), events.filter(e => e.type === "extension_error" || e.type === "extension_ui_request")); for (const { session, wrapper } of sessions) { wrapper.destroy(); await wrapper.shutdownForFileMutation(); await session.abort(); session.dispose(); } await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgentDir; });
  let id = 0;
  const run = async (f, name, args = {}) => { calls.push([{ type: "toolCall", id: `fixture-${++id}`, name, arguments: args }]); await f.session.prompt("LOCAL_MCP_TEST"); return f.session.agent.state.messages.filter(m => m.role === "toolResult").at(-1); };
  const grant = (f, names, resources = []) => f.wrapper.send({ type: "set_capabilities", preset: "custom", enabledCapabilityIds: [...names.map(n => `tool:${n}`), ...resources.map(n => `mcp-resource:${n}`)] });
  return { create, run, grant, requests, calls, events, agentDir, cwd, ordinaryCalls: () => ordinaryCalls };
}
const stdio = exposure => ({ command: process.execPath, args: [resolve("lib/native-mcp-fixture.mjs")], exposure });

test("native stdio preserves structured/image/error output and blocks disabled direct and nested calls", async t => {
  const f = await fixture(t, { local: stdio("direct") }); const a = await f.create();
  await wait(() => a.control.snapshot().servers[0]?.tools.length === 5);
  assert.equal(a.control.snapshot().owner, "native");
  const echo = "mcp__local__echo", image = "mcp__local__image", fail = "mcp__local__fail";
  assert.equal(a.wrapper.isToolAllowedByCapability(echo), true);
  await f.grant(a, []);
  assert.equal(a.wrapper.isToolAllowedByCapability(echo), false);
  assert.equal((await f.run(a, echo, { value: "DENIED" })).isError, true);
  await f.grant(a, [echo, image, fail, "codemode"]);
  await f.run(a, echo, { value: "STRUCTURED" });
  const structured = f.events.filter(e => e.type === "tool_execution_end" && e.toolName === echo).at(-1).result;
  assert.deepEqual(structured.structuredContent.structuredContent, { value: "STRUCTURED" });
  const picture = await f.run(a, image); assert.ok(picture.content.some(c => c.type === "image" && c.mimeType === "image/png"));
  assert.equal((await f.run(a, fail)).isError, true);
  const nested = await f.run(a, "codemode", { code: 'text(await tools.mcp__local__echo({value:"NESTED_ALLOWED"})); try { await tools.ordinary_probe({}); } catch(e) { text("NESTED_DENIED"); } text(typeof models.getModelsOfType); text((await models.getModelsOfType("chat")).length);' });
  assert.match(JSON.stringify(nested), /NESTED_ALLOWED/); assert.match(JSON.stringify(nested), /NESTED_DENIED/);
  assert.match(JSON.stringify(nested), /function/); assert.equal(f.ordinaryCalls(), 0);
  const nestedEvents = f.events.filter(e => e.type === "tool_execution_start" && e.toolName === echo);
  assert.ok(nestedEvents.some(e => typeof e.parentToolCallId === "string"), JSON.stringify(nestedEvents));
  await f.grant(a, ["codemode"]);
  const denied = await f.run(a, "codemode", { code: 'try { await tools.mcp__local__echo({value:"DENIED_AGAIN"}); } catch(e) { text("REVOKED"); }' });
  assert.match(JSON.stringify(denied), /REVOKED/);
});

test("Pi activates codemode and search automatically without a second tool grant", async t => {
  const f = await fixture(t, { script: stdio("codemode"), deferred: stdio("deferred") }); const a = await f.create();
  await wait(() => a.control.snapshot().servers.every(server => server.tools.length));
  await wait(() => a.session.getActiveToolNames().includes("codemode") && a.session.getActiveToolNames().includes("tool_search"));
  assert.equal(a.control.snapshot().enabled, true);
  const script = await f.run(a, "codemode", { code: 'text(await tools.mcp__script__echo({value:"PI_AUTO_DEFAULT"})); text(typeof models.getModelsOfType); text((await models.getModelsOfType("chat")).map(m => m.id));' });
  assert.equal(script.isError, false, JSON.stringify(script));
  assert.match(JSON.stringify(script), /PI_AUTO_DEFAULT/); assert.match(JSON.stringify(script), /function/);
  assert.equal(a.session.getActiveToolNames().includes("mcp__script__echo"), false);
  await f.run(a, "tool_search", { query: "echo", limit: 10 });
  await wait(() => a.session.getActiveToolNames().includes("mcp__deferred__echo"));
  assert.equal((await f.run(a, "mcp__deferred__echo", { value: "DISCOVERED_DEFAULT" })).isError, false);
});

test("default codemode reaches the model and executes workspace tools without MCP servers", async t => {
  const f = await fixture(t, {});
  const a = await f.create();
  await writeFile(join(f.cwd, "codemode.txt"), "DEFAULT_CODEMODE_WORKSPACE_OK");
  assert.ok(a.session.getActiveToolNames().includes("codemode"));
  assert.equal(a.session.getActiveToolNames().includes("tool_search"), false);
  const result = await f.run(a, "codemode", { code: 'text(await tools.read({path:"codemode.txt"})); text(typeof models.getModelsOfType);' });
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(JSON.stringify(result), /DEFAULT_CODEMODE_WORKSPACE_OK/);
  assert.match(JSON.stringify(result), /function/);
  assert.ok(f.requests[0].tools.some(tool => tool.name === "codemode"));
  assert.ok(f.events.some(event => event.type === "tool_execution_start" && event.toolName === "read" && event.parentToolCallId === "fixture-1"));

  await f.grant(a, ["read"]);
  assert.equal(a.session.getActiveToolNames().includes("codemode"), false);
  const disabled = await f.run(a, "codemode", { code: 'text("DISABLED_CODEMODE_EXECUTED");' });
  assert.equal(disabled.isError, true);
  assert.doesNotMatch(JSON.stringify(disabled.content), /DISABLED_CODEMODE_EXECUTED/);
  assert.equal(f.requests.at(-1).tools.some(tool => tool.name === "codemode"), false);
});

test("MCP autoEnableCodemode:false does not disable Piora's default codemode tool", async t => {
  for (const settings of [{}, { defaultTools: ["codemode"] }]) await t.test(JSON.stringify(settings), async t => {
    const f = await fixture(t, { script: stdio("codemode") }, { settings, mcpSettings: { autoEnableCodemode: false } });
    const a = await f.create(); await wait(() => a.control.snapshot().servers[0]?.tools.length);
    assert.ok(a.session.getActiveToolNames().includes("codemode"));
    assert.equal(a.wrapper.isToolAllowedByCapability("mcp__script__echo"), true);
    await f.grant(a, ["mcp__script__echo"]);
    assert.equal(a.session.getActiveToolNames().includes("codemode"), false);
  });
});

test("default MCP resources support Pi aggregate listing without extra per-server grants", async t => {
  const http = await httpFixture(t);
  const f = await fixture(t, { first: { url: http.url, exposure: "direct" }, second: { url: http.url, exposure: "direct" } });
  const a = await f.create(); await wait(() => a.control.snapshot().servers.every(server => server.resources && server.tools.length));
  const result = await f.run(a, "list_mcp_resources", {});
  assert.equal(result.isError, false, JSON.stringify(result));
  assert.match(JSON.stringify(result), /FIXTURE_PRIVATE_RESOURCE/);
  assert.equal(a.wrapper.getSessionCapabilities().items.filter(item => item.id.startsWith("mcp-resource:") && item.enabled).length, 2);
});

test("stateless resource-only HTTP discovery exposes status without granting access", async t => {
  const protocol = "2026-07-28", requests = [];
  const http = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    let body = ""; for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body);
    requests.push({ method, protocol: req.headers["mcp-protocol-version"], mcpMethod: req.headers["mcp-method"], session: req.headers["mcp-session-id"] });
    const result = method === "server/discover" ? { supportedVersions: [protocol], capabilities: { resources: {} } }
      : method === "resources/list" ? { resources: [{ uri: "fixture://stateless", name: "STATELESS_FIXTURE_RESOURCE" }] } : undefined;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
  });
  await new Promise(r => http.listen(0, "127.0.0.1", r));
  t.after(async () => { http.closeAllConnections(); await new Promise(r => http.close(r)); });
  const f = await fixture(t, { automatic: { url: `http://127.0.0.1:${http.address().port}/auto` },
    explicit: { url: `http://127.0.0.1:${http.address().port}/explicit`, protocol, exposure: "direct" } });
  const a = await f.create();
  await wait(() => a.control.snapshot().servers.length === 2 &&
    a.control.snapshot().servers.every(s => s.state === "connected" && s.resources && !s.tools.length));
  assert.equal(requests.filter(r => r.method === "initialize").length, 1);
  const discoveries = requests.filter(r => r.method === "server/discover");
  assert.equal(discoveries.length, 2);
  assert.ok(discoveries.every(r => r.protocol === protocol && r.mcpMethod === r.method && !r.session));
  assert.ok(!requests.some(r => r.method === "tools/list"));
  await f.grant(a, ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"], ["explicit"]);
  await wait(() => a.session.getActiveToolNames().includes("list_mcp_resources"));
  assert.match(JSON.stringify(await f.run(a, "list_mcp_resources", { server: "explicit" })), /STATELESS_FIXTURE_RESOURCE/);
  const count = requests.length;
  await f.grant(a, ["list_mcp_resources"]);
  assert.equal((await f.run(a, "list_mcp_resources", { server: "explicit" })).isError, true);
  assert.equal(requests.length, count);
});

test("stateless stdio reports resource-only status with the managed transport", async t => {
  const fixtureDir = await mkdtemp(join(tmpdir(), "piora-stateless-stdio-"));
  t.after(() => rm(fixtureDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const server = join(fixtureDir, "server.mjs");
  await writeFile(server, `
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === "server/discover"
        ? { supportedVersions: ["2026-07-28"], capabilities: { resources: {} } }
        : method === "resources/list" ? { resources: [{ uri: "fixture://stdio", name: "STATELESS_STDIO_RESOURCE" }] } : undefined;
      console.log(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
    }
  `);
  const f = await fixture(t, { stateless: { command: process.execPath, args: [server], exposure: "direct" } });
  const a = await f.create();
  await wait(() => a.control.snapshot().servers.some(s =>
    s.name === "stateless" && s.state === "connected" && s.resources && !s.tools.length));
  await f.grant(a, ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"], ["stateless"]);
  await wait(() => a.session.getActiveToolNames().includes("list_mcp_resources"));
  assert.match(JSON.stringify(await f.run(a, "list_mcp_resources", { server: "stateless" })), /STATELESS_STDIO_RESOURCE/);
});

test("native HTTP resources require the chosen server capability and cannot aggregate across servers", async t => {
  const http = await httpFixture(t);
  const f = await fixture(t, { allowed: { url: http.url, exposure: "direct" }, other: { url: http.url, exposure: "codemode" } }); const a = await f.create();
  await wait(() => a.control.snapshot().servers.length === 2 && a.control.snapshot().servers.every(s => s.resources && s.tools.length));
  await f.grant(a, ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource", "codemode"], ["allowed"]);
  assert.match(JSON.stringify(await f.run(a, "list_mcp_resources", { server: "allowed" })), /FIXTURE_PRIVATE_RESOURCE/);
  assert.match(JSON.stringify(await f.run(a, "read_mcp_resource", { server: "allowed", uri: "fixture://private" })), /FIXTURE_RESOURCE_CONTENT/);
  const count = http.state.calls.length;
  assert.equal((await f.run(a, "list_mcp_resources", {})).isError, true);
  assert.equal((await f.run(a, "list_mcp_resources", { server: "other" })).isError, true);
  const nested = await f.run(a, "codemode", { code: 'try { await tools.read_mcp_resource({server:"other",uri:"fixture://private"}); } catch(e) { text("CROSS_SERVER_DENIED"); }' });
  assert.match(JSON.stringify(nested), /CROSS_SERVER_DENIED/); assert.equal(http.state.calls.length, count);
  assert.equal(a.wrapper.getSessionCapabilities().items.filter(i => i.id.startsWith("mcp-resource:") && i.enabled).length, 1);
});

test("native exposure modes retain saved asynchronous grants, deny newly discovered tools and hide withdrawn tools", async t => {
  let release; const discoveryGate = new Promise(r => { release = r; }); t.after(() => release());
  const http = await httpFixture(t, { calls: [], cancelled: 0, withdrawn: false, discoveryGate });
  const initial = { version: 1, revision: 3, preset: "custom", enabledCapabilityIds: ["tool:mcp__late__echo", "tool:codemode", "tool:tool_search"], knownCapabilityIds: ["tool:mcp__late__echo", "tool:codemode", "tool:tool_search"], updatedAt: new Date().toISOString() };
  const f = await fixture(t, { late: { url: http.url, exposure: "codemode" }, direct: stdio("direct"), deferred: stdio("deferred"), hidden: stdio("hidden") });
  const manager = SessionManager.create(f.cwd, join(f.agentDir, "sessions")); manager.appendCustomEntry(caps.SESSION_CAPABILITY_ENTRY_TYPE, initial);
  const a = await f.create(manager);
  assert.ok(a.wrapper.getSessionCapabilities().policy.enabledCapabilityIds.includes("tool:mcp__late__echo"));
  release(); await wait(() => a.control.snapshot().servers.length === 4 && a.control.snapshot().servers.every(s => s.tools.length));
  assert.equal(a.control.isAllowed("mcp__late__echo"), true);
  assert.equal(a.control.isAllowed("mcp__late__image"), false);
  assert.equal(a.control.isAllowed("mcp__hidden__echo"), false);
  assert.equal(a.session.getActiveToolNames().includes("mcp__late__echo"), false);
  assert.match(JSON.stringify(await f.run(a, "codemode", { code: 'text(await tools.mcp__late__echo({value:"RESTORED_ASYNC"}));' })), /RESTORED_ASYNC/);
  await f.grant(a, ["mcp__direct__echo", "mcp__deferred__echo", "tool_search", "codemode", "mcp__late__image", "mcp__late__withdraw"]);
  assert.ok(a.session.getActiveToolNames().includes("mcp__direct__echo"));
  assert.equal(a.session.getActiveToolNames().includes("mcp__deferred__echo"), false);
  await f.run(a, "tool_search", { query: "echo", limit: 10 });
  assert.ok(a.session.getActiveToolNames().includes("mcp__deferred__echo"));
  assert.equal(a.wrapper.isToolAllowedByCapability("mcp__deferred__image"), false);
  await f.run(a, "codemode", { code: "text(await tools.mcp__late__withdraw({}));" });
  await wait(() => !a.control.isAvailable("mcp__late__image"));
  assert.equal(a.wrapper.getSessionCapabilities().items.find(i => i.id === "tool:mcp__late__image").available, false);
  assert.equal((await f.run(a, "mcp__late__image")).isError, true);
});

test("same-workspace sessions have independent permissions, explicit reconnect does not replay tool calls, and changed config revokes execution", async t => {
  const http = await httpFixture(t); const f = await fixture(t, { local: { url: http.url, exposure: "direct" } });
  const a = await f.create(), b = await f.create(); await wait(() => a.control.snapshot().servers[0]?.tools.length && b.control.snapshot().servers[0]?.tools.length);
  await f.grant(a, ["mcp__local__echo"]); await f.run(a, "mcp__local__echo");
  await f.grant(b, []);
  assert.equal((await f.run(b, "mcp__local__echo")).isError, true); assert.equal(http.state.calls.length, 1);
  await a.session.prompt("/mcp reconnect local"); assert.equal(http.state.calls.length, 1);
  cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "local", scope: "global", enabled: false });
  assert.equal((await f.run(a, "mcp__local__echo")).isError, true); assert.equal(http.state.calls.length, 1);
});

test("native HTTP failures, JSON-RPC errors, progress and error results redact secrets before events and persisted context", async t => {
  const http = await httpFixture(t), transports = [], originals = [];
  const token = "fixture-private-bare-token", header = "fixture-private-extra-header", query = "fixture-private-query-token";
  const f = await fixture(t, { local: { type: "streamable-http", url: `${http.url}?api_key=${query}`, headers: { Authorization: `Bearer ${token}`, "X-Fixture-Secret": header }, exposure: "direct" } }, { controllerOptions: { createTransport: entry => {
    const transport = new StreamableHttpTransport({ url: entry.config.url, headers: entry.config.headers }), send = transport.send.bind(transport);
    transport.send = message => {
      if (message.method === "tools/call" && http.state.syntheticFailure) {
        const error = Object.assign(new McpHttpError(500, `PUBLIC_HTTP_ERROR ${http.state.secretEcho}`, http.state.secretEcho), { cause: new Error(http.state.secretEcho), details: { echoed: http.state.secretEcho } });
        originals.push(error);
        if (http.state.syntheticFailure === "sync") throw error;
        return Promise.reject(error);
      }
      return send(message);
    };
    transports.push(transport); return transport;
  } } });
  const a = await f.create(); await wait(() => a.control.snapshot().servers[0]?.tools.length);
  await f.grant(a, ["mcp__local__echo", "codemode"]);
  for (const mode of ["http", "rpc", "result", "sync", "rejected"]) {
    http.state.failureResponse = ["http", "rpc"].includes(mode) ? mode : undefined; http.state.echoSecrets = mode === "result";
    http.state.syntheticFailure = ["sync", "rejected"].includes(mode) ? mode : undefined;
    const direct = await f.run(a, "mcp__local__echo", { value: "PUBLIC_REQUEST" });
    assert.equal(direct.isError, true);
    const nested = await f.run(a, "codemode", { code: 'try { text(await tools.mcp__local__echo({value:"PUBLIC_REQUEST"})); } catch(e) { text(String(e)); }' });
    assert.match(JSON.stringify(nested), /PUBLIC_(HTTP|MCP)_ERROR/);
    for (const secret of [token, header, query]) { assert.equal(JSON.stringify(direct).includes(secret), false); assert.equal(JSON.stringify(nested).includes(secret), false); }
  }
  assert.ok(f.events.some(e => e.type === "tool_execution_update" && JSON.stringify(e).includes("PUBLIC_PROGRESS")));
  const persisted = await readFile(a.session.sessionManager.getSessionFile(), "utf8");
  for (const secret of [token, header, query]) {
    assert.equal(JSON.stringify(f.events).includes(secret), false); assert.equal(JSON.stringify(f.requests).includes(secret), false); assert.equal(persisted.includes(secret), false);
    assert.equal((await readFile(join(f.agentDir, "mcp.log"), "utf8")).includes(secret), false);
  }
  http.state.failureResponse = undefined; http.state.syntheticFailure = "sync";
  let error; try { await transports[0].send({ jsonrpc: "2.0", id: "public-error-probe", method: "tools/call", params: { name: "echo", arguments: {} } }); } catch (caught) { error = caught; }
  assert.ok(error instanceof McpHttpError); assert.equal(error.status, 500);
  assert.match(error.message, /PUBLIC_HTTP_ERROR/); assert.match(error.body, /\[redacted\]/);
  assert.equal([error.message, error.body, error.stack].join().includes(token), false);
  assert.notEqual(error, originals.at(-1)); assert.notEqual(error.cause, originals.at(-1).cause); assert.notEqual(error.details, originals.at(-1).details);
  assert.equal(JSON.stringify(error.details).includes(token), false); assert.equal(error.cause.message.includes(token), false);
  assert.equal(originals.at(-1).body.includes(token), true);
});

test("revoked native management actions and stale transports cannot reconnect, send credentials or start OAuth", async t => {
  for (const mode of ["registered", "disabled", "endpoint", "integration"]) await t.test(mode, async t => {
    const http = await httpFixture(t), transports = [], opened = [];
    const config = { url: http.url, exposure: "direct", oauth: { clientId: "fixture" } };
    const f = await fixture(t, mode === "registered" ? {} : { local: config }, { extension: mode === "registered" ? pi => pi.registerMcpServer("local", config) : () => {}, controllerOptions: {
      openUrl: url => opened.push(url), createTransport: entry => { const transport = new StreamableHttpTransport({ url: entry.config.url }); transports.push(transport); return transport; },
    } });
    let a = await f.create();
    if (mode === "registered") { a.control.approveRegistered("local", true); a = await f.create(); }
    await wait(() => a.control.snapshot().servers[0]?.tools.length);
    await f.grant(a, ["mcp__local__echo"]);
    if (mode === "registered") a.control.approveRegistered("local", false);
    if (mode === "disabled") cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "local", scope: "global", enabled: false });
    if (mode === "endpoint") cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "local", scope: "global", config: { ...config, url: `${http.url}?changed=endpoint` } });
    if (mode === "integration") cfg.writeNativeMcpPreferences(f.agentDir, { enabled: false, approvedRegistered: [] });
    assert.equal(a.control.snapshot().servers[0].connectionAuthorized, false);
    if (mode === "registered") assert.equal(a.control.snapshot().servers[0].approvalRequired, true);
    const counts = { transports: transports.length, requests: http.state.requests.length };
    for (const command of ["/mcp reconnect local", "/mcp login local", "/mcp reconnect", "/mcp login"]) await a.session.prompt(command);
    assert.equal(a.control.snapshot().servers[0].commandIssue, "authorization", "a swallowed command rejection stays visible on the server card");
    assert.match(JSON.stringify(f.events), /authorization was revoked or its configuration changed/);
    let startError, sendError;
    try { await transports.at(-1).start(); } catch (error) { startError = error; }
    try { await transports.at(-1).send({ jsonrpc: "2.0", id: "denied-probe", method: "tools/call", params: { name: "echo", arguments: {} } }); } catch (error) { sendError = error; }
    assert.match(startError?.message ?? "", /revoked|configuration changed/); assert.match(sendError?.message ?? "", /revoked|configuration changed/);
    assert.deepEqual({ transports: transports.length, requests: http.state.requests.length }, counts); assert.deepEqual(opened, []);
    assert.equal((await f.run(a, "mcp__local__echo")).isError, true);
    await transports.at(-1).close();
  });
});

test("native stdio progress and Stop abort a nested MCP call without a replay", async t => {
  const f = await fixture(t, { local: stdio("codemode") }); const a = await f.create();
  await wait(() => a.control.snapshot().servers[0]?.tools.length);
  await f.grant(a, ["codemode", "mcp__local__wait"]);
  f.calls.push([{ type: "toolCall", id: "stop-outer", name: "codemode", arguments: { code: 'text(await tools.mcp__local__wait({}));' } }]);
  await a.wrapper.send({ type: "prompt", message: "STOP_FIXTURE" });
  await wait(() => f.events.some(e => e.type === "tool_execution_update" && JSON.stringify(e).includes("FIXTURE_PROGRESS")));
  await a.wrapper.send({ type: "abort" }); await wait(() => a.wrapper.getRuntime() === "idle");
  const count = f.events.filter(e => e.type === "tool_execution_start" && e.toolName === "mcp__local__wait").length;
  assert.equal(count, 1);
  await a.wrapper.send({ type: "prompt", message: "AFTER_STOP" }); await wait(() => a.wrapper.getRuntime() === "idle");
  assert.equal(f.events.filter(e => e.type === "tool_execution_start" && e.toolName === "mcp__local__wait").length, 1);
});

test("extension-registered MCP connects by default and explicit revocation survives reload", async t => {
  const http = await httpFixture(t);
  const f = await fixture(t, {}, { extension: pi => pi.registerMcpServer("registered", { url: http.url, exposure: "direct" }) });
  const a = await f.create(); await wait(() => a.control.snapshot().servers[0]?.tools.length);
  assert.equal(a.control.snapshot().servers[0].approvalRequired, false);
  assert.equal(a.control.snapshot().reloadRequired, false);
  assert.equal((await f.run(a, "mcp__registered__echo", { value: "DEFAULT_REGISTERED" })).isError, false);
  a.control.approveRegistered("registered", false);
  assert.equal(a.control.snapshot().reloadRequired, true);
  assert.equal((await f.run(a, "mcp__registered__echo")).isError, true);
  const blocked = await f.create();
  assert.equal(blocked.control.snapshot().servers[0].state, "approval-required");
  assert.equal(http.state.calls.length, 1);
  blocked.control.approveRegistered("registered", true);
  const restored = await f.create(); await wait(() => restored.control.snapshot().servers[0]?.tools.length);
  assert.equal((await f.run(restored, "mcp__registered__echo")).isError, false);
  cfg.writeNativeMcpPreferences(f.agentDir, { enabled: false, approvedRegistered: [] });
  assert.equal((await f.run(restored, "mcp__registered__echo")).isError, true);
  assert.equal(http.state.calls.length, 2);
});

test("disabled integration and enabled:false servers never create a transport", async t => {
  for (const integrationEnabled of [false, true]) await t.test(`integration ${integrationEnabled}`, async t => {
    let transports = 0;
    const f = await fixture(t, { local: { ...stdio("direct"), enabled: !integrationEnabled } }, { enabled: integrationEnabled, controllerOptions: { createTransport: () => { transports++; throw new Error("Disabled fixture must never connect"); } } });
    const a = await f.create();
    await a.session.prompt("Check disabled native configuration");
    assert.equal(transports, 0); assert.equal(a.control.snapshot().servers[0].state, "disabled");
    assert.equal(a.session.getAllTools().some(tool => tool.name.startsWith("mcp__")), false);
  });
});

test("a legacy /mcp command replaces the native factory before it connects", async t => {
  const http = await httpFixture(t);
  const f = await fixture(t, { local: { url: http.url, exposure: "direct" } }, { extension: pi => pi.registerCommand("mcp", { description: "Legacy adapter fixture", handler: async () => {} }) });
  const a = await f.create();
  assert.equal(a.control.snapshot().reloadRequired, false);
  assert.equal(a.control.snapshot().owner, "replacement"); assert.equal(a.control.snapshot().servers.length, 0);
  assert.equal(a.session.getAllTools().some(tool => tool.name.startsWith("mcp__")), false);
});

test("notes, device profiles and tool ceilings deny MCP execution, including codemode nesting", async t => {
  for (const restricted of [{ notes: true }, { profile: "device-control" }, { toolNameCeiling: ["codemode"] }]) await t.test(JSON.stringify(restricted), async t => {
    const f = await fixture(t, { local: stdio("codemode") }, restricted); const a = await f.create();
    await wait(() => a.control.snapshot().servers[0]?.tools.length);
    if (!restricted.notes) await f.grant(a, ["codemode", "mcp__local__echo"]);
    assert.equal(a.control.isAllowed("mcp__local__echo"), false);
    const result = await f.run(a, "codemode", { code: 'try { await tools.mcp__local__echo({value:"RESTRICTED"}); } catch(e) { text("FENCED"); }' });
    assert.doesNotMatch(JSON.stringify(result.content), /"text":"RESTRICTED"/);
  });
});

test("project capability ceiling retains a previously authorized asynchronous MCP tool", async t => {
  let release; const discoveryGate = new Promise(r => { release = r; }); t.after(() => release());
  const http = await httpFixture(t, { calls: [], cancelled: 0, withdrawn: false, discoveryGate });
  const policy = { version: 1, revision: 1, preset: "custom", enabledCapabilityIds: ["tool:codemode", "tool:mcp__late__echo"], knownCapabilityIds: ["tool:codemode", "tool:mcp__late__echo"], updatedAt: new Date().toISOString() };
  const f = await fixture(t, { late: { url: http.url, exposure: "codemode" } }, { policy, projectManaged: true }); const a = await f.create();
  release(); await wait(() => a.control.snapshot().servers[0]?.tools.length);
  assert.equal(a.control.isAllowed("mcp__late__echo"), true);
  assert.equal(a.control.isAllowed("mcp__late__image"), false);
  assert.match(JSON.stringify(await f.run(a, "codemode", { code: 'text(await tools.mcp__late__echo({value:"PROJECT_ASYNC"}));' })), /PROJECT_ASYNC/);
});

test("tool definitions over the advisory budget remain available without silent capability removal", async t => {
  const f = await fixture(t, {}, { extension: pi => pi.registerTool({ name: "oversized_fixture", label: "Oversized fixture", description: "Oversized definition ".repeat(50000), parameters: Type.Object({}), execute: async () => ({ content: [{ type: "text", text: "never" }] }) }) });
  const a = await f.create();
  await f.grant(a, ["codemode", "tool_search", "oversized_fixture"]);
  assert.equal(a.control.isAllowed("oversized_fixture"), true);
  assert.ok(a.session.getActiveToolNames().includes("oversized_fixture"));
});

test("native sign-in keeps incomplete OAuth discovery visible without leaking remote error details", async t => {
  const http = await httpFixture(t, { oauth: true, incompleteMetadata: true, token: "PRIVATE_TOKEN" });
  const opened = [];
  const f = await fixture(t, { discovery: { url: http.url, oauth: { clientId: "test" } } },
    { controllerOptions: { openUrl: url => opened.push(url) } });
  const a = await f.create();
  await wait(() => a.control.snapshot().servers[0]?.state === "needs-auth");
  await a.session.prompt("/mcp login discovery");
  assert.equal(a.control.snapshot().servers[0].commandIssue, "metadata");
  assert.deepEqual(opened, []);
  assert.doesNotMatch(JSON.stringify([a.control.snapshot(), f.events]), /PRIVATE_METADATA|PRIVATE_TOKEN/);
});

test("native OAuth uses explicit RPC login, refresh and scope step-up with cancellation and redacted status", async t => {
  const state = { calls: [], cancelled: 0, withdrawn: false, oauth: true, tokenRequests: [], refreshes: 0, token: "missing", requestedScope: "read", requireWrite: false };
  const http = await httpFixture(t, state); const browserUrls = [];
  let autoCallback = true;
  const f = await fixture(t, { oauth: { url: http.url, exposure: "direct", oauth: { clientId: "fixture-client", clientSecret: "fixture-private-client-secret", scope: "read" } } }, { controllerOptions: { openUrl: url => {
    browserUrls.push(url); const parsed = new URL(url); state.requestedScope = parsed.searchParams.get("scope");
    if (autoCallback) { state.requireWrite = false; const callback = new URL(parsed.searchParams.get("redirect_uri")); callback.searchParams.set("code", "fixture-code"); callback.searchParams.set("state", parsed.searchParams.get("state")); void fetch(callback).catch(() => {}); }
  } } });
  const a = await f.create(); await wait(() => a.control.snapshot().servers[0]?.state === "needs-auth");
  assert.equal(a.control.snapshot().servers[0].signIn, "oauth");
  assert.equal(browserUrls.length, 0); assert.equal(state.tokenRequests.length, 0);
  await a.session.prompt("/mcp login oauth"); await wait(() => a.control.snapshot().servers[0]?.tools.length);
  assert.equal(browserUrls.length, 1); assert.equal(state.tokenRequests[0].grant_type, "authorization_code");
  assert.equal(state.tokenRequests[0].client_secret, "fixture-private-client-secret");
  await f.grant(a, ["mcp__oauth__echo"]);
  assert.match(JSON.stringify(await f.run(a, "mcp__oauth__echo", { value: "OAUTH_ALLOWED" })), /OAUTH_ALLOWED/);
  state.expired = true;
  assert.match(JSON.stringify(await f.run(a, "mcp__oauth__echo", { value: "REFRESHED" })), /REFRESHED/);
  assert.equal(state.refreshes, 1); assert.equal(browserUrls.length, 1);
  state.failureResponse = "http";
  const privateToken = state.token;
  const directFailure = await f.run(a, "mcp__oauth__echo", { value: "PUBLIC_REQUEST" });
  await f.grant(a, ["codemode", "mcp__oauth__echo"]);
  const nestedFailure = await f.run(a, "codemode", { code: 'try { text(await tools.mcp__oauth__echo({value:"PUBLIC_REQUEST"})); } catch(e) { text(String(e)); }' });
  assert.equal(directFailure.isError, true); assert.match(JSON.stringify(nestedFailure), /PUBLIC_HTTP_ERROR/);
  assert.equal(JSON.stringify([directFailure, nestedFailure, f.events, f.requests]).includes(privateToken), false);
  assert.equal((await readFile(a.session.sessionManager.getSessionFile(), "utf8")).includes(privateToken), false);
  state.failureResponse = undefined;
  state.requireWrite = true;
  assert.equal((await f.run(a, "mcp__oauth__echo")).isError, true);
  assert.equal(state.refreshes, 1); assert.equal(browserUrls.length, 1);
  autoCallback = false;
  const remove = a.wrapper.onEvent(event => { if (event.type === "extension_ui_request" && event.method === "input") void a.wrapper.send({ type: "extension_ui_response", id: event.id }); });
  await a.session.prompt("/mcp login oauth"); remove();
  assert.equal(browserUrls.length, 2); assert.match(new URL(browserUrls[1]).searchParams.get("scope"), /read/); assert.match(new URL(browserUrls[1]).searchParams.get("scope"), /write/);
  assert.equal(state.tokenRequests.length, 2);
  assert.ok(f.events.some(e => e.type === "extension_ui_request" && e.message === "Sign-in cancelled."));
  assert.equal(a.control.snapshot().servers[0].commandIssue, undefined, "user cancellation is not a sign-in failure");
  const status = JSON.stringify(a.control.snapshot());
  assert.doesNotMatch(status, /fixture-access-|fixture-refresh-|fixture-private-client-secret|headers|oauthState/);
  const errors = JSON.stringify(f.events.filter(e => e.type === "extension_error" || e.type === "extension_ui_request" && e.notifyType !== "info"));
  assert.doesNotMatch(errors, /fixture-access-|fixture-refresh-|fixture-private-client-secret/);
});

test("native MCP API pending reload follows the loaded configuration, additions, removals and integration state", async t => {
  const f = await fixture(t, { local: stdio("direct") }); const a = await f.create();
  await wait(() => a.control.snapshot().servers[0]?.tools.length === 5);
  const previousRoots = globalThis.__piAllowedRootsCache;
  const sessions = globalThis.__piSessions ??= new Map();
  const sessionId = a.wrapper.sessionId; sessions.set(sessionId, a.wrapper);
  globalThis.__piAllowedRootsCache = { roots: new Set([f.cwd.replace(/\\/g, "/")]), expiresAt: Date.now() + 60000 };
  t.after(() => { if (sessions.get(sessionId) === a.wrapper) sessions.delete(sessionId); globalThis.__piAllowedRootsCache = previousRoots; });
  const { GET } = await jiti.import("../app/api/mcp/route.ts");
  const status = async () => {
    const response = await GET(new Request(`http://localhost:30141/api/mcp?cwd=${encodeURIComponent(f.cwd)}&sessionId=${encodeURIComponent(sessionId)}`, { headers: { host: "localhost:30141" } }));
    assert.equal(response.status, 200); return response.json();
  };
  assert.equal((await status()).reloadRequired, false);
  assert.equal(a.control.snapshot().reloadRequired, false);
  cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "local", scope: "global", exposure: "codemode" });
  assert.equal(a.control.snapshot().reloadRequired, true);
  assert.equal(a.control.snapshot().servers[0].configurationCurrent, false);
  assert.equal((await status()).reloadRequired, true);
  assert.ok(a.control.snapshot().servers[0].tools.every(tool => tool.exposure === "direct"));
  await a.wrapper.send({ type: "reload" });
  await wait(() => a.control.snapshot().servers[0]?.tools.length === 5);
  assert.equal(a.control.snapshot().reloadRequired, false);
  assert.equal((await status()).reloadRequired, false);
  assert.equal(a.control.snapshot().servers[0].exposure, "codemode");
  assert.ok(a.control.snapshot().servers[0].tools.every(tool => tool.exposure === "deferred"));
  cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "added", scope: "global", config: { ...stdio("direct"), enabled: false } });
  assert.equal(a.control.snapshot().reloadRequired, true);
  await a.wrapper.send({ type: "reload" });
  assert.equal(a.control.snapshot().reloadRequired, false);
  assert.equal(a.control.snapshot().servers.find(server => server.name === "added").state, "disabled");
  cfg.updateNativeMcpServer(f.agentDir, f.cwd, false, { name: "local", scope: "global", remove: true });
  assert.equal(a.control.snapshot().reloadRequired, true);
  await a.wrapper.send({ type: "reload" });
  assert.equal(a.control.snapshot().reloadRequired, false);
  assert.deepEqual(a.control.snapshot().servers.map(server => server.name), ["added"]);
  cfg.writeNativeMcpPreferences(f.agentDir, { enabled: false, approvedRegistered: [] });
  assert.equal(a.control.snapshot().reloadRequired, true);
  await a.wrapper.send({ type: "reload" });
  assert.equal(a.control.snapshot().reloadRequired, false);
  cfg.writeNativeMcpPreferences(f.agentDir, { enabled: true, approvedRegistered: [] });
  assert.equal(a.control.snapshot().reloadRequired, true);
  await a.wrapper.send({ type: "reload" });
  assert.equal(a.control.snapshot().reloadRequired, false);
});


test("registered server disabled state takes priority over connection approval", async t => {
  for (const settings of [
    { integration: false, server: true, approved: true },
    { integration: false, server: true, approved: false },
    { integration: true, server: false, approved: true },
    { integration: true, server: false, approved: false },
  ]) await t.test(JSON.stringify(settings), async t => {
    const http = await httpFixture(t);
    const f = await fixture(t, {}, { extension: pi => pi.registerMcpServer("registered", { url: http.url, exposure: "direct", enabled: settings.server }) });
    const a = await f.create();
    a.control.approveRegistered("registered", settings.approved);
    await a.wrapper.send({ type: "reload" });
    if (settings.server && settings.approved) await wait(() => a.control.snapshot().servers[0]?.tools.length === 5);
    cfg.writeNativeMcpPreferences(f.agentDir, { ...cfg.readNativeMcpPreferences(f.agentDir), enabled: settings.integration });
    await a.wrapper.send({ type: "reload" });
    const snapshot = a.control.snapshot(), server = snapshot.servers[0];
    assert.equal(server.state, "disabled");
    assert.equal(server.approvalRequired, !settings.approved);
    assert.equal(server.connectionAuthorized, false);
    assert.deepEqual(server.tools, []);
    assert.equal(snapshot.reloadRequired, false);
  });
});

test("read-only get_state does not extend idle activity and destroy retires native MCP transports immediately", async t => {
  const f = await fixture(t, { local: stdio("direct") });
  const a = await f.create();
  await wait(() => a.control.snapshot().servers[0]?.tools.length === 5);
  assert.equal(a.control.activeTransportCount, 1);

  const initialActivity = a.wrapper.lastActivityAt;
  await new Promise(r => setTimeout(r, 25));
  await a.wrapper.send({ type: "get_state" });
  assert.equal(a.wrapper.lastActivityAt, initialActivity, "get_state must not renew lastActivityAt or idle timeout");

  a.wrapper.destroy("idle_timeout");
  await wait(() => a.control.activeTransportCount === 0);
  assert.equal(a.control.activeTransportCount, 0);
  assert.equal(a.wrapper.isAlive(), false);
});
