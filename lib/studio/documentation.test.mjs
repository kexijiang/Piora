import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-studio-docs-"));
process.env.PI_CODING_AGENT_DIR = join(root, "profile");
process.env.PI_DESKTOP_TOKEN = randomUUID();
process.env.PIORA_RUNTIME_PROFILE = "normal";
const loader = createJiti(import.meta.url, { alias: { "@": resolve(".") } });
const { transactAt } = await loader.import("./database.ts");
const { disposeStudio } = await loader.import("./registry.ts");
test.after(async () => {
  await disposeStudio();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const documentText = name => readFileSync(new URL("../../docs/studio/" + name + ".md", import.meta.url), "utf8");

test("the Studio dictionary lists the current database version, application tables and columns", () => {
  const dictionary = documentText("storage");
  const physical = dictionary.split("## 物理字段")[1].split("## JSON 对象")[0];
  const rows = [...physical.matchAll(/^\| `(\w+)` \| ([^|]+)\|/gm)];
  const codes = { TEXT: "T", INTEGER: "I", REAL: "R", "": "" };
  // The production initializer sets file permissions on POSIX systems.
  transactAt(join(root, "dictionary.sqlite"), db => {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    assert.ok(physical.includes("`user_version = " + version + "`"));
    const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' " +
      "AND type IN ('table','virtual') AND name NOT GLOB 'sqlite_*' ORDER BY name").all();
    assert.deepEqual(rows.map(row => row[1]).sort(), tables.map(t => t.name));
    for (const { name } of tables) {
      const row = rows.find(match => match[1] === name);
      const documented = Array.from(row[2].matchAll(/`([^`]+)`/g), part => part[1]);
      const columns = db.prepare("SELECT * FROM pragma_table_info(?) ORDER BY cid").all(name);
      const singleKey = columns.filter(c => c.pk).length === 1;
      const actual = columns.map(column => {
        const { type, pk, notnull } = column;
        assert.ok(Object.hasOwn(codes, type), "Undocumented column type " + type);
        if (!type) return column.name; // FTS5 columns have no declared SQL type.
        const optional = !notnull && !pk ? "?" : "";
        const primary = singleKey && pk ? " PK" : "";
        return column.name + " " + codes[type] + optional + primary;
      });
      assert.deepEqual(documented, actual, name);
    }
  }, true);
});

test("the API guide runs end to end and rejects a reused key or stale edit without changing the receipt", async () => {
  const { GET, POST } = await loader.import("../../app/api/studio/route.ts");
  const url = "http://127.0.0.1/api/studio";
  const read = async query => {
    const response = await GET(new Request(url + "?" + query));
    assert.equal(response.status, 200);
    return response.json();
  };
  const post = async (body, expected = 200) => {
    const response = await POST(new Request(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    if (expected !== 200) assert.ok(data.error);
    return data;
  };

  // Use the literal payloads in the guide. Only substitute identifiers returned by this isolated run.
  const examples = Array.from(documentText("api").matchAll(/^```json\r?\n([\s\S]*?)^```/gm), m => JSON.parse(m[1]));
  const example = action => {
    const body = examples.find(item => item.action === action);
    assert.ok(body, "Missing documented request for " + action);
    return body;
  };
  const app = await post(example("app.save"));
  const launch = example("run.start");
  assert.equal(launch.appId, "APP_ID");
  launch.appId = app.id;
  const accepted = await post(launch);
  const task = () => read("view=run&id=" + accepted.id);
  const entries = () => read("view=entries&id=" + app.id);
  const deadline = Date.now() + 30_000;
  let run = await task();
  while (["queued", "running"].includes(run.state) && Date.now() < deadline) {
    await delay(40);
    run = await task();
  }
  assert.equal(run.state, "completed", JSON.stringify(run.attempts));
  assert.equal(run.attempts.at(-1).output, "已登记《雨后》");
  assert.equal((await post(launch)).id, accepted.id);
  await post({ ...launch, inputs: { "篇名": "另一篇" } }, 409);
  const data = await entries();
  assert.equal(data.count, 1);
  const [row] = data.rows;
  assert.equal(row.runId, accepted.id);
  assert.equal(row.values["篇名"], "雨后");
  assert.equal(row.note, "收到《雨后》");

  const edit = example("entry.save");
  assert.equal(edit.appId, "APP_ID");
  assert.equal(edit.id, "ENTRY_ID");
  edit.appId = app.id;
  edit.id = row.id;
  const updated = await post(edit);
  assert.equal(updated.revision, row.revision + 1);
  await post(edit, 409);
  assert.equal((await entries()).rows[0].values["篇名"], "雨后初晴");
  assert.equal((await task()).attempts.at(-1).output, "已登记《雨后》");
});
