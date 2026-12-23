import { isAbsolute, resolve } from "node:path";

export interface DetectedProcessCandidate {
  pid: number;
  msysPid?: number;
  processStartTime?: string;
  commandLine?: string;
}

export interface RedirectLogTargets {
  stdoutPath?: string;
  stderrPath?: string;
}

const NULL_DEVICE_PATTERN = /^(?:\/dev\/null|nul|null|\$null)$/i;

/**
 * Conservative static detector for ad-hoc background launch patterns in shell
 * commands (e.g. `nohup ... &`, `setsid ... &`, `cmd &`, `Start-Process ...`).
 * Normal foreground commands skip exit-probe instrumentation with zero overhead.
 */
export function detectBackgroundIntent(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  if (/\b(?:nohup|setsid|disown)\b/i.test(trimmed)) return true;
  if (/\b(?:start-process|saps|start-job)\b/i.test(trimmed)) return true;
  if (/\bcmd(?:\.exe)?\s+\/c\s+start\b/i.test(trimmed)) return true;

  // Scan for single `&` background operator outside quotes and redirections (`>&`, `2>&1`, `&&`).
  let quote = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === quote) quote = "";
      else if (ch === "\\" && quote === '"' && i + 1 < trimmed.length) i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(trimmed[i - 1]!))) {
      while (i < trimmed.length && trimmed[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < trimmed.length) {
      i += 1;
      continue;
    }
    if (ch === "&") {
      const prev = trimmed[i - 1] ?? "";
      const next = trimmed[i + 1] ?? "";
      if (prev === ">" || prev === "<" || next === ">" || prev === "&" || next === "&") {
        if (next === "&") i += 1;
        continue;
      }
      return true;
    }
  }
  return false;
}

function unquoteToken(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function resolveCandidateLogPath(rawTarget: string, cwd: string): string | undefined {
  const target = unquoteToken(rawTarget).trim();
  if (!target || NULL_DEVICE_PATTERN.test(target)) return undefined;
  if (target.startsWith("&") || target.includes("$") || target.includes("`") || /[\r\n\0<>|*]/.test(target)) {
    return undefined;
  }
  // Convert MSYS /tmp/... paths on Windows if needed; leave POSIX paths intact on POSIX.
  if (process.platform === "win32" && /^\/([a-zA-Z])\/(.*)$/.test(target)) {
    const match = /^\/([a-zA-Z])\/(.*)$/.exec(target)!;
    return resolve(`${match[1]!.toUpperCase()}:\\${match[2]!.replaceAll("/", "\\")}`);
  }
  return isAbsolute(target) ? resolve(target) : resolve(cwd, target);
}

/**
 * Extracts explicit stdout/stderr file redirection targets from a background
 * shell command so the floating drawer can tail redirected log files (e.g.
 * `nohup ffmpeg ... > encode.log 2>&1 &` or `Start-Process ... -RedirectStandardOutput out.log`).
 */
export function parseRedirectLogPaths(command: string, cwd: string): RedirectLogTargets {
  let stdoutPath: string | undefined;
  let stderrPath: string | undefined;

  // PowerShell Start-Process explicit redirections
  const psStdout = /-RedirectStandardOutput\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i.exec(command);
  if (psStdout) {
    stdoutPath = resolveCandidateLogPath(psStdout[1] ?? psStdout[2] ?? psStdout[3] ?? "", cwd);
  }
  const psStderr = /-RedirectStandardError\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i.exec(command);
  if (psStderr) {
    stderrPath = resolveCandidateLogPath(psStderr[1] ?? psStderr[2] ?? psStderr[3] ?? "", cwd);
  }

  // POSIX / bash / PowerShell redirections: `>`, `>>`, `1>`, `2>`, `&>`
  const redirectPattern = /(?:^|[\s;(])(&|1|2)?>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/g;
  for (const match of command.matchAll(redirectPattern)) {
    const fd = match[1] ?? "1";
    const raw = match[2] ?? match[3] ?? match[4] ?? "";
    const resolved = resolveCandidateLogPath(raw, cwd);
    if (!resolved) continue;
    if (fd === "2") {
      stderrPath = resolved;
    } else if (fd === "&") {
      stdoutPath = resolved;
      stderrPath = resolved;
    } else {
      stdoutPath = resolved;
    }
  }

  if (stdoutPath && stderrPath && stdoutPath === stderrPath) {
    stderrPath = undefined;
  }
  return {
    ...(stdoutPath ? { stdoutPath } : {}),
    ...(stderrPath ? { stderrPath } : {}),
  };
}

/**
 * Wraps a bash command with an EXIT trap that records surviving background
 * job PIDs (`jobs -p` + `$!`, plus MSYS `/proc/<pid>/winpid` on Windows Git Bash)
 * into a private marker file without altering the command's exit status.
 */
export function buildBashExitProbeCommand(command: string, markerPath: string): string {
  const escapedMarker = markerPath.replaceAll("\\", "/").replaceAll("'", "'\\''");
  const probeFn = [
    "__piora_bg_probe() {",
    "  local __rc=$?",
    "  local __pids=\"$(jobs -p 2>/dev/null) $!\"",
    "  local __seen=''",
    `  : > '${escapedMarker}' 2>/dev/null || true`,
    "  for __p in $__pids; do",
    "    case \"$__p\" in ''|*[!0-9]*) continue ;; esac",
    "    case \" $__seen \" in *\" $__p \"*) continue ;; esac",
    "    __seen=\"$__seen $__p\"",
    "    if kill -0 \"$__p\" 2>/dev/null; then",
    "      local __winpid=''",
    "      if [ -r \"/proc/$__p/winpid\" ]; then __winpid=\"$(cat \"/proc/$__p/winpid\" 2>/dev/null | tr -cd '0-9')\"; fi",
    `      printf '%s\\t%s\\n' "$__p" "$__winpid" >> '${escapedMarker}' 2>/dev/null || true`,
    "    fi",
    "  done",
    "  return $__rc",
    "}",
    "trap '__piora_bg_probe' EXIT",
  ].join("\n");
  return `${probeFn}\n${command}`;
}

/**
 * Appends a PowerShell child-process probe after a background-intent command
 * while preserving `$LASTEXITCODE` and `$?`.
 */
export function buildPowerShellExitProbeCommand(command: string, markerPath: string): string {
  const escapedMarker = markerPath.replaceAll("'", "''");
  const suffix = [
    "$__piora_bg_ok = $?",
    "$__piora_bg_rc = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } elseif ($__piora_bg_ok) { 0 } else { 1 }",
    "try {",
    "  $__piora_kids = Get-CimInstance Win32_Process -Filter \"ParentProcessId = $PID\" -ErrorAction SilentlyContinue | Select-Object ProcessId, CommandLine",
    "  if ($__piora_kids) {",
    `    $__piora_kids | ConvertTo-Json -Compress | Set-Content -LiteralPath '${escapedMarker}' -Encoding UTF8 -ErrorAction SilentlyContinue`,
    "  }",
    "} catch {}",
    "$global:LASTEXITCODE = $__piora_bg_rc",
  ].join("\n");
  return `${command}\n${suffix}`;
}

export function parseBashExitProbeMarker(raw: string, platform: NodeJS.Platform = process.platform): DetectedProcessCandidate[] {
  const candidates: DetectedProcessCandidate[] = [];
  const seen = new Set<number>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [msysRaw, winRaw] = trimmed.split("\t");
    const msysPid = Number(msysRaw);
    const winPid = Number(winRaw);
    if (platform === "win32") {
      const effectivePid = Number.isSafeInteger(winPid) && winPid > 0 ? winPid : (Number.isSafeInteger(msysPid) && msysPid > 0 ? msysPid : 0);
      if (effectivePid <= 0 || seen.has(effectivePid)) continue;
      seen.add(effectivePid);
      candidates.push({
        pid: effectivePid,
        ...(Number.isSafeInteger(msysPid) && msysPid > 0 ? { msysPid } : {}),
      });
    } else if (Number.isSafeInteger(msysPid) && msysPid > 0 && !seen.has(msysPid)) {
      seen.add(msysPid);
      candidates.push({ pid: msysPid });
    }
  }
  return candidates;
}

export function parsePowerShellExitProbeMarker(raw: string): DetectedProcessCandidate[] {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const candidates: DetectedProcessCandidate[] = [];
    const seen = new Set<number>();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const pid = Number((item as { ProcessId?: unknown }).ProcessId);
      const commandLine = typeof (item as { CommandLine?: unknown }).CommandLine === "string"
        ? (item as { CommandLine: string }).CommandLine
        : undefined;
      if (!Number.isSafeInteger(pid) || pid <= 0 || seen.has(pid)) continue;
      seen.add(pid);
      candidates.push({ pid, ...(commandLine ? { commandLine } : {}) });
    }
    return candidates;
  } catch {
    return [];
  }
}
