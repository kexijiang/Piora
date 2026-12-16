import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PANEL_TOOLS, visiblePanelTools } from "./panel-tools.ts";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "../..") } });
const { GET, PUT } = await jiti.import("../../app/api/settings/right-panel-tools/route.ts");
const ids = PANEL_TOOLS.map(tool => tool.id);
const put = body => PUT(new Request("http://localhost/api/settings/right-panel-tools", {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}));

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "piora-panel-tools-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return join(dir, "piora", "right-panel-tools.json");
}

test("right panel persists profile preferences and falls back on missing or damaged files", async t => {
  const path = await fixture(t);
  assert.deepEqual(await GET().json(), { hidden: [] });
  const saved = { hidden: ["review", "browser"] };
  assert.deepEqual(await (await put({ hidden: [...saved.hidden, "review"] })).json(), saved);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), saved);
  assert.deepEqual(await GET().json(), saved);
  for (const value of ["{", "null", '{"hidden":"browser"}', JSON.stringify({ hidden: ids })]) {
    await writeFile(path, value);
    assert.deepEqual(await GET().json(), { hidden: [] });
  }
  assert.equal((await put(saved)).status, 200);
  assert.deepEqual(await GET().json(), saved);
});

test("rejects dynamic tabs, a completely hidden catalog and malformed writes without losing settings", async t => {
  await fixture(t);
  const saved = { hidden: ["ssh"] };
  assert.equal((await put(saved)).status, 200);
  for (const hidden of [undefined, null, "review", [1], ["plan"], ["goal"], ["sidechat:test"], ids]) {
    assert.equal((await put({ hidden })).status, 400);
  }
  assert.equal((await put({ hidden: ["x".repeat(1024)] })).status, 413);
  assert.deepEqual(await GET().json(), saved);
});

test("disabling Laboratory when Design is the last visible tool leaves Files available", () => {
  const hidden = ids.filter(id => id !== "design");
  assert.deepEqual(visiblePanelTools(hidden, true).map(tool => tool.id), ["design"]);
  assert.deepEqual(visiblePanelTools(hidden, false).map(tool => tool.id), ["files"]);
});
