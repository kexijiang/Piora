import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { readCatalog, catalogSection } = await jiti.import("./catalog.ts");
const { capabilityRequest } = await jiti.import("./actions.ts");

test("a failed source does not hide other capabilities or expose connector commands and task prompts", async () => {
  const directory = await readCatalog(async source => {
    if (source === "plugins") throw new Error("unavailable");
    if (source === "mcp") return { servers: [{ name: "Docs", scope: "global", enabled: true, command: "private", state: "connected", resources: true }] };
    if (source === "tools") return { capabilities: { policy: { revision: 0, enabledCapabilityIds: [] }, items: [] } };
    if (source === "automations") return { automations: [{ id: "a", name: "Checks", status: "ACTIVE", target: { type: "session" }, prompt: "private" }] };
    return {};
  });
  assert.deepEqual(directory.failed, ["plugins"]);
  assert.deepEqual(directory.items.map(item => item.kind), ["mcp", "knowledge", "automations"]);
  assert.deepEqual(directory.items.map(item => item.scope), ["global", "global", "session"]);
  assert.ok(!JSON.stringify(directory).includes("private"));
  assert.throws(() => capabilityRequest(directory.items[1], "toggle", directory), /Unsupported/);
  const pause = capabilityRequest(directory.items[2], "toggle", directory);
  assert.equal(pause.path, "/api/automations/a");
  assert.equal(JSON.parse(pause.init.body).status, "PAUSED");
});

test("MCP master switch overrides cached connections and preserves individual preferences", () => {
  const servers = [
    { name: "Docs", scope: "global", enabled: true, state: "connected", resources: true },
    { name: "Disabled", scope: "project", enabled: false, state: "disabled" },
    { name: "Runtime", scope: "extension", state: "connected" },
  ];
  const off = catalogSection({ mcp: { enabled: false, servers } });
  assert.deepEqual(off.map(entry => entry.kind), ["mcp", "knowledge", "mcp", "mcp"]);
  assert.ok(off.every(entry => !entry.enabled && entry.health === "disabled" && !entry.actions.includes("toggle")));
  assert.throws(() => capabilityRequest(off[0], "toggle", {}), /Unsupported/);
  const on = catalogSection({ mcp: { enabled: true, servers } });
  assert.deepEqual(on.map(entry => [entry.enabled, entry.health]), [
    [true, "loaded"], [true, "loaded"], [false, "disabled"], [true, "loaded"],
  ]);
  assert.equal(JSON.parse(capabilityRequest(on[0], "toggle", {}).init.body).enabled, false);
  assert.deepEqual(on[3].actions, []);
  const pending = catalogSection({ mcp: { enabled: true, servers: [{ ...servers[0], state: "needs-auth" }] } });
  assert.deepEqual(pending.map(entry => entry.health), ["unavailable", "unavailable"]);
});

test("a shared tool toggle preserves sibling selections and uses the project revision guard", async () => {
  const items = ["a","b"].map(id => ({ id, label:id, toolNames:[id], enabled:true, available:true }));
  const catalog = await readCatalog(async source => source === "tools" ? {capabilities:{items, policy:{revision: 9, enabledCapabilityIds:["a","b"]}}} : {});
  const {path, init} = capabilityRequest(catalog.items[0], "toggle", catalog, "/work");
  assert.equal(path, "/api/project-tools");
  assert.deepEqual(JSON.parse(init.body), {cwd:"/work", expectedRevision:9, preset:"custom", enabledCapabilityIds:["b"]});
  assert.deepEqual(catalog.tools.enabled, ["a","b"]);
});

test("disabling a global package appears in the next session without changing project overrides", async () => {
  const packages = ["global","project"].map(scope => ({scope, source:"npm:example", version:"1.0", status:"loaded", disabled:false}));
  const read = () => catalogSection({plugins:{packages}});
  const request = capabilityRequest(read()[0], "toggle", {}, "/work");
  const change = JSON.parse(request.init.body);
  assert.equal(request.init.method, "POST");
  assert.deepEqual(change, {cwd:"/work", source:"npm:example", scope:"global", action:"disable"});
  packages.find(item => item.scope === change.scope).disabled = true;
  assert.deepEqual(read().map(item => item.enabled), [false,true]);
});

test("required extensions stay read-only and updates use the selected skill and scope", () => {
  const [extension, skill] = catalogSection({
    extensions: { extensions: [{name:"Core", id:"core", enabled:true, required:true, configurable:true, scope:"user"}] },
    skills: {skills:[{name:"Docs",filePath:"docs/SKILL.md",sourceInfo:{},install:{scope:"global",package:"example/docs",canCheckForUpdates:true}}]},
  });
  assert.throws(() => capabilityRequest(extension, "toggle", {}), /Unsupported/);
  const request = capabilityRequest(skill, "check", {}, "/work");
  assert.equal(request.path, "/api/skills/check");
  assert.deepEqual(JSON.parse(request.init.body), {cwd:"/work",scope:"global",package:"example/docs"});
});

test("built-in extensions are shared even though the SDK loads them as temporary paths", () => {
  const [entry] = catalogSection({extensions:{extensions:[{
    name:"Browser", builtIn:true, scope:"temporary", enabled:true, required:false, configurable:true,
  }]}});
  assert.equal(entry.scope, "global");
  assert.deepEqual(entry.actions, ["toggle"]);
});
