import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventEmitter, once } from "node:events";
import { Socket } from "node:net";
import ssh2 from "ssh2";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "..") } });
const { Server } = ssh2;
const { SSHSession, listSSHSessions, listSSHSessionSummariesForAgent, createSSHSession, duplicateSSHSession, closeSSHSession } = await jiti.import("./ssh/session-manager.ts");
const { SSHCommandFrame, SSHDirectoryTracker } = await jiti.import("./ssh/terminal-frame.ts");
const { readSSHSettings } = await jiti.import("./ssh/settings.ts");
const { changeSSHBinding } = await jiti.import("./ssh/binding.ts");
const { default: registerSSHTool } = await jiti.import("../extensions/piora-ssh.ts");
const { testSSHConnection, parseSSHConnection } = await jiti.import("./ssh/connection.ts");
const { POST: createRoute } = await jiti.import("../app/api/ssh/sessions/route.ts");
const { discoverWindowsBash } = await jiti.import("./windows-bash.ts");
const bash = process.platform === "win32" ? discoverWindowsBash() : "/bin/bash";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "pkcs1", format: "pem" } });

async function fixture(t, { emulateInterrupt = false, echo = false, onShell, onSftp } = {}) {
  assert.ok(bash, "A Bash executable is required for the real SSH shell fixture");
  const directory = await mkdtemp(join(tmpdir(), "piora-ssh-test-"));
  const clients = new Set(), children = new Set();
  let shells = 0, execs = 0, connections = 0, shellAttempts = 0;
  const server = new Server({ hostKeys: [privateKey] }, client => {
    clients.add(client); connections++;
    client.on("tcpip", (accept, reject, info) => {
      if (info.destIP !== "127.0.0.1" || info.destPort !== 8080) return reject();
      const channel = accept();
      channel.on("data", data => channel.write(data));
    });
    client.on("error", () => {});
    client.on("close", () => clients.delete(client));
    client.on("authentication", context => context.method === "password" && context.password === "test-only-password" ? context.accept() : context.reject());
    client.on("ready", () => client.on("session", accept => {
      const session = accept();
      session.on("pty", acceptPty => acceptPty());
      session.on("window-change", acceptWindow => acceptWindow?.());
      session.on("exec", (_accept, reject) => { execs++; reject(); });
      session.on("sftp", acceptSftp => {
        if (onSftp?.(acceptSftp)) return;
        const files = acceptSftp();
        files.on("REALPATH", id => files.name(id, [{ filename: "/home/test", longname: "/home/test", attrs: {} }]));
      });
      session.on("shell", (acceptShell, rejectShell) => {
        if (onShell?.(++shellAttempts, acceptShell, rejectShell)) return;
        shells++;
        const stream = acceptShell();
        const child = spawn(bash, ["--noprofile", "--norc"], { cwd: directory, windowsHide: true, env: { ...process.env, BASH_ENV: "" } });
        children.add(child);
        stream.on("data", data => {
          // The fixture has pipes, not a kernel PTY. Wake the test's blocked
          // read on Ctrl+C to exercise the acknowledged interrupt path.
          if (emulateInterrupt && data.toString() === "\x03") { child.stdin.write("\n"); return; }
          if (echo) stream.write(data.toString().replaceAll("\n", "\r\n"));
          child.stdin.write(data);
        });
        child.stdout.pipe(stream, { end: false }); child.stderr.pipe(stream.stderr, { end: false });
        child.stdin.on("error", () => {});
        child.on("close", code => { children.delete(child); if (!stream.destroyed) { stream.exit(code ?? 1); stream.end(); } });
        stream.on("close", () => child.kill());
      });
    }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const options = { host: "127.0.0.1", port: server.address().port, username: "test", auth: { type: "password", password: "test-only-password" } };
  const session = new SSHSession(options);
  t.after(async () => {
    session.close(); for (const client of clients) client.end();
    for (const child of children) child.kill();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await session.connect();
  return { session, options, directory, clients, connections: () => connections, counts: () => ({ shells, execs }) };
}

test("SSH agent tool enumerates multiple linked hosts and rejects another task's session ID", { timeout: 30000 }, async t => {
  const { options, directory } = await fixture(t);
  const owner = "tool-owner";
  const first = createSSHSession(options, { ownerSessionId: owner, hostName: "alpha" });
  const second = createSSHSession(options, { ownerSessionId: owner, hostName: "beta" });
  t.after(() => { closeSSHSession(first.id); closeSSHSession(second.id); });
  await Promise.all([first.connect(), second.connect()]);
  changeSSHBinding(first, owner); changeSSHBinding(second, owner);
  let tool, beforeAgentStart, contextHook;
  registerSSHTool({
    registerTool(value) { tool = value; },
    on(event, callback) {
      if (event === "before_agent_start") beforeAgentStart = callback;
      if (event === "context") contextHook = callback;
    },
  });
  const context = id => ({ sessionManager: { getSessionId: () => id, getCwd: () => directory } });
  const invoke = (params, id = owner) => tool.execute("call", params, new AbortController().signal, () => {}, context(id));
  const beforeEvent = { systemPrompt: "base", systemPromptOptions: { selectedTools: ["ssh"], appendSystemPrompt: "" } };
  assert.equal(beforeAgentStart(beforeEvent, context(owner)), undefined);
  const ctxResult = contextHook({ messages: [{ role: "user", content: "list hosts" }] }, context(owner));
  const prompt = ctxResult.messages[0].content;
  assert.match(prompt, /alpha/);
  assert.match(prompt, /beta/);
  assert.ok(!prompt.includes("test-only-password"));
  const sessions = await invoke({ action: "sessions" });
  assert.match(sessions.content[0].text, /alpha/);
  assert.match(sessions.content[0].text, /beta/);
  assert.equal(sessions.details.sessions.length, 2);
  assert.deepEqual((await invoke({ action: "sessions" }, "different-task")).details.sessions, []);
  await assert.rejects(invoke({ action: "exec", sessionId: first.id, command: "pwd" }, "different-task"), /not linked/);
  assert.throws(() => first.write("printf unsafe-manual\n"), /Unlink/);
  const command = await invoke({ action: "exec", sessionId: second.id, command: "printf beta-host" });
  assert.equal(command.details.hostName, "beta");
  assert.match(command.content[0].text, /beta-host/);
  const blocked = invoke({ action: "exec", sessionId: first.id, command: "sleep 2; printf interrupted" });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(first.snapshot().busy, true);
  assert.throws(() => changeSSHBinding(first), error => error.code === "busy");
  const stopped = assert.rejects(blocked, /interrupted.*shell was restarted.*unknown/i);
  await first.stopExecution();
  await stopped;
  assert.equal(first.snapshot().connected, true);
  assert.equal(first.snapshot().notice, "shellReset");
  assert.equal((await invoke({ action: "exec", sessionId: first.id, command: "printf active" })).content[0].text, "active");
  assert.match((await invoke({ action: "exec", sessionId: second.id, command: "printf still-running" })).content[0].text, /still-running/);
});

test("interactive directory hints handle fragmented OSC 7 without treating prompt text as a path", () => {
  const tracker = new SSHDirectoryTracker();
  assert.equal(tracker.receive("server:/not-real$ \x1b"), undefined);
  assert.equal(tracker.receive("]7;file://host/home/a%20b\x07"), "/home/a b");
  assert.equal(tracker.receive("\x1b]7;file:///apps\x1b"), undefined);
  assert.equal(tracker.receive("\\"), "/apps");
  assert.equal(tracker.receive("\x1b]7;file:///broken%xx\x07"), undefined);
  assert.equal(tracker.receive("\x1b]7;file:///bad%00path\x07"), undefined);
});

test("SSH model execution shares the human shell's cwd and environment and streams output", { timeout: 60000 }, async t => {
  const { session, counts } = await fixture(t);
  session.write("export PIORA_HUMAN_VALUE=human\n");
  const events = []; const chunks = [];
  const unsubscribe = session.subscribe(event => events.push(event)); t.after(unsubscribe);
  const first = await session.exec("mkdir child && cd child && export PIORA_MODEL_VALUE=model && printf '%s' \"$PIORA_HUMAN_VALUE\"", { onData: data => chunks.push(data.toString()) });
  assert.equal(first.exitCode, 0); assert.match(first.output, /human/);
  assert.match(session.snapshot().cwd, /\/child$/);
  const second = await session.exec("printf '%s:%s' \"$PIORA_MODEL_VALUE\" \"$PWD\"; false");
  assert.equal(second.exitCode, 1); assert.match(second.output, /model:.*\/child/);
  assert.ok(events.some(event => event.type === "cwd" && event.cwd.endsWith("/child")));
  assert.match(chunks.join(""), /human/);
  assert.match(session.snapshot().output, /model:/);
  assert.deepEqual(counts(), { shells: 1, execs: 0 });
});

test("SSH tests authenticate without creating a shell or a registered session, and failed connections leave no session", { timeout: 30000 }, async t => {
  const { options, counts } = await fixture(t);
  const before = listSSHSessions().length;
  const request = value => new Request("http://localhost/api/ssh/sessions", { method: "POST", headers: { Host: "localhost", "Content-Type": "application/json" }, body: JSON.stringify(value) });
  const response = await createRoute(request({ ...options, testOnly: true }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { tested: true });
  assert.equal(listSSHSessions().length, before);
  assert.deepEqual(counts(), { shells: 1, execs: 0 });
  const rejected = await createRoute(request({ ...options, auth: { type: "password", password: "incorrect" } }));
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).code, "auth");
  assert.equal(listSSHSessions().length, before);
  assert.deepEqual(counts(), { shells: 1, execs: 0 });
  const badPort = await createRoute(request({ ...options, port: 65536, testOnly: true }));
  assert.equal(badPort.status, 400);
  assert.equal((await badPort.json()).code, "invalid");
});

test("SSH reconnect is single-flight, reports shell exit, preserves output, and never reconnects implicitly for files", { timeout: 30000 }, async t => {
  const { session, counts } = await fixture(t);
  await session.exec("printf retained-output; printf error-output >&2");
  assert.match(session.snapshot().output, /error-output/);
  session.close();
  await assert.rejects(session.sftp(), /disconnected/);
  assert.deepEqual(counts(), { shells: 1, execs: 0 });
  await Promise.all([session.connect(), session.connect(), session.connect()]);
  assert.deepEqual(counts(), { shells: 2, execs: 0 });
  assert.match(session.snapshot().output, /retained-output/);
  const closed = new Promise(resolve => { const stop = session.subscribe(event => { if (event.type === "status" && !event.connected) { stop(); resolve(); } }); });
  session.write("exit\n");
  await closed;
  assert.equal(session.snapshot().connected, false);
  assert.match(session.snapshot().output, /retained-output/);
  session.clearOutput();
  assert.equal(session.snapshot().output, "");
});

test("SSH validation rejects malformed credentials and aborting an authentication probe releases its socket", { timeout: 10000 }, async t => {
  assert.throws(() => parseSSHConnection({ host: "localhost", username: "test", port: 0, auth: { type: "password", password: "" } }), /Port/);
  assert.throws(() => parseSSHConnection({ host: "localhost", username: "test", auth: { type: "privateKey", privateKey: {} } }), /Private key/);
  const clients = new Set();
  const server = new Server({ hostKeys: [privateKey] }, client => { clients.add(client); client.on("error", () => {}); client.on("close", () => clients.delete(client)); client.on("authentication", () => {}); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { for (const client of clients) client.end(); await new Promise(resolve => server.close(resolve)); });
  const abort = new AbortController();
  const running = testSSHConnection({ host: "127.0.0.1", port: server.address().port, username: "test", auth: { type: "password", password: "test" } }, abort.signal);
  const rejected = assert.rejects(running, /cancelled/);
  abort.abort(); await rejected;
});

test("multiple SSH hosts bind to one task without replacing its local runtime or leaking to another task", { timeout: 120000 }, async t => {
  const { session, options } = await fixture(t);
  const id = "ssh-binding-test-" + session.id;
  const registry = globalThis.__piSessions ??= new Map();
  let destroyed = 0;
  const idle = { getRuntime: () => "idle", destroy: () => { destroyed++; registry.delete(id); } };
  t.after(() => { registry.delete(id); globalThis.__piStartLocks?.delete(id); });
  registry.set(id, idle);
  changeSSHBinding(session, id);
  assert.equal(session.snapshot().agentSessionId, id);
  assert.equal(destroyed, 0);
  const other = createSSHSession(options, { ownerSessionId: id, hostName: "second" });
  t.after(() => closeSSHSession(other.id));
  await other.connect();
  changeSSHBinding(other, id);
  assert.deepEqual(listSSHSessionSummariesForAgent(id).map(item => item.id), [other.id]);
  assert.deepEqual(listSSHSessionSummariesForAgent("another-task"), []);
  assert.throws(() => changeSSHBinding(other, "another-task"), error => error.code === "alreadyBound");
  assert.throws(() => changeSSHBinding(session), error => error.code === "alreadyBound");
  assert.throws(() => changeSSHBinding(session, undefined, "another-task"), error => error.code === "alreadyBound");
  assert.equal(session.snapshot().agentSessionId, id);
  changeSSHBinding(session, undefined, id);
  assert.equal(session.snapshot().mode, "independent");
  assert.equal(session.snapshot().ownerSessionId, undefined);
  changeSSHBinding(session, "replacement-task");
  assert.equal(session.snapshot().ownerSessionId, "replacement-task");
  assert.equal(session.snapshot().agentSessionId, "replacement-task");
  assert.equal(destroyed, 0, "binding does not rebuild the runtime or replace local Bash");
});

test("SSH connection test supports an encrypted private key and rejects the wrong passphrase without opening a shell", { timeout: 15000 }, async t => {
  const passphrase = "fixture-key-passphrase";
  const key = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem", cipher: "aes-256-cbc", passphrase }, publicKeyEncoding: { type: "spki", format: "pem" } }).privateKey;
  const parsed = ssh2.utils.parseKey(key, passphrase);
  assert.ok(!(parsed instanceof Error));
  const allowed = parsed.getPublicSSH();
  const clients = new Set(); let shells = 0;
  const server = new Server({ hostKeys: [privateKey] }, client => {
    clients.add(client); client.on("error", () => {}); client.on("close", () => clients.delete(client));
    client.on("authentication", context => {
      if (context.method !== "publickey" || !context.key.data.equals(allowed)) return context.reject();
      if (!context.signature || parsed.verify(context.blob, context.signature, context.hashAlgo) === true) context.accept();
      else context.reject();
    });
    client.on("ready", () => client.on("session", (_accept, reject) => { shells++; reject(); }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { for (const client of clients) client.end(); await new Promise(resolve => server.close(resolve)); });
  const options = { host: "127.0.0.1", port: server.address().port, username: "test", auth: { type: "privateKey", privateKey: key, passphrase } };
  await testSSHConnection(parseSSHConnection(options));
  await assert.rejects(testSSHConnection({ ...options, auth: { ...options.auth, passphrase: "wrong" } }), /privateKey|private key|decrypt/i);
  assert.equal(shells, 0);
});

test("SSH rejects concurrent commands and cancellation restarts just the shell without replay", { timeout: 20000 }, async t => {
  const { session, counts, connections } = await fixture(t);
  const controller = new AbortController();
  const running = session.exec("sleep 3; printf should-not-replay", { signal: controller.signal });
  const rejected = assert.rejects(running, /interrupted.*shell was restarted.*unknown.*Nothing was replayed/i);
  await assert.rejects(session.exec("printf concurrent"), /busy/);
  assert.throws(() => session.write("printf manual\n"), /model command/);
  controller.abort(); await rejected;
  assert.equal(session.snapshot().connected, true);
  assert.equal(session.snapshot().busy, false);
  assert.equal(session.snapshot().notice, "shellReset");
  assert.equal((await session.exec("printf still-connected")).output, "still-connected");
  assert.equal(session.snapshot().notice, undefined);
  assert.doesNotMatch(session.snapshot().output, /should-not-replay/);
  assert.equal(connections(), 1);
  assert.deepEqual(counts(), { shells: 2, execs: 0 });
});

test("SSH wrappers suppress only the matching nonce echo and preserve output across packet boundaries", () => {
  const frame = new SSHCommandFrame("echo hello");
  const prefix = frame.input.match(/\\033\]633;Piora;[a-f0-9]+;/)[0].replace("\\033", "\x1b");
  const text = "eval 'quoted'; printf '\\033]633;Piora;literal\\007'\n已完成\x1b[0m";
  const wire = "Welcome!\r\n$ " + frame.input.replaceAll("\n", "\r\n") + prefix + "start\x07" + text + prefix + "17;/some;path\x07";
  for (const size of [1, 3, 31, wire.length]) {
    const item = size === 1 ? frame : new SSHCommandFrame("echo hello");
    const nonce = item.input.match(/\\033\]633;Piora;([a-f0-9]+);/)[1];
    const data = wire.replaceAll(prefix.split(";")[2], nonce);
    const chunks = [];
    for (let i = 0; i < data.length; i += size) chunks.push(item.receive(data.slice(i, i + size)));
    assert.equal(chunks.map(chunk => chunk.before).join(""), "Welcome!\r\n$ ");
    assert.equal(chunks.map(chunk => chunk.output).join(""), text);
    assert.deepEqual(chunks.filter(chunk => chunk.completed).map(chunk => chunk.completed), [{ code: 17, cwd: "/some;path" }]);
  }
});

test("SSH handles echoed multiline commands without deleting real output or manual input", { timeout: 15000 }, async t => {
  const { session } = await fixture(t, { echo: true });
  const chunks = [];
  const first = await session.exec("printf 'eval command\\n'\nprintf '%s' 'printf real output 中文'", { onData: data => chunks.push(data.toString()) });
  assert.equal(first.output, "eval command\nprintf real output 中文");
  assert.equal(chunks.join(""), first.output);
  assert.equal(session.snapshot().output, first.output);
  session.write("printf 'manual line\\n'\n");
  const second = await session.exec("printf %s next");
  assert.equal(second.output, "next");
  assert.match(session.snapshot().output, /manual line/);
  assert.doesNotMatch(session.snapshot().output, /633;Piora/);
});

test("readline horizontal scrolling can truncate both copies of the command nonce", () => {
  const frame = new SSHCommandFrame("echo before\nprintf hello\necho after");
  const prefix = frame.input.match(/\\033\]633;Piora;[a-f0-9]+;/)[0].replace("\\033", "\x1b");
  const [first, middle, last] = frame.input.split("\n");
  const echo = "\r<" + first.slice(-30) + " \b\r\n> " + middle + "\r\n> \r<" + last.slice(-44) + " \b\r\n";
  const body = "before\r\nhelloafter\r\n";
  const chunk = frame.receive("Welcome!\r\n$ " + echo + prefix + "start\x07" + body + prefix + "0;/home\x07$ ");
  assert.deepEqual(chunk, { before: "Welcome!\r\n$ ", output: body, completed: { code: 0, cwd: "/home" }, after: "$ " });
});

test("Ctrl+C acknowledged by the current shell preserves cwd and environment", { timeout: 15000 }, async t => {
  const { session, counts, connections } = await fixture(t, { emulateInterrupt: true });
  await session.exec("mkdir sub && cd sub && export PIORA_HELD=yes");
  const ready = Promise.withResolvers();
  const running = session.exec("printf waiting; read -r line", { onData: () => ready.resolve() });
  const failure = assert.rejects(running, /interrupted by user.*shell is ready/);
  await ready.promise;
  await Promise.all([session.stopExecution(), session.stopExecution(), failure]);
  assert.equal(session.snapshot().notice, "interrupted");
  assert.equal(session.snapshot().connected, true);
  assert.match(session.snapshot().cwd, /\/sub$/);
  assert.equal((await session.exec("printf %s \"$PIORA_HELD\"")).output, "yes");
  assert.equal(connections(), 1);
  assert.deepEqual(counts(), { shells: 1, execs: 0 });
});

test("a timeout recovers only the blocked shell while sibling terminal, forwarding and SFTP stay live", { timeout: 20000 }, async t => {
  const { session, connections, counts } = await fixture(t);
  changeSSHBinding(session, "owner");
  const child = await duplicateSSHSession(session);
  t.after(() => closeSSHSession(child.id));
  assert.notEqual(session.id, child.id);
  assert.equal(child.snapshot().connectionId, session.snapshot().connectionId);
  assert.equal(child.snapshot().ownerSessionId, "owner");
  assert.equal(child.snapshot().mode, "independent");
  assert.equal(child.snapshot().agentSessionId, undefined);
  await child.exec("mkdir peer && cd peer && export PIORA_PEER=present");
  assert.match(child.snapshot().cwd, /\/peer$/);
  assert.equal(session.snapshot().cwd, ".");
  const [files, otherFiles] = await Promise.all([session.sftp(), child.sftp()]);
  assert.equal(files, otherFiles);
  const forwarded = await session.forwardOut("127.0.0.1", 8080);
  const blocked = assert.rejects(session.exec("sleep 3; printf outdated", { timeout: 1 }), /timed out after 1 second .*1–3600.*still connected.*state is unknown/);
  assert.equal(session.snapshot().busy, true);
  assert.equal(child.snapshot().busy, false);
  assert.equal((await child.exec("printf peer-ok")).output, "peer-ok");
  await blocked;
  assert.equal(session.snapshot().connected, true);
  assert.equal(session.snapshot().notice, "shellReset");
  assert.equal(session.snapshot().busy, false);
  assert.equal(connections(), 1);
  assert.deepEqual(counts(), { shells: 3, execs: 0 });
  assert.equal((await session.exec("printf fresh")).output, "fresh");
  assert.doesNotMatch(session.snapshot().output, /outdated|peer-ok/);
  assert.equal((await child.exec("printf %s \"$PIORA_PEER\"")).output, "present");
  assert.equal(await session.sftp(), files);
  const msg = once(forwarded, "data");
  forwarded.write("still routed");
  assert.equal((await msg)[0].toString(), "still routed");
  forwarded.close();
  session.close();
  await assert.rejects(session.sftp(), /disconnected/);
  assert.equal(await child.withTransfer(sftp => new Promise((resolvePath, reject) => {
    sftp.realpath(".", (error, path) => error ? reject(error) : resolvePath(path));
  })), "/home/test");
  assert.equal((await child.exec("printf last-tab")).output, "last-tab");
  await session.connect();
  assert.equal(connections(), 1);
  assert.equal((await session.exec("printf rejoined")).output, "rejoined");
  closeSSHSession(child.id);
  assert.equal((await session.exec("printf original")).output, "original");
});

test("SSH terminal control and active transfers cannot move a shared transport between tasks", { timeout: 15000 }, async t => {
  const { session, clients, connections } = await fixture(t);
  changeSSHBinding(session, "task");
  const child = await duplicateSSHSession(session);
  t.after(() => closeSSHSession(child.id));
  session.takeControl();
  assert.equal(session.snapshot().ownerSessionId, "task");
  assert.equal(session.snapshot().mode, "independent");
  changeSSHBinding(session, "task");
  const transfer = session.beginTransfer();
  assert.equal(session.snapshot().transfers, 1);
  assert.throws(() => session.takeControl(), /busy/);
  assert.throws(() => changeSSHBinding(session, undefined, "task"), error => error.code === "busy");
  transfer.release();
  transfer.release();
  assert.equal(session.snapshot().transfers, 0);
  changeSSHBinding(session, undefined, "task");
  assert.equal(session.snapshot().ownerSessionId, "task");
  assert.throws(() => changeSSHBinding(session, "other"), error => error.code === "alreadyBound");
  assert.throws(() => changeSSHBinding(child, "other"), error => error.code === "alreadyBound");
  const active = child.beginTransfer();
  child.close();
  assert.equal(active.signal.aborted, true);
  assert.equal(child.snapshot().transfers, 0);
  assert.equal(session.snapshot().connected, true);
  await child.connect();
  assert.equal(connections(), 1);
  child.close();
  const [client] = clients;
  const closed = once(client, "close");
  session.close();
  await closed;
  assert.equal(clients.size, 0);
});

test("network loss marks every sibling offline and concurrent explicit reconnects share one new client", { timeout: 15000 }, async t => {
  const { session, clients, connections } = await fixture(t);
  const child = await duplicateSSHSession(session);
  t.after(() => closeSSHSession(child.id));
  const offline = [session, child].map(terminal => new Promise(done => {
    const off = terminal.subscribe(event => {
      if (event.type === "status" && !event.connected) { off(); done(); }
    });
  }));
  const [serverClient] = clients;
  serverClient.end();
  await Promise.all(offline);
  for (const terminal of [session, child]) {
    assert.equal(terminal.snapshot().connected, false);
    assert.equal(terminal.snapshot().notice, "connectionLost");
    await assert.rejects(terminal.exec("printf not-replayed"), /disconnected/);
  }
  await Promise.all([session.connect(), child.connect()]);
  assert.equal(connections(), 2);
  assert.equal((await session.exec("printf one", { timeout: 86400, background: true })).output, "one");
  assert.equal((await child.exec("printf two")).output, "two");
  await assert.rejects(session.exec("printf wrong", { timeout: 3601 }), /3600/);
  await assert.rejects(session.exec("printf wrong", { timeout: 86401, background: true }), /86400/);
});

test("deleting the source cancels an opening duplicate and disposes its late channel", { timeout: 15000 }, async t => {
  const waiting = Promise.withResolvers();
  const { session, connections } = await fixture(t, {
    onShell: (attempt, accept) => {
      if (attempt !== 3) return false;
      waiting.resolve(accept);
      return true;
    },
  });
  const source = await duplicateSSHSession(session);
  t.after(() => closeSSHSession(source.id));
  const before = listSSHSessions().length;
  const pending = assert.rejects(duplicateSSHSession(source), /cancelled|aborted/);
  const accept = await waiting.promise;
  closeSSHSession(source.id);
  await pending;
  const late = accept();
  late.resume(); // ssh2 emits server-side close after its input stream drains.
  await once(late, "close");
  assert.equal(listSSHSessions().length, before - 1);
  assert.equal((await session.exec("printf survivor")).output, "survivor");
  assert.equal(connections(), 1);
});

test("keepalive is applied to authenticated clients, not separately for every terminal", { timeout: 15000 }, async t => {
  const options = [];
  const tcp = new Map();
  const keepAlive = Socket.prototype.setKeepAlive;
  t.mock.method(Socket.prototype, "setKeepAlive", function (enabled, delay) {
    tcp.set(this, [enabled, delay]);
    return keepAlive.call(this, enabled, delay);
  });
  const connect = ssh2.Client.prototype.connect;
  t.mock.method(ssh2.Client.prototype, "connect", function (input) {
    options.push([input.keepaliveInterval, input.keepaliveCountMax]);
    if (input.keepaliveInterval) assert.deepEqual(tcp.get(input.sock), [true, input.keepaliveInterval]);
    return connect.call(this, input);
  });
  const { session } = await fixture(t);
  const other = await duplicateSSHSession(session);
  t.after(() => closeSSHSession(other.id));
  assert.deepEqual(options, [[readSSHSettings().keepaliveSeconds * 1000, 3]]);
});

test("SFTP open timeout releases all waiters, closes late channels and permits a fresh attempt", { timeout: 15000 }, async t => {
  const waiting = Promise.withResolvers();
  let attempts = 0;
  const { session } = await fixture(t, {
    onSftp: accept => {
      if (++attempts !== 1) return false;
      waiting.resolve(accept);
      return true;
    },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const failed = assert.rejects(session.withTransfer(async () => assert.fail("stale SFTP")), /SFTP request timed out/);
  const other = assert.rejects(session.sftp(), /SFTP request timed out/);
  const accept = await waiting.promise;
  t.mock.timers.tick(15_000);
  t.mock.timers.reset();
  await Promise.all([failed, other]);
  assert.equal(session.snapshot().transfers, 0);
  const late = accept();
  await once(late, "close");
  const files = await session.sftp();
  assert.equal(await session.sftp(), files);
  assert.equal(attempts, 2);
  assert.equal((await session.exec("printf ok")).output, "ok");
});

test("the authenticated transport survives a refused replacement shell and an explicit retry", { timeout: 15000 }, async t => {
  const waiting = Promise.withResolvers();
  const { session, connections } = await fixture(t, {
    onShell: (attempt, _accept, reject) => {
      if (attempt !== 2) return false;
      waiting.resolve(reject);
      return true;
    },
  });
  const running = assert.rejects(session.exec("sleep 3"), /interrupted.*unknown/);
  const stopping = session.stopExecution();
  const refuse = await waiting.promise;
  assert.equal(session.snapshot().busy, true);
  assert.equal(session.snapshot().connected, true);
  await assert.rejects(session.exec("printf out-of-order"), /busy/);
  refuse();
  await Promise.all([running, stopping]);
  assert.equal(session.snapshot().connected, false);
  assert.equal(session.snapshot().notice, "shellUnavailable");
  await session.connect();
  assert.equal(connections(), 1);
  assert.equal((await session.exec("printf recovered")).output, "recovered");
});

test("late events from a retired channel cannot enter the next command or close its shell", async t => {
  // Inject data at the channel boundary to cover packet orderings a real
  // ssh2 server cannot deliberately schedule after it acknowledged close.
  const channels = [];
  const client = {
    shell(_options, ready) {
      const channel = new EventEmitter();
      channel.stderr = new EventEmitter();
      channel.write = data => { if (data !== "\x03") channel.input = data; };
      channel.close = () => {};
      channels.push(channel);
      ready(undefined, channel);
      channel.emit("data", Buffer.from("shell greeting\n"));
    },
  };
  const transport = { id: "mock", members: new Set(), attach: async () => client, detach() {} };
  const session = new SSHSession({ host: "fake", username: "user" }, {}, transport);
  t.after(() => session.close());
  await session.connect();
  const captured = [];
  const old = channels[0];
  const pending = assert.rejects(session.exec("first", { onData: data => captured.push(data.toString()) }), /shell was restarted/);
  const stopping = session.stopExecution();
  old.emit("error", new Error("interrupted"));
  await Promise.all([pending, stopping]);
  assert.deepEqual(captured, [], "startup text from the new shell cannot enter the old result");
  const current = channels[1];
  const next = session.exec("second");
  const emit = (channel, data) => channel.emit("data", Buffer.from(data));
  const marker = channel => channel.input.match(/\\033\]633;Piora;[a-f0-9]+;/)[0].replace("\\033", "\x1b");
  emit(current, marker(current) + "start\x07new");
  emit(old, marker(old) + "start\x07old" + marker(old) + "0;/stale\x07");
  old.stderr.emit("data", Buffer.from("old error"));
  old.emit("close");
  assert.equal(session.snapshot().busy, true);
  emit(current, " result" + marker(current) + "0;/current\x07");
  assert.deepEqual(await next, { output: "new result", exitCode: 0 });
  assert.equal(session.snapshot().cwd, "/current");
  assert.equal(session.snapshot().connected, true);
  assert.doesNotMatch(session.snapshot().output, /old|stale/);
});
