import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

test("the real runtime drains a cold queue with distinct inputs and does not replay an expired attempt", async t => {
  const root = mkdtempSync(join(tmpdir(), "studio-cold-"));
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  let runtime;
  t.after(async () => {
    await runtime?.dispose();
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const jiti = createJiti(import.meta.url);
  const { write, transact } = await jiti.import("./database.ts");
  const { upsertApp, entries } = await jiti.import("./catalog.ts");
  const { admit, claim, getRun, control, LEASE_MS } = await jiti.import("./runs.ts");
  const { StudioRuntime } = await jiti.import("./registry.ts");
  const app = write(db => upsertApp(db, { spec: {
    title: "Ledger",
    fields: [{ name: "chapter", kind: "text" }],
    steps: [
      { kind: "record", title: "Save", text: "{{chapter}}" },
      { kind: "report", title: "Reply", text: "OK {{@last}}" },
    ],
  } }));
  const enqueue = (db, chapter, now) => admit(db, {
    key: randomUUID(), appId: app.id, revision: 1, inputs: { chapter },
  }, "manual", undefined, now);
  const chapters = ["A", "B", "C", "D", "E", "F", "G"];
  const ids = write(db => chapters.map(chapter => enqueue(db, chapter).id));
  const expired = write(db => {
    const past = Date.now() - 2 * LEASE_MS;
    const run = enqueue(db, "old", past);
    return claim(db, run.id, "lost", past);
  });
  const read = id => transact(db => getRun(db, id));
  runtime = new StudioRuntime();
  const waitFor = async list => {
    const end = Date.now() + 20000;
    for (;;) {
      const data = transact(db => list.map(id => getRun(db, id)));
      const errors = data.filter(r => r.state === "failed").map(r => r.attempts.at(-1)?.error);
      assert.deepEqual(errors, []);
      if (data.every(r => r.state === "completed")) return data;
      assert.ok(Date.now() < end, JSON.stringify(data.map(r => r.state)));
      await delay(40);
    }
  };
  runtime.start();
  const runs = await waitFor(ids);
  assert.deepEqual(runs.map(r => r.attempts.map(a => a.output)), chapters.map(c => [c, "OK " + c]));
  const saved = () => transact(db => entries(db, app.id).map(row => row.values.chapter).sort());
  assert.deepEqual(saved(), chapters);
  const old = read(expired.id);
  assert.equal(old.state, "interrupted");
  assert.equal(old.attempts[0].error, "leaseExpired");
  write(db => control(db, old.id, old.revision, "retry"));
  runtime.wake();
  const [restored] = await waitFor([old.id]);
  assert.deepEqual(restored.attempts.map(a => a.state), ["interrupted", "done", "done"]);
  assert.deepEqual(saved(), [...chapters, "old"]);
});

test("simultaneous first uses return the real prompt and scenario errors to every caller", async t => {
  const root = mkdtempSync(join(tmpdir(), "studio-unavailable-"));
  const before = process.env.PI_CODING_AGENT_DIR;
  const token = process.env.PI_DESKTOP_TOKEN;
  t.after(() => {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
    if (token !== undefined) process.env.PI_DESKTOP_TOKEN = token;
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  process.env.PI_CODING_AGENT_DIR = root;
  delete process.env.PI_DESKTOP_TOKEN;
  const { performStep } = await createJiti(import.meta.url).import("./perform.ts");
  // Intentionally unavailable before any provider request or device access.
  const invoke = kind => performStep({
    signal: new AbortController().signal,
    run: {
      app: { binding: { sources: [], identity: "missing" }, spec: { steps: [{ kind, text: "sample" }] } },
      inputs: {}, attempts: [], started: Date.now(), cursor: 0,
    },
  });
  for (const [kind, name, status] of [["prompt", "IdentityError", 404], ["harmony", "StudioError", 403]]) {
    const results = await Promise.allSettled(Array.from({ length: 3 }, () => invoke(kind)));
    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason.name, name, result.reason.message);
      assert.equal(result.reason.status, status);
    }
  }
});

test("a failed import releases all waiters and leaves no failed module cached", async () => {
  const { shareImport } = await createJiti(import.meta.url).import("./share-import.ts");
  let imports = 0;
  const fault = new Error("cold load failed");
  const load = shareImport(async () => {
    if (++imports === 1) throw fault;
    return { count: imports };
  });
  const failures = await Promise.allSettled([load(), load(), load()]);
  assert.equal(imports, 1);
  for (const item of failures) {
    assert.equal(item.status, "rejected");
    assert.equal(item.reason, fault);
  }
  const [left, right] = await Promise.all([load(), load()]);
  assert.equal(left, right);
  assert.equal(left.count, 2);
  assert.equal((await load()).count, 3);
});
