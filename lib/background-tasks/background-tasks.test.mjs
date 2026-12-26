import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": repoRoot } });

const {
  buildBashExitProbeCommand,
  buildPowerShellExitProbeCommand,
  detectBackgroundIntent,
  parseBashExitProbeMarker,
  parsePowerShellExitProbeMarker,
  parseRedirectLogPaths,
} = await jiti.import("./detector.ts");
const { createProcessTracker, isHostProtectedPid } = await jiti.import("./process-probe.ts");
const { getBackgroundTaskManager } = await jiti.import("./manager.ts");
const { BackgroundCompletions } = await jiti.import("./completion.ts");
const { stopWindowsTree } = await jiti.import("./windows-tree.ts");
const { installSessionBackgroundShells } = await jiti.import("./shell-integration.ts");
const {
  listActiveSessionBackgroundSummaries,
  readTaskLogSlice,
  readTaskRecord,
} = await jiti.import("./store.ts");
const { resolveShellGuard } = await jiti.import("../../extensions/piora-shell-guard.ts");
const listRoute = await jiti.import("../../app/api/agent/[id]/background-tasks/route.ts");
const outputRoute = await jiti.import("../../app/api/agent/[id]/background-tasks/[taskId]/output/route.ts");
const stopRoute = await jiti.import("../../app/api/agent/[id]/background-tasks/[taskId]/stop/route.ts");
const deleteRoute = await jiti.import("../../app/api/agent/[id]/background-tasks/[taskId]/route.ts");

test("detectBackgroundIntent distinguishes background launches from ordinary shell commands", () => {
  for (const cmd of [
    "npm run dev > dev.log 2>&1 &",
    "nohup node server.js > out.log 2>&1 &",
    "setsid python worker.py &",
    "Start-Process node -ArgumentList 'server.js'",
    "saps npm -ArgumentList 'run','dev'",
    "Start-Job -ScriptBlock { npm run watch }",
    "cmd /c start /b node app.js",
  ]) {
    assert.equal(detectBackgroundIntent(cmd), true, `expected background intent for: ${cmd}`);
  }
  for (const cmd of [
    "npm run build && npm test",
    'echo "hello & world"',
    "git status",
    "node -e 'console.log(1 & 2)'",
    "npm run dev > dev.log 2>&1",
  ]) {
    assert.equal(detectBackgroundIntent(cmd), false, `expected foreground for: ${cmd}`);
  }
});

test("parseRedirectLogPaths extracts concrete redirect files and ignores null devices and variables", () => {
  const cwd = join(tmpdir(), "piora-bg-parse-cwd");
  const both = parseRedirectLogPaths("nohup npm run dev > logs/dev.log 2>&1 &", cwd);
  assert.equal(both.stdoutPath, join(cwd, "logs", "dev.log"));
  assert.equal(both.stderrPath, undefined);

  const split = parseRedirectLogPaths("node worker.js 1>> out.log 2> err.log &", cwd);
  assert.equal(split.stdoutPath, join(cwd, "out.log"));
  assert.equal(split.stderrPath, join(cwd, "err.log"));

  const ps = parseRedirectLogPaths(
    "Start-Process node -ArgumentList 'server.js' -RedirectStandardOutput 'srv.out' -RedirectStandardError 'srv.err'",
    cwd,
  );
  assert.equal(ps.stdoutPath, join(cwd, "srv.out"));
  assert.equal(ps.stderrPath, join(cwd, "srv.err"));

  const nullRedir = parseRedirectLogPaths("nohup node app.js > /dev/null 2>&1 &", cwd);
  assert.equal(nullRedir.stdoutPath, undefined);

  const varRedir = parseRedirectLogPaths("nohup node app.js > $LOG_FILE 2>&1 &", cwd);
  assert.equal(varRedir.stdoutPath, undefined);
});

test("exit-probe command wrappers and marker parsers handle bash and powershell payloads", () => {
  const marker = join(tmpdir(), "piora-probe-sample.tmp");
  const bashWrapped = buildBashExitProbeCommand("node server.js &", marker);
  assert.match(bashWrapped, /__piora_bg_probe/);
  assert.match(bashWrapped, /trap '__piora_bg_probe' EXIT/);

  const bashWin = parseBashExitProbeMarker("456\t12345\n456\t12345\n789\t\ninvalid\n0\t0\n", "win32");
  assert.deepEqual(bashWin, [
    { pid: 12345, msysPid: 456 },
    { pid: 789, msysPid: 789 },
  ]);
  const bashPosix = parseBashExitProbeMarker("456\t\n456\t\n789\t\n", "linux");
  assert.deepEqual(bashPosix, [{ pid: 456 }, { pid: 789 }]);

  const psWrapped = buildPowerShellExitProbeCommand("Start-Process node", marker);
  assert.match(psWrapped, /Win32_Process/);
  const psParsed = parsePowerShellExitProbeMarker(
    JSON.stringify([
      { ProcessId: 22222, CommandLine: "node server.js" },
      { ProcessId: 22222, CommandLine: "dup" },
      { ProcessId: 33333 },
    ]),
  );
  assert.deepEqual(psParsed, [
    { pid: 22222, commandLine: "node server.js" },
    { pid: 33333 },
  ]);
});

test("managed shell advertises the optional completion signal and watches only requested, running tasks", async t => {
  const priorSessions = globalThis.__piSessions;
  const priorManager = globalThis.__pioraBackgroundTasks;
  t.after(() => { globalThis.__piSessions = priorSessions; globalThis.__pioraBackgroundTasks = priorManager; });
  const registered = [];
  const shell = { execute: async () => assert.fail("should dispatch managed task") };
  const inner = { agent: {}, getAllTools: () => [{ name: "bash", sourceInfo: { source: "builtin", path: "builtin:bash" } }],
    getToolDefinition: () => shell };
  globalThis.__piSessions = new Map([["fixture", { watchBackgroundTask(session, id) {
    assert.equal(session, inner); registered.push(id); return true;
  } }]]);
  globalThis.__pioraBackgroundTasks = { startManagedBackgroundTask: async () => ({
    completedFast: false, task: { id: "bg_test", pid: 123, status: "running" }, initialOutput: "",
  }) };
  installSessionBackgroundShells(inner, "fixture", process.cwd());
  const tool = { name: "bash", parameters: { properties: { command: { type: "string" } } } };
  const prepared = await inner.agent.prepareRequest({ context: { tools: [tool], messages: [{ role: "system", toolsAdded: [tool] }] } });
  assert.equal(prepared.context.tools[0].parameters.properties.notify_on_exit.type, "boolean");
  assert.equal(prepared.context.messages[0].toolsAdded[0].parameters.properties.notify_on_exit.type, "boolean");
  assert.equal(tool.parameters.properties.notify_on_exit, undefined);
  await shell.execute("call1", { command: "server", run_in_background: true });
  const launch = await shell.execute("call2", { command: "build", run_in_background: true, notify_on_exit: true });
  assert.match(launch.content[0].text, /without sleep or polling/);
  assert.deepEqual(registered, ["bg_test"]);
});

test("background exits wake an idle chat once, after user work, with bounded output and no replay after cancellation", async () => {
  const delivered = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let busy = true;
  const queue = new BackgroundCompletions({ sendCustomMessage: async (...args) => delivered.push(args) }, () => !busy);
  for (const status of ["completed", "failed", "stopped"]) {
    queue.watch(status);
    queue.finish({ id: status, status: "running" });
    queue.finish({ id: status, status, exitCode: 7, exitCodeKnown: true,
      description: status === "completed" ? "Download  archive" : "", command: "curl --header private" },
    "omitted-prefix" + "x".repeat(3000) + "last line");
    queue.finish({ id: status, status }, "duplicate");
  }
  await tick(); assert.equal(delivered.length, 0);
  busy = false;
  queue.flush(); await tick();
  assert.equal(delivered.length, 1);
  assert.deepEqual(delivered[0][1], { triggerTurn: true, deliverAs: "followUp" });
  assert.match(delivered[0][0].content, /failed, exit code 7/);
  assert.match(delivered[0][0].content, /last line/);
  assert.doesNotMatch(delivered[0][0].content, /duplicate|omitted-prefix/);
  assert.equal(delivered[0][0].customType, "piora-background-completion");
  assert.deepEqual(delivered[0][0].details.tasks, [
    { title: "Download archive", status: "completed", exitCode: 7 },
    { title: "curl", status: "failed", exitCode: 7 },
    { title: "curl", status: "stopped", exitCode: 7 },
  ]);
  assert.doesNotMatch(JSON.stringify(delivered[0][0].details), /private|last line/);
  assert.equal(queue.active, false);
  queue.watch("cancelled"); queue.finish({ id: "cancelled", status: "failed" });
  queue.clear(); await tick();
  assert.equal(delivered.length, 1);
});

test("a stop verifies the captured grandchildren even if their parent exits first", async () => {
  const targets = [{ pid: 100, processStartTime: "1000" }];
  const living = new Set([100, 101, 102]);
  const closed = [], signalled = [];
  const api = {
    children: async () => new Map([[100, [101]], [101, [102]]]),
    protectedPid: () => false,
    open: async pid => ({ pid, processStartTime: String(pid * 10),
      check: () => ({ alive: living.has(pid) }), close: () => closed.push(pid) }),
    stop: async (pid, force) => {
      signalled.push([pid, force]);
      living.delete(pid); living.delete(101);
    },
  };
  const first = await stopWindowsTree(targets, false, api);
  assert.equal(first.ok, false);
  assert.match(first.error, /102/);
  assert.deepEqual(closed, [100, 101, 102]);
  assert.deepEqual(first.remaining, [{ pid: 102, processStartTime: "1020" }]);
  assert.equal((await stopWindowsTree(first.remaining, true, api)).ok, true);
  assert.deepEqual(signalled, [[100, false], [102, true]]);
  living.add(100);
  for (const open of [async () => null, async () => ({ processStartTime: "1000", check: () => ({ alive: "unknown" }), close() {} }),
    async () => ({ processStartTime: "9999", check: () => ({ alive: true }), close() {} })]) {
    assert.equal((await stopWindowsTree(targets, true, { ...api, open })).ok, false);
  }
  assert.equal(signalled.length, 2, "force never bypasses uncertain ownership");
  assert.equal(probeExit({ alive: "unknown" }), null);
});

test("isHostProtectedPid blocks host process and parent process", () => {
  assert.equal(isHostProtectedPid(process.pid), true);
  if (process.ppid > 0) {
    assert.equal(isHostProtectedPid(process.ppid), true);
  }
  assert.equal(isHostProtectedPid(0), true);
  assert.equal(isHostProtectedPid(-1), true);
});

test("resolveShellGuard allows long-running commands with run_in_background while still blocking interactive commands", () => {
  const bgServer = resolveShellGuard({ command: "npm run dev", run_in_background: true }, 600);
  assert.deepEqual(bgServer, { kind: "run" });

  const bgInteractive = resolveShellGuard({ command: "git commit", run_in_background: true }, 600);
  assert.equal(bgInteractive.kind, "reject");
  assert.equal(bgInteractive.category, "interactive");
});

test("managed background task lifecycle: fast-exit, live stream, incremental slice, stop, dismiss, and API routes", { timeout: 60_000 }, async (t) => {
  const prevDir = process.env.PI_CODING_AGENT_DIR;
  const prevManager = globalThis.__pioraBackgroundTasks;
  const tempAgentDir = mkdtempSync(join(tmpdir(), "piora-bg-agent-"));
  const workDir = mkdtempSync(join(tmpdir(), "piora-bg-work-"));
  process.env.PI_CODING_AGENT_DIR = tempAgentDir;
  globalThis.__pioraBackgroundTasks = undefined;

  t.after(async () => {
    try { await globalThis.__pioraBackgroundTasks?.shutdownManagedTasks(); } catch { /* ignore */ }
    globalThis.__pioraBackgroundTasks = prevManager;
    if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevDir;
    rmSync(tempAgentDir, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  });

  const manager = getBackgroundTaskManager();
  const sessionId = "bg-test-session-1";
  const shell = process.platform === "win32" ? "powershell" : "bash";

  // 1. Fast-exit command completes synchronously without registering a floating task.
  const fastCmd = shell === "powershell"
    ? `& "${process.execPath}" -e "console.log('FAST_OK')"`
    : `"${process.execPath}" -e "console.log('FAST_OK')"`;
  const fastResult = await manager.startManagedBackgroundTask({
    sessionId,
    shell,
    command: fastCmd,
    cwd: workDir,
    fastExitMs: 15_000,
  });
  assert.equal(fastResult.completedFast, true);
  assert.equal(fastResult.exitCode, 0);
  assert.match(fastResult.output, /FAST_OK/);
  assert.equal((await manager.listSessionTasks(sessionId)).length, 0);

  // 2. Long-running command registers as running, streams output, and exposes API routes.
  const scriptPath = join(workDir, "worker.js");
  writeFileSync(
    scriptPath,
    [
      "console.log('BG_LINE_1');",
      "let count = 1;",
      "setInterval(() => {",
      "  count += 1;",
      "  console.log('BG_LINE_' + count);",
      "}, 200);",
    ].join("\n"),
    "utf8",
  );
  const longCmd = shell === "powershell"
    ? `& "${process.execPath}" "${scriptPath}"`
    : `"${process.execPath}" "${scriptPath}"`;

  const started = await manager.startManagedBackgroundTask({
    sessionId,
    shell,
    command: longCmd,
    description: "Long worker fixture",
    cwd: workDir,
    fastExitMs: 350,
  });
  assert.equal(started.completedFast, false);
  const taskId = started.task.id;
  assert.equal(started.task.status, "running");
  assert.equal(started.task.source, "managed");
  assert.equal(started.task.canStop, true);

  // Active summaries include this session while running.
  const activeSummaries = listActiveSessionBackgroundSummaries();
  assert.equal(activeSummaries.some((s) => s.sessionId === sessionId && s.runningCount === 1), true);

  // API GET list
  const listRes = await listRoute.GET(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks`),
    { params: Promise.resolve({ id: sessionId }) },
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.runningCount, 1);
  assert.equal(listBody.tasks[0].id, taskId);

  // Wait deterministically for initial worker output to flush under CI load.
  let out1 = null;
  const outputDeadline = Date.now() + 10_000;
  while (Date.now() < outputDeadline) {
    const res = await outputRoute.GET(
      new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/output`),
      { params: Promise.resolve({ id: sessionId, taskId }) },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    if (/BG_LINE_1/.test(body.content)) {
      out1 = body;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(out1, "expected worker to flush BG_LINE_1 within timeout");
  assert.match(out1.content, /BG_LINE_1/);
  assert.ok(out1.nextOffset > 0);

  let out2 = null;
  const deltaDeadline = Date.now() + 5_000;
  while (Date.now() < deltaDeadline) {
    const res = await outputRoute.GET(
      new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/output?offset=${out1.nextOffset}`),
      { params: Promise.resolve({ id: sessionId, taskId }) },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    out2 = body;
    if (body.nextOffset > out1.nextOffset) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(out2);
  assert.ok(out2.nextOffset >= out1.nextOffset);

  const fullRes = await outputRoute.GET(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/output?full=1`),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(fullRes.status, 200);
  const fullBody = await fullRes.json();
  assert.equal(fullBody.offset, 0);
  assert.match(fullBody.content, /BG_LINE_1/);

  const downloadRes = await outputRoute.GET(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/output?download=1`),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(downloadRes.status, 200);
  assert.match(downloadRes.headers.get("content-disposition") ?? "", /attachment/);
  const downloadedText = await downloadRes.text();
  assert.match(downloadedText, /BG_LINE_1/);

  // Cross-site POST /stop and DELETE are rejected with 403.
  const crossStop = await stopRoute.POST(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/stop`, {
      method: "POST",
      headers: { host: "localhost:30141", origin: "https://evil.example" },
    }),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(crossStop.status, 403);

  const crossDelete = await deleteRoute.DELETE(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}`, {
      method: "DELETE",
      headers: { host: "localhost:30141", "sec-fetch-site": "cross-site" },
    }),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(crossDelete.status, 403);

  // Invalid segment returns 400.
  const badSeg = await listRoute.GET(
    new Request("http://localhost:30141/api/agent/../background-tasks"),
    { params: Promise.resolve({ id: ".." }) },
  );
  assert.equal(badSeg.status, 400);

  // Dismissing a running task returns 409.
  const dismissRunning = await deleteRoute.DELETE(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(dismissRunning.status, 409);

  // Stop task via API route.
  const stopRes = await stopRoute.POST(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: false }),
    }),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(stopRes.status, 200);
  const stopBody = await stopRes.json();
  assert.equal(stopBody.task.status, "stopped");
  assert.ok(typeof stopBody.task.endedAt === "number");
  assert.equal(listActiveSessionBackgroundSummaries().some((s) => s.sessionId === sessionId), false);

  // Direct store slice read still succeeds after stop.
  const storedRecord = readTaskRecord(sessionId, taskId);
  assert.ok(storedRecord);
  const finalSlice = await readTaskLogSlice(storedRecord, { full: true });
  assert.match(finalSlice.content, /BG_LINE_1/);

  // Dismiss succeeds once stopped.
  const dismissDone = await deleteRoute.DELETE(
    new Request(`http://localhost:30141/api/agent/${sessionId}/background-tasks/${taskId}`, { method: "DELETE" }),
    { params: Promise.resolve({ id: sessionId, taskId }) },
  );
  assert.equal(dismissDone.status, 200);
  assert.equal((await manager.listSessionTasks(sessionId)).length, 0);
});

test("process tracker accurately observes detached child liveness and exit status", { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(7), 450)"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  assert.ok(child.pid);
  t.after(() => {
    try { process.kill(child.pid, "SIGKILL"); } catch { /* already exited */ }
  });

  const tracker = await createProcessTracker(child.pid);
  assert.ok(tracker, "expected live process tracker for freshly spawned child");
  assert.equal(tracker.check().alive, true);

  let exited = null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const snap = tracker.check();
    if (!snap.alive) {
      exited = snap;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  tracker.close();

  assert.ok(exited, "expected detached child to exit within timeout");
  assert.equal(exited.alive, false);
  if (process.platform === "win32") {
    assert.equal(exited.exitCodeKnown, true);
    assert.equal(exited.exitCode, 7);
  } else {
    assert.equal(exited.exitCodeKnown, false);
    assert.equal(exited.exitCode, null);
  }
});

const { taskLogTargets } = await jiti.import("./redirects.ts");
const { normalizeTaskRecord, probeExit, taskExit } = await jiti.import("./exit-state.ts");
const { BackgroundTaskManager } = await jiti.import("./manager.ts");
const { taskRecordPath, writeTaskRecord } = await jiti.import("./store.ts");

test("shell redirects distinguish stream order, partial commands and tee copies from quoted or dynamic arguments", () => {
  const cwd = join(tmpdir(), "task-redirect");
  const targets = (command, shell = "bash") => taskLogTargets(command, cwd, shell);
  const file = join(cwd, "build output.log");
  assert.deepEqual(targets('node build >> "build output.log" 2>&1'), [{ path: file, stream: "both" }]);
  assert.deepEqual(targets('node build 2>&1 > "build output.log"'), [{ path: file, stream: "stdout" }]);
  assert.deepEqual(targets("node build 2>> 'build output.log'"), [{ path: file, stream: "stderr" }]);
  assert.deepEqual(targets('node build | tee -a "build output.log"'), [{ path: file, stream: "tee" }]);
  assert.deepEqual(targets('node build | Tee-Object -FilePath "build output.log"', "powershell"), [{ path: file, stream: "tee" }]);
  const compound = 'cd project && export PATH="$PATH" && node build > .tmp_build_fix3.txt 2>&1; echo "exit=$?"; grep -aE "BUILD SUCCESSFUL|BUILD FAILED" .tmp_build_fix3.txt | head -3';
  assert.deepEqual(targets(compound), [{ path: join(cwd, "project", ".tmp_build_fix3.txt"), stream: "both", partial: true }]);
  assert.deepEqual(parseRedirectLogPaths(compound, cwd), {}, "later stdout still belongs to the shell");
  for (const command of [
    "echo '> fake.log'", 'printf "2> fake.log"', 'echo "| tee fake"', "echo foo # > ignored",
    'echo "-RedirectStandardOutput fake.log"', "test a > b", "[[ a > b ]]", "(( n > 0 ))",
    "node app 2>&1", "node app 2>&12", "node app > /dev/null", "node app > NUL",
    "node app > $LOG", 'node app > "$OUT/file.log"', "node app > $(pwd)/out.log",
    "node app > `pwd`/out", "node app > ~/out", "node app > *.log", "node app > ../outside",
    "node app > x:alternate", "node app > //server/share/log", "node app > out > $DYNAMIC",
    "echo ./dir/a>b", "node --version >=2", "echo a \\> out", "node app > 'unterminated",
  ]) assert.deepEqual(targets(command), [], command);
});

test("a task exit is terminal on first observation, without inferring interruption from a DWORD", () => {
  assert.equal(probeExit({ alive: true, exitCodeKnown: true, exitCode: 259 }), null);
  assert.equal(probeExit({ alive: false, exitCodeKnown: true, exitCode: 259 }).status, "failed");
  assert.equal(probeExit({ alive: false, exitCodeKnown: true, exitCode: 0 }).status, "completed");
  assert.equal(taskExit(null, "SIGTERM").status, "interrupted");
  assert.equal(taskExit(-3, undefined, "exited", true).status, "stopped");
  const repaired = normalizeTaskRecord({ status: "running", exitCode: 0xfffffffd, exitCodeKnown: true }, 123);
  assert.equal(repaired.status, "failed");
  assert.equal(repaired.exitCode, -3);
  assert.equal(repaired.endedAt, 123);
  assert.equal(normalizeTaskRecord({ status: "running", exitCode: 259 }).exitCodeKnown, false);
});

test("managed shell reads a redirected workspace log separately, preserves later stdout, and blocks escaping logs", { timeout: 30_000 }, async t => {
  const oldDir = process.env.PI_CODING_AGENT_DIR;
  const oldManager = globalThis.__pioraBackgroundTasks;
  const oldSessions = globalThis.__piSessions;
  const root = mkdtempSync(join(tmpdir(), "piora-redirect-run-"));
  const cwd = join(root, "work");
  const project = join(cwd, "project");
  mkdirSync(project, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  const sessionId = "redirect-run";
  const events = [];
  globalThis.__piSessions = new Map([[sessionId, {
    isAlive: () => true,
    getTaskRuntimeSnapshot: () => ({ id: sessionId, runtime: "idle", pendingApproval: false, lastPromptFailed: false }),
    notifyBackgroundTaskChanged: (_, status) => events.push(status),
  }]]);
  const manager = globalThis.__pioraBackgroundTasks = new BackgroundTaskManager();
  t.after(async () => {
    await manager.shutdownManagedTasks();
    globalThis.__pioraBackgroundTasks = oldManager;
    globalThis.__piSessions = oldSessions;
    if (oldDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldDir;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  writeFileSync(join(project, "worker.js"), "console.log('WORKER_OUT'); console.error('WORKER_ERR');");
  const node = process.execPath.replaceAll("\\", "/");
  const command = 'cd project && "' + node + '" worker.js > "build log.txt" 2>&1; echo AFTER_BUILD; exit 7';
  const started = await manager.startManagedBackgroundTask({ sessionId, shell: "bash", command, cwd, fastExitMs: 0 });
  assert.equal(started.completedFast, false);
  const taskId = started.task.id;
  const get = (query = "") => outputRoute.GET(new Request("http://localhost/output" + query), { params: Promise.resolve({ id: sessionId, taskId }) });
  const deadline = Date.now() + 12_000;
  while (readTaskRecord(sessionId, taskId)?.status === "running" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
  const [task] = await manager.listSessionTasks(sessionId);
  assert.equal(task.status, "failed");
  assert.equal(task.exitCode, 7);
  assert.equal(task.canStop, false);
  assert.equal(task.redirects[0].partial, true);
  assert.equal(task.logMode, "managed");
  assert.match((await (await get()).json()).content, /AFTER_BUILD/);
  const log = await (await get("?redirect=both")).json();
  assert.match(log.content, /WORKER_OUT/);
  assert.match(log.content, /WORKER_ERR/);
  assert.doesNotMatch(log.content, /AFTER_BUILD/);
  assert.equal((await get("?redirect=..%2Fsecret")).status, 404);
  const hidden = join(root, "private");
  mkdirSync(hidden);
  writeFileSync(join(hidden, "secret.txt"), "PRIVATE");
  symlinkSync(hidden, join(cwd, "escape"), process.platform === "win32" ? "junction" : "dir");
  const escaped = { ...readTaskRecord(sessionId, taskId), command: "echo x > escape/secret.txt", logPath: join(cwd, "escape", "secret.txt"), logMode: "redirected" };
  writeTaskRecord(escaped);
  assert.equal((await get("?redirect=stdout")).status, 404);
  assert.equal((await get("?download=1")).status, 404);
  const blocked = await manager.getTask(sessionId, taskId);
  assert.equal(blocked.tailPreview, undefined);
  assert.equal(blocked.canViewFullLog, false);

  // A genuinely old inconsistent JSON record must be terminal on every API.
  writeFileSync(taskRecordPath(sessionId, taskId), JSON.stringify({ ...escaped, status: "running", exitCodeKnown: true, exitCode: -3 }));
  assert.equal((await manager.getTask(sessionId, taskId)).status, "failed");
  assert.equal((await (await get()).json()).status, "failed");
  assert.equal(manager.getActiveSessionSummaries().some(item => item.sessionId === sessionId), false);

  // Force a real short-lived child to exit while the initial snapshot awaits.
  events.length = 0;
  const delayed = new BackgroundTaskManager(async pid => {
    const end = Date.now() + 8_000;
    while (Date.now() < end) {
      try { process.kill(pid, 0); } catch { break; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    return { alive: false, exitCodeKnown: false };
  });
  const exited = await delayed.startManagedBackgroundTask({ sessionId, cwd, command: "exit 9", shell: "bash", fastExitMs: 0 });
  assert.equal(exited.task.status, "failed");
  assert.equal(exited.task.exitCode, 9);
  assert.deepEqual(events, ["failed"]);
  await delayed.shutdownManagedTasks();
});
