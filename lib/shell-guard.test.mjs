import assert from "node:assert/strict";
import test from "node:test";
import { createBashTool } from "@earendil-works/pi-coding-agent";
import { discoverWindowsBash } from "./windows-bash.ts";
import {
  DEFAULT_SHELL_TIMEOUT_SECONDS,
  readShellTimeoutSeconds,
  resolveShellGuard,
} from "../extensions/piora-shell-guard.ts";
import registerPioraShellGuard from "../extensions/piora-shell-guard.ts";

test("readShellTimeoutSeconds honors env overrides with sane bounds", () => {
  assert.equal(DEFAULT_SHELL_TIMEOUT_SECONDS, 1800);
  assert.equal(readShellTimeoutSeconds({}), DEFAULT_SHELL_TIMEOUT_SECONDS);
  assert.equal(readShellTimeoutSeconds({ PIORA_SHELL_TIMEOUT_SECONDS: "120" }), 120);
  assert.equal(readShellTimeoutSeconds({ PIORA_SHELL_TIMEOUT_SECONDS: "0" }), DEFAULT_SHELL_TIMEOUT_SECONDS);
  assert.equal(readShellTimeoutSeconds({ PIORA_SHELL_TIMEOUT_SECONDS: "nope" }), DEFAULT_SHELL_TIMEOUT_SECONDS);
});

test("a default timeout is injected when the model omits one", () => {
  assert.deepEqual(resolveShellGuard({ command: "ls -la" }, 600), { kind: "run", timeout: 600 });
  assert.deepEqual(resolveShellGuard({ command: "npm run build" }, 300), { kind: "run", timeout: 300 });
  assert.deepEqual(resolveShellGuard({ command: "npm test" }, 300), { kind: "run", timeout: 300 });
});

test("an explicit timeout passes through untouched and bypasses rejection", () => {
  assert.deepEqual(resolveShellGuard({ command: "ls", timeout: 30 }, 600), { kind: "run", timeout: 30 });
  const server = resolveShellGuard({ command: "npm run dev", timeout: 15 }, 600);
  assert.equal(server.kind, "run");
  assert.equal(server.timeout, 15);
});

test("long-running server and watch commands are rejected with guidance", () => {
  for (const command of [
    "npm run dev",
    "pnpm dev",
    "yarn start",
    "next dev",
    "vite",
    "vite --host",
    "npx serve dist",
    "tsc --watch",
    "node --watch app.js",
    "python -m http.server 8080",
    "uvicorn app:app --reload",
    "tail -f dev.log",
  ]) {
    const result = resolveShellGuard({ command }, 600);
    assert.equal(result.kind, "reject", `expected rejection for: ${command}`);
    assert.equal(result.category, "long-running", command);
    assert.match(result.message, /background/);
  }
});

test("build and one-shot commands stay allowed", () => {
  for (const command of [
    "npm run build",
    "vite build",
    "npm run lint",
    "git status",
    "pytest -q",
    "deno test",
  ]) {
    const result = resolveShellGuard({ command }, 600);
    assert.equal(result.kind, "run", `expected approval for: ${command}`);
  }
});

test("commands that intentionally background their server are allowed", () => {
  for (const command of [
    "npm run dev > dev.log 2>&1 &",
    "nohup npm run dev > dev.log 2>&1 &",
    "Start-Process npm -ArgumentList 'run','dev'",
  ]) {
    const result = resolveShellGuard({ command }, 600);
    assert.equal(result.kind, "run", `expected approval for: ${command}`);
  }
  const managedBg = resolveShellGuard({ command: "npm run dev", run_in_background: true }, 600);
  assert.deepEqual(managedBg, { kind: "run" });
  const interactiveBg = resolveShellGuard({ command: "git commit", run_in_background: true }, 600);
  assert.equal(interactiveBg.kind, "reject");
  assert.equal(interactiveBg.category, "interactive");
});

function registerHandler(readTimeout = () => DEFAULT_SHELL_TIMEOUT_SECONDS) {
  let handler;
  registerPioraShellGuard({
    registerTool: () => assert.fail("must preserve configured SDK tools"),
    on: (event, callback) => { assert.equal(event, "tool_call"); handler = callback; },
  }, readTimeout);
  return handler;
}

test("the extension patches shell arguments without replacing tools", () => {
  const handler = registerHandler();
  for (const toolName of ["bash", "powershell"]) {
    const input = { command: "echo test" };
    assert.equal(handler({ toolName, input }), undefined);
    assert.equal(input.timeout, 1800);
    assert.equal(handler({ toolName, input: { command: "npm run dev" } }).block, true);
    assert.equal(handler({ toolName, input: { command: "git commit" } }).block, true);
  }
  const input = { command: "git commit" };
  handler({ toolName: "other-tool", input });
  assert.equal(input.timeout, undefined);
});

test("existing sessions use the newly saved timeout on the next shell call", () => {
  let timeout = 1800;
  const handler = registerHandler(() => timeout);
  const first = { command: "echo first" };
  handler({ toolName: "bash", input: first });
  assert.equal(first.timeout, 1800);
  timeout = 2400;
  const second = { command: "echo second" };
  handler({ toolName: "powershell", input: second });
  assert.equal(second.timeout, 2400);
});

test("guarded bash still executes with the configured executable and command prefix", async (t) => {
  const shellPath = discoverWindowsBash();
  if (process.platform === "win32" && !shellPath) { t.skip("Git Bash is not installed"); return; }
  const tool = createBashTool(process.cwd(), { shellPath, commandPrefix: "export PIORA_SHELL_GUARD_TEST=configured" });
  const input = { command: 'printf "%s" "$PIORA_SHELL_GUARD_TEST"' };
  assert.equal(registerHandler()({ toolName: "bash", input }), undefined);
  const result = await tool.execute("guard-test", input);
  assert.equal(result.content[0].text, "configured");
});

test("harmless arguments, quoted text, help and script bodies do not become commands", () => {
  for (const command of [
    'rg "git commit" README.md', 'echo "npm run dev"', 'printf "%s" "Read-Host; git commit"',
    "vite --version", "npx vite --version", "vite --help", "uvicorn --version", "git commit --help",
    "git commit --dry-run", "node -e 'console.log(\"git commit\")'",
    "cat <<'EOF'\nnpm run dev\ngit commit\nEOF", 'Get-Content "git commit"',
  ]) assert.equal(resolveShellGuard({ command }, 600).kind, "run", command);
});

test("checks each real foreground command without mistaking quoted separators or redirection", () => {
  for (const command of [
    'cd "folder with spaces" && npm run dev', 'echo "safe; text"; git commit',
    "echo Start-Process; npm run dev", "npm run dev > dev.log 2>&1", "git -C repo commit", 'npm run "dev"',
    '"C:\\tools\\vite.cmd" --host',
  ]) assert.equal(resolveShellGuard({ command }, 600).kind, "reject", command);
  for (const command of ['npm run dev > dev.log 2>&1 &', 'npm run dev & echo ready', 'Start-Process npm -ArgumentList "run","dev"']) {
    assert.equal(resolveShellGuard({ command }, 600).kind, "run", command);
  }
});

test("interactive commands are rejected while non-interactive forms pass", () => {
  for (const command of ["git commit", "git commit --amend", "git rebase -i HEAD~3", "git add -p", "git checkout -p", "Read-Host"]) {
    const result = resolveShellGuard({ command }, 600);
    assert.equal(result.kind, "reject", `expected rejection for: ${command}`);
    assert.equal(result.category, "interactive", command);
    assert.match(result.message, /interactive/);
  }
  for (const command of [
    'git commit -m "fix"',
    'git commit -am "fix"',
    "git commit --amend --no-edit",
    "git commit -F message.txt",
    "git add -A",
    "git add --help",
    "git rebase main",
  ]) {
    const result = resolveShellGuard({ command }, 600);
    assert.equal(result.kind, "run", `expected approval for: ${command}`);
  }
});

test("protects Piora host, desktop and renderer targets even with explicit timeouts", async () => {
  const { targetsHost } = await import("./shell/host-process-protection.ts");
  const host = { port: 64352, pids: [1467, 7789] };
  for (const command of [
    "Get-NetTCPConnection -LocalPort 64352 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }",
    "kill %1; powershell Get-NetTCPConnection -LocalPort 64352 | Stop-Process -Force",
    "pwsh -Command 'Stop-Process -Id 1467 -Force'",
    "Stop-Process -Id (Get-NetTCPConnection -LocalPort $env:PI_WEB_PORT).OwningProcess",
    "taskkill.exe /f /PID 7789", "taskkill /im Piora.exe /T", "Stop-Process -Name 'Piora'",
    "kill -9 $(lsof -t -i:64352)", "lsof -ti :64352 | xargs kill -9",
    "fuser -k 64352/tcp", "npx kill-port 64352", "kill -TERM 1467", "Get-Process Piora | Stop-Process",
  ]) assert.equal(targetsHost(command, host), true, command);
  for (const command of [
    'rg "kill 1467" README.md', 'echo "Stop-Process -Id 1467"', "Get-NetTCPConnection -LocalPort 64352",
    "Stop-Process -Id 14670", "kill -9 443", "taskkill /PID 17789", "npx kill-port 6435",
    "Get-NetTCPConnection -LocalPort 3000 | ForEach-Object { Stop-Process -Id $_.OwningProcess }",
    "fuser 64352/tcp", "curl http://localhost:64352", "pkill -f another-app",
  ]) assert.equal(targetsHost(command, host), false, command);
  for (const toolName of ["bash", "powershell"]) {
    const result = await registerHandler()({ toolName, input: { command: "kill " + process.pid, timeout: 1 } });
    assert.equal(result.block, true);
    assert.match(result.reason, /Piora/);
  }
});

test("host protection follows explicit port and process assignments across shell statements and pipelines", async () => {
  const { targetsHost } = await import("./shell/host-process-protection.ts");
  const host = { port: 64352, pids: [1467, 7789] };
  for (const script of [
    "$port = 64352\n$conns = Get-NetTCPConnection -LocalPort $port\n$targets = $conns.OwningProcess\nStop-Process -Id $targets -Force",
    "$web = (Get-NetTCPConnection -LocalPort 64352).OwningProcess; Stop-Process -Id $WEB",
    "$targets = Get-NetTCPConnection -LocalPort 64352 |\n  Select-Object -ExpandProperty OwningProcess\n$targets | Stop-Process",
    "$conns = Get-NetTCPConnection -LocalPort 64352; foreach ($conn in $conns) {\n Stop-Process -Id $conn.OwningProcess\n}",
    "Get-NetTCPConnection -LocalPort 64352 |\n  ForEach-Object {\n    # restart\n    Stop-Process -Id $_.OwningProcess\n  }",
    "Get-NetTCPConnection | Where-Object { $_.LocalPort -eq 64352 } | ForEach-Object { Stop-Process -Id $_.OwningProcess }",
    "$p = Get-Process -Name 'Piora'; Stop-Process -InputObject $p",
    "$p = 7789; taskkill.exe /PID $p /F",
    "owner=$(lsof -t -i:64352)\nkill -TERM \"$owner\"",
    "Get-NetTCPConnection -LocalPort 64352\n  | ForEach-Object { Stop-Process -Id $_.OwningProcess }",
    "lsof -ti ':64352' | xargs kill -9",
    "powershell -Command \"Get-NetTCPConnection -LocalPort 64352 | Stop-Process\"",
    "Get-NetTCPConnection -LocalPort 64352 | ForEach-Object { Stop-Process -Id 3000,$_.OwningProcess }",
    "PORT=64352; npx kill-port $PORT",
    "Get-Process Piora; Stop-Process -Id 1467 -WhatIf:$false",
    "Get-NetTCPConnection -LocalPort 3000; Stop-Process -Id 3000; Stop-Process -Id 1467",
  ]) assert.equal(targetsHost(script, host), true, script);
});

test("host protection leaves diagnostics and unrelated cleanup alone, including after host lookups", async () => {
  const { targetsHost } = await import("./shell/host-process-protection.ts");
  const host = { port: 64352, pids: [1467, 7789] };
  for (const script of [
    "Get-NetTCPConnection -LocalPort 64352; Stop-Process -Id 3000",
    "Get-Process -Name Piora | Select Name; Stop-Process -Name fixture",
    "Get-NetTCPConnection -LocalPort 3000; curl http://localhost:64352; taskkill /PID 3000 /F",
    "$port = 3000; Get-NetTCPConnection -LocalPort $port | ForEach-Object { Stop-Process -Id $_.OwningProcess }",
    "$connections = Get-NetTCPConnection -LocalPort 64352\n$connections = Get-NetTCPConnection -LocalPort 3000\nStop-Process -Id $connections.OwningProcess",
    "$hostPid = 1467; $otherPid = 3000; Stop-Process -Id $otherPid",
    "Get-Process Piora-test | Stop-Process",
    "Get-NetTCPConnection -LocalPort 64352 | ForEach-Object { Stop-Process -Id 3000 -Force }",
    "Stop-Process -Id (Get-NetTCPConnection -LocalPort 1467).OwningProcess",
    "PORT=3000; npx kill-port $PORT",
    "kill -0 1467", "Stop-Process -Id 1467 -WhatIf", "Stop-Process -Id 1467 -WhatIf:$true",
    "Stop-Process -Id 3000 # Stop-Process -Id 1467",
    "Write-Output 'Get-NetTCPConnection -LocalPort 64352 | Stop-Process'; Stop-Process -Id 3000",
    "rg 'kill 1467' logs; kill -9 3000",
  ]) assert.equal(targetsHost(script, host), false, script);
});

test("desktop renderer lookup shares concurrent requests and releases its IPC listener", async t => {
  const previous = process.env.PIORA_DESKTOP_NETWORK_IPC;
  const connected = Object.getOwnPropertyDescriptor(process, "connected");
  const send = Object.getOwnPropertyDescriptor(process, "send");
  const count = process.listenerCount("message");
  const sent = [];
  t.after(() => {
    if (previous === undefined) delete process.env.PIORA_DESKTOP_NETWORK_IPC;
    else process.env.PIORA_DESKTOP_NETWORK_IPC = previous;
    if (connected) Object.defineProperty(process, "connected", connected);
    else delete process.connected;
    if (send) Object.defineProperty(process, "send", send);
    else delete process.send;
  });
  process.env.PIORA_DESKTOP_NETWORK_IPC = "1";
  Object.defineProperty(process, "connected", { configurable: true, value: true });
  process.send = message => { sent.push(message); return true; };
  const handler = registerHandler();
  const renderer = 8000001;
  const blocked = handler({ toolName: "powershell", input: { command: "Stop-Process -Id " + renderer, timeout: 5 } });
  const allowed = handler({ toolName: "bash", input: { command: "kill 8000002" } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "pi-desktop:host-pids-request");
  const type = "pi-desktop:host-pids-response";
  process.emit("message", { type, requestId: "stale", pids: [8000002] });
  process.emit("message", { type, requestId: sent[0].requestId, pids: [renderer] });
  assert.equal((await blocked).block, true);
  assert.equal(await allowed, undefined);
  assert.equal(process.listenerCount("message"), count);
});

test("desktop authentication refusal identifies Piora without disclosing credentials", async () => {
  const { createJiti } = await import("jiti");
  const { guardAppRequest } = await createJiti(import.meta.url).import("./http/guard-app-request.ts");
  const old = process.env.PI_DESKTOP_TOKEN;
  process.env.PI_DESKTOP_TOKEN = "unit-credential";
  try {
    for (const pathname of ["/", "/api/health"]) {
      const response = guardAppRequest(new Request("http://127.0.0.1:64352" + pathname, { headers: { host: "127.0.0.1:64352" } }));
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("X-Piora-Local-Service"), "true");
      const body = await response.text();
      assert.match(body, /Piora local service/);
      assert.doesNotMatch(body, /unit-credential/);
    }
  } finally {
    if (old === undefined) delete process.env.PI_DESKTOP_TOKEN;
    else process.env.PI_DESKTOP_TOKEN = old;
  }
});
