import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

test("SSH file desk scopes real SFTP, stages writes, streams downloads and rejects stale edits", { timeout: 60_000 }, async t => {
  const root = resolve(import.meta.dirname, "..");
  const home = await mkdtemp(join(tmpdir(), "piora-ssh-v2-test-"));
  process.env.PIORA_HOME = home;
  process.env.PI_CODING_AGENT_DIR = join(home, "agent");
  t.after(() => rm(home, { recursive: true, force: true }));
  const jiti = createJiti(import.meta.url, { alias: { "@": root } });
  const { createSSHSession, closeSSHSession } = await jiti.import("./ssh/session-manager.ts");
  const { writeLaboratorySettings } = await jiti.import("./laboratory-settings.ts");
  const files = "../app/api/ssh/sessions/[id]/files";
  const list = await jiti.import(files + "/route.ts");
  const text = await jiti.import(files + "/text/route.ts");
  const upload = await jiti.import(files + "/upload/route.ts");
  const download = await jiti.import(files + "/download/route.ts");
  const proc = spawn(process.execPath, ["scripts/ssh-ui-fixture.mjs"], { cwd: root, stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  let directory;
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) {
      const exited = once(proc, "exit");
      proc.kill();
      await exited;
    }
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const info = await new Promise((resolveInfo, reject) => {
    let pending = "";
    proc.stdout.on("data", chunk => {
      pending += chunk;
      if (pending.includes("\n")) resolveInfo(JSON.parse(pending.split(/\r?\n/)[0]));
    });
    proc.once("error", reject);
    proc.once("exit", () => reject(new Error("SSH fixture exited")));
  });
  assert.equal(dirname(info.directory), tmpdir());
  assert.match(info.directory, /[\\/]piora-ssh-ui-[\w-]+$/);
  directory = info.directory;
  const session = createSSHSession({ host: info.host, port: info.port, username: info.username,
    auth: { type: "password", password: info.password } }, { ownerSessionId: "task-a" });
  t.after(() => closeSSHSession(session.id));
  await session.connect();
  const context = { params: Promise.resolve({ id: session.id }) };
  const call = (handler, path, { scope = "task-a", overwrite, headers, ...options } = {}) => {
    const params = new URLSearchParams({ scope, path });
    if (overwrite) params.set("overwrite", "1");
    return handler(new Request("http://localhost/api/ssh/sessions/" + session.id + "/files?" + params, {
      ...options, headers: { Host: "localhost", ...headers },
    }), context);
  };
  const doc = "/home/deploy/README.md";
  assert.equal((await call(text.GET, doc)).status, 403, "new API blocked when V2 is disabled");
  writeLaboratorySettings({ sshWorkbenchEnabled: true });
  for (const handler of [list.GET, download.GET, upload.POST, text.GET, text.PUT]) {
    const denied = await call(handler, doc, { scope: "task-b" });
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).code, "alreadyBound");
  }
  const { entries } = await (await call(list.GET, ".")).json();
  assert.ok(entries.some(entry => entry.path === doc));
  const initial = await (await call(text.GET, doc)).json();
  assert.match(initial.text, /SSH workbench/);
  const save = (version, body) => call(text.PUT, doc, { method: "PUT", body, headers: { "If-Match": '"' + version + '"' } });
  const updated = await save(initial.version, "new content ✓");
  assert.equal(updated.status, 200);
  const { version } = await updated.json();
  assert.notEqual(version, initial.version);
  assert.equal((await save(initial.version, "stale edit")).status, 409);
  assert.equal((await save(version, "binary\0")).status, 415);
  assert.equal(await readFile(join(directory, "README.md"), "utf8"), "new content ✓");
  const [winner, concurrent] = await Promise.all([save(version, "first"), save(version, "second")]);
  assert.equal(winner.status, 200);
  assert.equal(concurrent.status, 423);
  assert.equal(await readFile(join(directory, "README.md"), "utf8"), "first");

  const target = "/home/deploy/payload.bin";
  const body = Buffer.alloc(240_000, 42);
  const posted = await call(upload.POST, target, { method: "POST", body });
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).bytes, body.length);
  assert.equal((await call(upload.POST, target, { method: "POST", body: "oops" })).status, 409);
  const downloaded = await call(download.GET, target);
  assert.equal(downloaded.headers.get("content-length"), String(body.length));
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), body);
  assert.equal(session.snapshot().transfers, 0);
  const cancel = await call(download.GET, target);
  assert.equal(session.snapshot().transfers, 1);
  await cancel.body.cancel();
  assert.equal(session.snapshot().transfers, 0);
  const interrupted = await call(upload.POST, target, { method: "POST", overwrite: true,
    headers: { "Content-Length": "13" }, body: "partial" });
  assert.equal(interrupted.status, 400);
  assert.deepEqual(await readFile(join(directory, "payload.bin")), body);
  assert.equal((await call(upload.POST, target, { method: "POST", overwrite: true, headers: { "Content-Length": "104857601" } })).status, 413);
  const replaced = await call(upload.POST, target, { method: "POST", overwrite: true, body: "replace" });
  assert.equal(replaced.status, 200);
  assert.equal(await readFile(join(directory, "payload.bin"), "utf8"), "replace");
  assert.ok(!(await readdir(directory)).some(name => name.startsWith(".piora-upload-")));

  const mutate = (path, action, name) => call(list.POST, path, {
    method: "POST", body: JSON.stringify({ action, name }), headers: { "Content-Type": "application/json" },
  });
  assert.equal((await mutate("/home/deploy/new-dir", "mkdir")).status, 200);
  assert.equal((await mutate(target, "rename", "../outside")).status, 400);
  assert.equal((await mutate(target, "rename", "README.md")).status, 409);
  assert.equal((await mutate(target, "rename", "renamed.txt")).status, 200);
  await writeFile(join(directory, "binary"), Buffer.from([0, 1, 2]));
  assert.equal((await call(text.GET, "/home/deploy/binary")).status, 415);
  await writeFile(join(directory, "large.txt"), Buffer.alloc(2 * 1024 * 1024 + 1, 41));
  assert.equal((await call(text.GET, "/home/deploy/large.txt")).status, 413);
  assert.equal(session.snapshot().transfers, 0);
});
