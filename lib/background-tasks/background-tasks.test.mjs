import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
