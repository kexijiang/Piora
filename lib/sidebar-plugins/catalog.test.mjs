import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { readSidebarClients } from "./catalog.ts";

test("sidebar only reads bounded, explicitly enabled local clients and ignores directory links", async t => {
  const agent = await mkdtemp(join(tmpdir(), "piora-sidebar-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const root = join(agent, "piora/sidebar-plugins");
  assert.deepEqual(await readSidebarClients(agent), []);
  for (const id of ["disabled", "sample", "large", "../outside"]) {
    await mkdir(join(root, id), { recursive: true });
    await writeFile(join(root, id, "client.js"), id === "large" ? "x".repeat(131073) : id);
  }
  await symlink(join(root, "../outside"), join(root, "alias"), "junction");
  assert.deepEqual(await readSidebarClients(agent), []);
  await writeFile(join(root, "enabled.json"), JSON.stringify(["../outside", "alias", "missing", "large", "sample", "sample"]));
  assert.deepEqual(await readSidebarClients(agent), [{ id: "sample", source: "sample" }]);
});

async function setupApi(t) {
  const agent = await mkdtemp(join(tmpdir(), "piora-sidebar-api-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(agent, { recursive: true, force: true });
  });
  const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
  const { GET } = await jiti.import("../../app/api/plugins/sidebar/route.ts");
  const { POST } = await jiti.import("../../app/api/plugins/sidebar/action/route.ts");
  const request = (site = "same-origin", query = "") => new Request("http://localhost/api/plugins/sidebar" + query, {
    headers: { host: "localhost", "sec-fetch-site": site },
  });
  const post = (body, headers = {}) => POST(new Request("http://localhost/api/plugins/sidebar/action", {
    method: "POST", headers: { host: "localhost", "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  const root = join(agent, "piora/sidebar-plugins");
  return { root, GET, request, post };
}

test("sidebar API refuses cross-site reads and serves enabled clients as uncached data", async t => {
  const { root, GET, request } = await setupApi(t);
  assert.equal((await GET(request("cross-site"))).status, 403);
  assert.deepEqual(await (await GET(request())).json(), { clients: [] });
  await mkdir(join(root, "sample"), { recursive: true });
  const source = 'throw new Error("must not run on the server")';
  await writeFile(join(root, "sample/client.js"), source);
  await writeFile(join(root, "enabled.json"), '["sample"]');
  const response = await GET(request());
  assert.match(response.headers.get("cache-control"), /no-store/);
  const { clients, runtime } = await response.json();
  assert.deepEqual(clients, [{ id: "sample", source }]);
  assert.ok(runtime.length && !runtime.includes(source));
});

test("state snapshots isolate missing, malformed, oversized and linked files without resending client code", async t => {
  const { root, GET, request } = await setupApi(t);
  const read = async () => (await GET(request("same-origin", "?states=1"))).json();
  assert.equal((await GET(request("cross-site", "?states=1"))).status, 403);
  for (const id of ["sample", "other", "disabled"]) {
    await mkdir(join(root, id), { recursive: true });
    await writeFile(join(root, id, "client.js"), id);
    await writeFile(join(root, id, "state.json"), JSON.stringify({ id }));
  }
  await writeFile(join(root, "enabled.json"), '["sample","other"]');
  const initial = await (await GET(request())).json();
  assert.deepEqual(initial.clients.map(c => c.state), [{ id: "sample" }, { id: "other" }]);
  const path = join(root, "sample/state.json");
  const expected = { states: { sample: null, other: { id: "other" } } };
  await writeFile(path, JSON.stringify("x".repeat(4094)));
  assert.equal((await read()).states.sample.length, 4094);
  for (const bad of ['{"broken":', JSON.stringify("字".repeat(1365)), Buffer.from([34, 255, 34])]) {
    await writeFile(path, bad);
    assert.deepEqual(await read(), expected);
  }
  await unlink(path);
  assert.deepEqual(await read(), expected);
  await link(join(root, "disabled/state.json"), path);
  assert.deepEqual(await read(), expected);
  await unlink(path);
  await symlink(join(root, "disabled"), path, "junction");
  assert.deepEqual(await read(), expected);
});

test("actions enforce origin, enabled client, explicit allowlist and byte limits before publishing", async t => {
  const { root, post } = await setupApi(t);
  const dir = join(root, "sample");
  const allowed = join(dir, "actions.json");
  const action = { plugin: "sample", action: "refresh", payload: { retries: 2 } };
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "client.js"), "sample");
  await writeFile(allowed, '["refresh"]');
  assert.equal((await post(action)).status, 403);
  await writeFile(join(root, "enabled.json"), '["sample"]');
  assert.equal((await post(action, { origin: "https://other.test" })).status, 403);
  assert.equal((await post(action, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await post(action, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post({ ...action, plugin: "../sample" })).status, 403);
  assert.equal((await post({ ...action, action: "unlisted" })).status, 403);
  assert.equal((await post({ ...action, action: "../refresh" })).status, 400);
  assert.equal((await post({ ...action, payload: "字".repeat(1400) })).status, 413);
  const large = { ...action, payload: "x".repeat(4020) };
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 4096);
  assert.equal((await post(large)).status, 413, "metadata counts toward the inbox limit");
  for (const invalid of ["[", "{}", '["refresh"]' + " ".repeat(4096)]) {
    await writeFile(allowed, invalid);
    assert.equal((await post(action)).status, 403);
  }
  await unlink(allowed);
  assert.equal((await post(action)).status, 403);
  assert.deepEqual(await readdir(dir), ["client.js"]);
  await writeFile(allowed, '["refresh"]');
  const start = Date.now();
  const results = await Promise.all([post(action), post(action)]);
  assert.deepEqual(results.map(r => r.status).sort(), [202, 409]);
  const inbox = join(dir, "inbox.json");
  const message = JSON.parse(await readFile(inbox, "utf8"));
  assert.deepEqual(message.payload, action.payload);
  assert.equal(message.action, "refresh");
  assert.ok(message.issuedAt >= start && message.issuedAt <= Date.now());
  assert.match(message.nonce, /^[a-f0-9-]{36}$/);
  await unlink(inbox);
  assert.equal((await post(action)).status, 202);
  assert.notEqual(JSON.parse(await readFile(inbox, "utf8")).nonce, message.nonce);
  assert.deepEqual((await readdir(dir)).sort(), ["actions.json", "client.js", "inbox.json"]);
});

test("actions cannot follow a plugin junction, linked allowlist or occupied inbox, or target a ninth client", async t => {
  const { root, post } = await setupApi(t);
  const ids = Array.from({ length: 9 }, (_, i) => "demo-" + i);
  for (const id of ids) {
    await mkdir(join(root, id), { recursive: true });
    await writeFile(join(root, id, "client.js"), id);
    await writeFile(join(root, id, "actions.json"), '["refresh"]');
  }
  const dir = join(root, ids[0]);
  await symlink(dir, join(root, "alias"), "junction");
  await writeFile(join(root, "enabled.json"), JSON.stringify(["alias", ...ids]));
  const run = plugin => post({ plugin, action: "refresh" });
  assert.equal((await run("alias")).status, 403);
  assert.equal((await run(ids[8])).status, 403);
  const allowed = join(dir, "actions.json");
  await unlink(allowed);
  await link(join(root, ids[8], "actions.json"), allowed);
  assert.equal((await run(ids[0])).status, 403);
  await unlink(allowed);
  await writeFile(allowed, '["refresh"]');
  await symlink(join(root, ids[8]), join(dir, "inbox.json"), "junction");
  assert.equal((await run(ids[0])).status, 409);
  assert.deepEqual((await readdir(join(root, ids[8]))).sort(), ["actions.json", "client.js"]);
});
