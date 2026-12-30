import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

test("sidebar API refuses cross-site reads and serves enabled clients as uncached data", async t => {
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
  const request = (site = "same-origin") => new Request("http://localhost/api/plugins/sidebar", {
    headers: { host: "localhost", "sec-fetch-site": site },
  });
  assert.equal((await GET(request("cross-site"))).status, 403);
  assert.deepEqual(await (await GET(request())).json(), { clients: [] });
  const root = join(agent, "piora/sidebar-plugins");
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
