import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { createBashToolDefinition, createPowerShellToolDefinition } from "@earendil-works/pi-coding-agent";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) } });
const { canPreserveCommand } = await jiti.import("./preservable-command.ts");
const { preserveRunningShells } = await jiti.import("./interrupt.ts");
const { getBackgroundTaskManager } = await jiti.import("./manager.ts");
const { installSessionBackgroundShells } = await jiti.import("./shell-integration.ts");
const { installSessionEnvTools } = await jiti.import("../identities/env-runtime.ts");
const { saveScopeEntries } = await jiti.import("../identities/env-store.ts");
const { discoverWindowsBash } = await jiti.import("../windows-bash.ts");
const windows = process.platform === "win32";
const shellPath = discoverWindowsBash();

test("only recognized, single foreground jobs can be handed off", () => {
  for (const command of ["npm test", "npm.cmd run build", "npm run test:desktop:e2e", "pnpm dev", "tsc --watch",
    "node --test test.mjs", "python -m pytest", "cargo build", "curl -fL https://example.com/file -o file",
    "wget https://example.com/archive", "vite --port 5000"]) assert.equal(canPreserveCommand(command, "bash"), true, command);
  assert.ok(canPreserveCommand("& 'C:\\Program Files\\nodejs\\node.exe' --test example.mjs", "powershell"));
  assert.ok(canPreserveCommand("Invoke-WebRequest https://example.com -OutFile file.zip", "powershell"));
  for (const command of ["rg needle", "git push", "echo npm test", "npm publish", "npm test && git push", "npm test; rm file",
    "npm test\nSet-Content a b", "npm test > source", "npm test | cat", "npm test &", "npm test $(foo)", "node -e 'write()'",
    "npm run lint -- --fix", "curl -X POST -o out https://example.com", "curl -d data https://example.com -o out",
    "Invoke-WebRequest -Method PUT -OutFile out"]) assert.equal(canPreserveCommand(command, "powershell"), false, command);
});

test("handoff recognizes complete script names and leaves writes and unknown scripts cancellable", () => {
  const writes = [
    "npm run dev:reset-cache", "npm run lint:fix", "pnpm run test:regenerate", "yarn build:publish",
    "bun run test:desktop:e2e:custom", "npm run-script check:unknown", "npm run dev':reset-cache'",
    "npm test -- --update-snapshots", "npm.cmd test -- --update-snapshots=all", "jest --updateSnapshot",
    "vitest --updateSnapshots", "vitest -u", "node --test --test-update-snapshots test.mjs",
    "pytest --snapshot-update", "npm run lint -- --fix=true", "npm run check -- --write",
  ];
  for (const shell of ["bash", "powershell"]) {
    assert.deepEqual(writes.filter(command => canPreserveCommand(command, shell)), [], shell);
    assert.ok(canPreserveCommand("npm run test:desktop:e2e -- --scenario settings-theme", shell));
    assert.ok(canPreserveCommand("npm run dev:desktop", shell));
    assert.ok(canPreserveCommand("npm run build:web", shell));
    assert.ok(canPreserveCommand("npm test -- --test-name-pattern snapshots", shell));
  }
});

test("PowerShell handoff accepts downloads and rejects abbreviated write parameters", () => {
  assert.ok(canPreserveCommand("iwr -Uri https://example.com -OutFile file.zip -UseBasicParsing", "powershell"));
  for (const option of ["-Me POST", "-Bo data", "-InF path", "-CustomM PATCH", "-Fo form"]) {
    assert.equal(canPreserveCommand(`iwr https://example.com ${option} -OutFile file.zip`, "powershell"), false, option);
  }
});

async function eventually(read, message) {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(60);
  }
  assert.fail(message);
}

function fixture(t, shell) {
  const prior = process.env.PI_CODING_AGENT_DIR;
  const testContext = process.env.NODE_TEST_CONTEXT;
  const priorManager = globalThis.__pioraBackgroundTasks;
  const priorSessions = globalThis.__piSessions;
  const cwd = mkdtempSync(join(tmpdir(), "piora-live-handoff-"));
  delete process.env.NODE_TEST_CONTEXT;
  process.env.PI_CODING_AGENT_DIR = join(cwd, "agent");
  globalThis.__pioraBackgroundTasks = undefined;
  const manager = getBackgroundTaskManager();
  const sessionId = "live-handoff-" + shell;
  const events = [];
  globalThis.__piSessions = new Map([[sessionId, {
    isAlive: () => true,
    getTaskRuntimeSnapshot: () => ({ id: sessionId, runtime: "idle", pendingApproval: false, lastPromptFailed: false }),
    notifyBackgroundTaskChanged: (id, status) => events.push({ id, status }),
  }]]);
  const release = () => writeFileSync(join(cwd, "release"), "");
  const controller = new AbortController();
  t.after(async () => {
    release();
    controller.abort();
    await manager.shutdownManagedTasks();
    globalThis.__pioraBackgroundTasks = priorManager;
    globalThis.__piSessions = priorSessions;
    if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext;
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });
  const secret = "fixture-secret-only";
  saveScopeEntries("workspace", cwd, [{ key: "HANDOFF_TOKEN", value: secret, secret: true }]);
  const commandPrefix = "export HANDOFF_PREFIX=preserved";
  const tool = shell === "powershell" ? createPowerShellToolDefinition(cwd) : createBashToolDefinition(cwd, { shellPath, commandPrefix });
  const inner = {
    agent: {}, getToolDefinition: () => tool,
    settingsManager: { getShellPath: () => shellPath, getShellCommandPrefix: () => commandPrefix },
    getAllTools: () => [{ name: shell, sourceInfo: { source: "builtin", path: "builtin:" + shell } }],
  };
  installSessionEnvTools(inner, sessionId, cwd, cwd);
  installSessionBackgroundShells(inner, sessionId, cwd, cwd);
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node worker.cjs" } }));
  writeFileSync(join(cwd, "worker.cjs"), `
    const fs = require("node:fs");
    fs.appendFileSync("starts", process.pid + "\\n");
    console.log("BEFORE", process.env.HANDOFF_PREFIX || "native");
    process.stdout.write(process.env.HANDOFF_TOKEN.slice(0, 8));
    const interval = setInterval(() => {
      if (!fs.existsSync("release")) return;
      clearInterval(interval);
      console.log(process.env.HANDOFF_TOKEN.slice(8));
      console.log("AFTER", process.pid);
    }, 40);
    setTimeout(() => process.exit(70), 30000).unref();
  `);
  const starts = () => existsSync(join(cwd, "starts")) && readFileSync(join(cwd, "starts"), "utf8").trim();
  const updates = [];
  const start = (command, timeout = 45) => tool.execute("tool-1", { command, timeout }, controller.signal, event => updates.push(event));
  return { manager, controller, sessionId, starts, release, start, updates, secret, events };
}

for (const shell of windows ? ["powershell", "bash"] : ["bash"]) {
  test(shell + " keeps the same live npm test worker, logs and permissions after interruption", { timeout: 65_000 }, async t => {
    if (windows && shell === "bash" && !shellPath) return t.skip("Git Bash not installed");
    const { manager, controller, sessionId, starts, release, start, updates, secret, events } = fixture(t, shell);
    const command = windows && shell === "powershell" ? "npm.cmd test" : "npm test";
    const running = start(command);
    const worker = await Promise.race([eventually(starts, "worker did not start"), running.then(result => assert.fail(JSON.stringify(result)))]);
    assert.deepEqual(await manager.listSessionTasks(sessionId), []);
    preserveRunningShells("other-session");
    assert.deepEqual(await manager.listSessionTasks(sessionId), []);
    preserveRunningShells(sessionId);
    preserveRunningShells(sessionId);
    controller.abort();
    const result = await running;
    const count = updates.length;
    const [task, duplicate] = await manager.listSessionTasks(sessionId);
    assert.equal(duplicate, undefined);
    assert.equal(task.status, "running");
    assert.equal(task.id, result.details.backgroundTaskId);
    assert.equal(task.pid, result.details.backgroundTaskPid);
    assert.equal(task.toolCallId, "tool-1");
    assert.equal(task.command, command);
    assert.ok(task.processStartTime);
    assert.ok(task.canStop);
    release();
    await eventually(async () => (await manager.getTask(sessionId, task.id)).status === "completed", "job did not finish");
    assert.equal(starts(), worker, "the original job must not be re-executed");
    assert.deepEqual(events, [{ id: task.id, status: "running" }, { id: task.id, status: "completed" }]);
    assert.equal(updates.length, count, "late output must not enter the interrupted turn");
    const log = readFileSync(task.logPath, "utf8");
    assert.match(log, shell === "bash" ? /BEFORE preserved/ : /BEFORE native/);
    assert.ok(log.includes("AFTER " + worker));
    assert.ok(log.includes("[redacted]"));
    assert.ok(!log.includes(secret));
  });
}

test("a promoted job can be stopped from the background task manager", { timeout: 50_000 }, async t => {
  const { manager, controller, sessionId, starts, start, events } = fixture(t, windows ? "powershell" : "bash");
  const running = start("node --test worker.cjs");
  const pid = await Promise.race([eventually(starts, "worker did not start"), running.then(result => assert.fail(JSON.stringify(result)))]);
  preserveRunningShells(sessionId);
  controller.abort();
  const id = (await running).details.backgroundTaskId;
  const stopped = await manager.stopTask(sessionId, id, { force: true });
  assert.equal(stopped.error, undefined);
  assert.equal(stopped.task.status, "stopped");
  assert.equal((await manager.getTask(sessionId, id)).status, "stopped");
  assert.deepEqual(events.at(-1), { id, status: "stopped" });
  await eventually(() => { try { process.kill(Number(pid), 0); return false; } catch { return true; } }, "stopped worker survived");
});

test("ordinary cancellation keeps the SDK process-tree abort and creates no task", { timeout: 50_000 }, async t => {
  const { manager, controller, sessionId, starts, start } = fixture(t, windows ? "powershell" : "bash");
  const running = start("node --test worker.cjs");
  const pid = await Promise.race([eventually(starts, "node --test failed to start"), running.then(result => assert.fail(JSON.stringify(result)))]);
  controller.abort();
  await assert.rejects(running, /aborted/i);
  await eventually(() => { try { process.kill(Number(pid), 0); return false; } catch { return true; } }, "cancelled worker survived");
  assert.deepEqual(await manager.listSessionTasks(sessionId), []);
});

test("interrupt cancels a snapshot update instead of transferring the live npm job", { timeout: 50_000 }, async t => {
  const { manager, controller, sessionId, starts, start } = fixture(t, windows ? "powershell" : "bash");
  const running = start((windows ? "npm.cmd" : "npm") + " test -- --update-snapshots");
  const pid = await Promise.race([eventually(starts, "worker did not start"), running.then(result => assert.fail(JSON.stringify(result)))]);
  preserveRunningShells(sessionId);
  controller.abort();
  await assert.rejects(running, /aborted/i);
  await eventually(() => { try { process.kill(Number(pid), 0); return false; } catch { return true; } }, "snapshot worker survived");
  assert.deepEqual(await manager.listSessionTasks(sessionId), []);
});

test("a transferred foreground command keeps its SDK timeout", { timeout: 45_000 }, async t => {
  const { manager, controller, sessionId, starts, start } = fixture(t, windows ? "powershell" : "bash");
  const running = start("node --test worker.cjs", 6);
  await Promise.race([eventually(starts, "worker did not start"), running.then(result => assert.fail(JSON.stringify(result)))]);
  preserveRunningShells(sessionId);
  controller.abort();
  const result = await running;
  const id = result.details.backgroundTaskId;
  assert.equal((await manager.getTask(sessionId, id)).status, "running");
  await eventually(async () => ["failed", "interrupted"].includes((await manager.getTask(sessionId, id)).status), "SDK timeout was lost");
});
