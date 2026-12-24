import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { connect } from "node:net";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const root = resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root } });
const base = "../app/api/ssh/sessions/[id]/";
const operations = await jiti.import(base + "operations/route.ts");
const actions = await jiti.import(base + "actions/route.ts");
const events = await jiti.import(base + "events/route.ts");
const single = await jiti.import(base + "route.ts");
const settings = await jiti.import("../app/api/ssh/settings/route.ts");
const laboratory = await jiti.import("../app/api/settings/laboratory/route.ts");
const { createSSHSession, closeSSHSession } = await jiti.import("./ssh/session-manager.ts");
const { default: register } = await jiti.import("../extensions/piora-ssh.ts");

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), "piora-ssh-operations-"));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = home;
  const proc = spawn(process.execPath, ["scripts/ssh-ui-fixture.mjs"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
  });
  let directory;
  t.after(async () => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    if (proc.exitCode === null && !proc.signalCode) {
      const exited = once(proc, "exit");
      proc.kill();
      await exited;
    }
    for (const path of [directory, home]) if (path) await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
    auth: { type: "password", password: info.password } }, { ownerSessionId: "A" });
  t.after(() => closeSSHSession(session.id));
  await session.connect();
  session.bindAgent("A");
  let tool;
  register({ registerTool(value) { tool = value; }, on() {} });
  const invoke = (params, task = "A") => tool.execute("call", { sessionId: session.id, ...params }, new AbortController().signal, () => {},
    { sessionManager: { getSessionId: () => task, getCwd: () => directory } });
  const call = (handler, body, scope = "A", extra = "") => handler(
    new Request("http://localhost/api/ssh/sessions/" + session.id + "/operations?scope=" + scope + extra, {
      headers: { host: "localhost", "content-type": "application/json" },
      method: body ? (handler === laboratory.PUT || handler === settings.PUT ? "PUT" : "POST") : "GET",
      body: body ? JSON.stringify(body) : undefined,
    }), { params: Promise.resolve({ id: session.id }) });
  const lab = async enabled => assert.equal((await call(laboratory.PUT, { sshWorkbenchEnabled: enabled })).status, 200);
  return { session, call, lab, invoke };
}

async function waitFor(read, matches) {
  for (let i = 0; i < 150; i++) {
    const current = await read();
    if (matches(current)) return current;
    await delay(40);
  }
  assert.fail("Expected SSH state did not arrive");
}

test("SSH jobs use one terminal, survive switching panels, expose incremental output and reject stale cancellation", { timeout: 40000 }, async t => {
  const { session, call, lab, invoke } = await fixture(t);
  assert.equal((await call(settings.GET)).status, 403);
  await assert.rejects(invoke({ action: "exec_async", command: "printf disabled" }), /disabled/);
  assert.equal((await call(actions.POST, { action: "duplicate" })).status, 403);
  for (const route of [single.GET, events.GET, operations.GET, single.DELETE]) {
    assert.equal((await call(route, undefined, "B")).status, 409);
  }
  assert.equal((await call(actions.POST, { action: "close" }, "B")).status, 409);
  assert.equal(session.snapshot().connected, true);
  await lab(true);
  const defaults = { timeoutSeconds: 120, backgroundSeconds: 3600, keepaliveSeconds: 15 };
  assert.deepEqual(await (await call(settings.GET)).json(), defaults);
  assert.equal((await call(settings.PUT, { ...defaults, keepaliveSeconds: -1 })).status, 400);
  const next = { timeoutSeconds: 5, backgroundSeconds: 20, keepaliveSeconds: 0 };
  assert.deepEqual(await (await call(settings.PUT, next)).json(), next);
  assert.match((await invoke({ action: "sessions" })).content[0].text, /timeout 5s.*timeout 20s/);
  await assert.rejects(invoke({ action: "exec", command: "true", timeout: 3601 }), /3600/);
  const started = await invoke({ action: "exec_async", command: "printf first; sleep 1; printf second" });
  const id = started.details.jobId;
  assert.equal(started.details.state, "running");
  assert.equal(started.details.timeout, 20);
  assert.equal((await invoke({ action: "jobs" })).details.jobs[0].jobId, id);
  assert.equal((await call(actions.POST, { action: "manual" })).status, 409);
  assert.equal((await call(operations.POST, { action: "startJob", command: "printf forbidden" })).status, 409);
  await assert.rejects(invoke({ action: "observe", jobId: id }, "B"), /not linked/);
  const observe = offset => invoke({ action: "observe", jobId: id, offset });
  const first = await waitFor(() => observe(0), result => result.details.offset > 0);
  assert.match(first.content[0].text, /first/);
  const last = await waitFor(() => observe(first.details.offset), result => result.details.state === "completed");
  assert.equal(last.details.exitCode, 0);
  assert.equal((await observe(0)).content[0].text.split("\n").slice(1).join("\n"), "firstsecond");
  assert.doesNotMatch(last.content[0].text, /first/);
  const second = (await invoke({ action: "exec_async", command: "sleep 3" })).details.jobId;
  await invoke({ action: "cancel_job", jobId: id });
  assert.equal(session.snapshot().busy, true, "finished job cannot cancel its successor");
  await invoke({ action: "cancel_job", jobId: second });
  await waitFor(() => invoke({ action: "observe", jobId: second }), r => r.details.state === "interrupted");
  const manual = await call(actions.POST, { action: "manual" });
  assert.equal(manual.status, 200);
  assert.equal((await manual.json()).snapshot.ownerSessionId, "A");
  await assert.rejects(invoke({ action: "jobs" }), /not linked/);
  const job = await call(operations.POST, { action: "startJob", command: "printf manual" });
  assert.equal(job.status, 200);
  const completed = await waitFor(async () => (await (await call(operations.GET)).json()).jobs[0], j => j.state === "completed");
  assert.equal(completed.output, "manual");
  assert.equal((await call(actions.POST, { action: "link" })).status, 200);
  assert.equal((await invoke({ action: "exec", command: "printf ready" })).content[0].text, "ready");
});

test("local forwarding echoes real TCP data, session logging is opt-in and disabling V2 releases listeners", { timeout: 30000 }, async t => {
  const { session, call, lab, invoke } = await fixture(t);
  await lab(true);
  await session.exec("printf before-logging");
  const run = async body => {
    const response = await call(operations.POST, body);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await run({ action: "record", enabled: true })).logSize, 0);
  await session.exec("printf log-marker");
  const log = await (await call(operations.GET, undefined, "A", "&log=1")).text();
  assert.match(log, /log-marker/);
  assert.doesNotMatch(log, /before-logging|633;Piora/);
  const input = { action: "forward", localPort: 0, host: "127.0.0.1", remotePort: 8080 };
  assert.equal((await call(operations.POST, { ...input, localPort: -1 })).status, 400);
  const { forwards: [forward] } = await run(input);
  assert.ok(forward.localPort > 0);
  const socket = connect(forward.localPort, "127.0.0.1");
  t.after(() => socket.destroy());
  await once(socket, "connect");
  const echo = once(socket, "data");
  socket.write("forward-fixture");
  assert.equal((await echo)[0].toString(), "forward-fixture");
  const closed = once(socket, "close");
  assert.equal((await run({ action: "unforward", id: forward.id })).forwards.length, 0);
  await closed;
  const { forwards: [again] } = await run(input);
  const task = await invoke({ action: "exec_async", command: "sleep 1; printf survive" });
  await lab(false);
  assert.equal((await call(operations.GET)).status, 403);
  const probe = connect(again.localPort, "127.0.0.1");
  t.after(() => probe.destroy());
  await assert.rejects(once(probe, "connect"), /ECONNREFUSED/);
  await lab(true);
  const status = await (await call(operations.GET)).json();
  assert.equal(status.forwards.length, 0);
  assert.equal(status.recording, false);
  const done = await waitFor(() => invoke({ action: "observe", jobId: task.details.jobId }), r => r.details.state === "completed");
  assert.match(done.content[0].text, /survive/);
  assert.equal((await run({ action: "clearLog" })).logSize, 0);
});
