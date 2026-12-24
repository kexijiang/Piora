import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import type { BackgroundTaskRecord } from "./types";

const execFileAsync = promisify(execFile);

export interface ProcessProbeResult {
  alive: boolean;
  exitCode?: number | null;
  exitCodeKnown?: boolean;
  processStartTime?: string;
}

export interface ProcessHandleTracker {
  readonly pid: number;
  readonly processStartTime?: string;
  check(): ProcessProbeResult;
  close(): void;
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SYNCHRONIZE = 0x0010_0000;
const STILL_ACTIVE = 259;

interface Win32ProcessBindings {
  openProcess: (access: number, inherit: number, pid: number) => number | bigint;
  closeHandle: (handle: number | bigint) => number;
  waitForSingleObject: (handle: number | bigint, milliseconds: number) => number;
  getExitCodeProcess: (handle: number | bigint, codeBuf: Buffer) => number;
  getProcessTimes: (handle: number | bigint, creation: Buffer, exit: Buffer, kernel: Buffer, user: Buffer) => number;
}

let win32BindingsPromise: Promise<Win32ProcessBindings | null> | undefined;
let win32BindingsResolved: Win32ProcessBindings | null | undefined;

async function loadWin32Bindings(): Promise<Win32ProcessBindings | null> {
  if (process.platform !== "win32") return null;
  if (win32BindingsResolved !== undefined) return win32BindingsResolved;
  if (!win32BindingsPromise) {
    win32BindingsPromise = import("koffi")
      .then(({ load }) => {
        const kernel = load("kernel32.dll");
        const bindings: Win32ProcessBindings = {
          openProcess: kernel.func("intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)"),
          closeHandle: kernel.func("int __stdcall CloseHandle(intptr_t handle)"),
          waitForSingleObject: kernel.func("uint32_t __stdcall WaitForSingleObject(intptr_t handle, uint32_t milliseconds)"),
          getExitCodeProcess: kernel.func("int __stdcall GetExitCodeProcess(intptr_t handle, void *exitCode)"),
          getProcessTimes: kernel.func("int __stdcall GetProcessTimes(intptr_t handle, void *creation, void *exit, void *kernel, void *user)"),
        };
        win32BindingsResolved = bindings;
        return bindings;
      })
      .catch(() => {
        win32BindingsResolved = null;
        return null;
      });
  }
  return win32BindingsPromise;
}

function readWin32CreationTime(api: Win32ProcessBindings, handle: number | bigint): string | undefined {
  const creation = Buffer.alloc(8);
  const exit = Buffer.alloc(8);
  const kernel = Buffer.alloc(8);
  const user = Buffer.alloc(8);
  if (!api.getProcessTimes(handle, creation, exit, kernel, user)) return undefined;
  return creation.readBigUInt64LE(0).toString();
}

function isValidWinHandle(handle: number | bigint): boolean {
  return handle !== 0 && handle !== BigInt(0) && handle !== -1 && handle !== BigInt(-1);
}

export function isHostProtectedPid(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  const protectedPids = new Set<number>([process.pid]);
  if (Number.isSafeInteger(process.ppid) && process.ppid > 0) protectedPids.add(process.ppid);
  const desktopPid = Number(process.env.PIORA_DESKTOP_PID);
  if (Number.isSafeInteger(desktopPid) && desktopPid > 0) protectedPids.add(desktopPid);
  return protectedPids.has(pid);
}

export function isPidAliveBasic(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function readPosixProcessStartTime(pid: number): string | undefined {
  if (process.platform === "win32" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const closeParen = stat.lastIndexOf(")");
      if (closeParen < 0) return undefined;
      const fields = stat.slice(closeParen + 2).trim().split(/\s+/);
      // Field index 19 after comm is starttime (22nd field in /proc/pid/stat).
      return fields[19] ? `linux:${fields[19]}` : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const output = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      timeout: 1_500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return output ? `ps:${output}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Opens a durable kernel process handle on Windows (via koffi) so Piora can
 * observe exact exit codes and prevent PID reuse even for detached processes.
 * Falls back cleanly to basic signal-0 + start-time probing on POSIX or when
 * Win32 bindings are unavailable.
 */
export async function createProcessTracker(
  pid: number,
  expectedStartTime?: string,
): Promise<ProcessHandleTracker | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  if (process.platform === "win32") {
    const api = await loadWin32Bindings();
    if (api) {
      const handle = api.openProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, 0, pid);
      if (isValidWinHandle(handle)) {
        const creation = readWin32CreationTime(api, handle);
        if (expectedStartTime && creation && creation !== expectedStartTime) {
          api.closeHandle(handle);
          return null;
        }
        let closed = false;
        const codeBuf = Buffer.alloc(4);
        return {
          pid,
          processStartTime: creation ?? expectedStartTime,
          check(): ProcessProbeResult {
            if (closed) return { alive: false, exitCode: null, exitCodeKnown: false };
            if (!api.getExitCodeProcess(handle, codeBuf)) {
              return { alive: isPidAliveBasic(pid), exitCode: null, exitCodeKnown: false, processStartTime: creation };
            }
            let rawCode = codeBuf.readUInt32LE(0);
            if (rawCode === STILL_ACTIVE) {
              // A process may actually return 259. If it became signalled
              // between the two calls, fetch the final DWORD again.
              if (api.waitForSingleObject(handle, 0) !== 0) return { alive: true, processStartTime: creation };
              if (!api.getExitCodeProcess(handle, codeBuf)) return { alive: false, exitCodeKnown: false, processStartTime: creation };
              rawCode = codeBuf.readUInt32LE(0);
            }
            // Convert unsigned Win32 DWORD exit code back to signed int32 when appropriate (e.g. 0..255 or negative).
            const exitCode = rawCode > 0x7fff_ffff ? rawCode - 0x1_0000_0000 : rawCode;
            return { alive: false, exitCode, exitCodeKnown: true, processStartTime: creation };
          },
          close() {
            if (closed) return;
            closed = true;
            try { api.closeHandle(handle); } catch { /* ignore */ }
          },
        };
      }
    }
  }

  const startTime = process.platform === "win32" ? expectedStartTime : readPosixProcessStartTime(pid);
  if (expectedStartTime && startTime && startTime !== expectedStartTime) {
    return null;
  }
  return {
    pid,
    processStartTime: startTime ?? expectedStartTime,
    check(): ProcessProbeResult {
      if (!isPidAliveBasic(pid)) {
        return { alive: false, exitCode: null, exitCodeKnown: false, processStartTime: startTime };
      }
      if (process.platform !== "win32" && startTime) {
        const currentStart = readPosixProcessStartTime(pid);
        if (currentStart && currentStart !== startTime) {
          return { alive: false, exitCode: null, exitCodeKnown: false, processStartTime: startTime };
        }
      }
      return { alive: true, processStartTime: startTime };
    },
    close() {},
  };
}

export async function probeProcessSnapshot(
  pid: number,
  expectedStartTime?: string,
): Promise<ProcessProbeResult> {
  const tracker = await createProcessTracker(pid, expectedStartTime);
  if (!tracker) return { alive: false, exitCode: null, exitCodeKnown: false };
  try {
    return tracker.check();
  } finally {
    tracker.close();
  }
}

export async function stopProcessTree(
  record: Pick<BackgroundTaskRecord, "pid" | "pgid" | "source" | "processStartTime">,
  options: { force?: boolean } = {},
): Promise<{ ok: boolean; alreadyExited?: boolean; observed?: ProcessProbeResult; error?: string }> {
  const { pid, pgid, source, processStartTime } = record;
  if (isHostProtectedPid(pid)) {
    return { ok: false, error: "Refused to stop a Piora host process." };
  }

  // Re-verify liveness and creation identity before sending any kill signal
  // so a reused PID can never be killed accidentally.
  const current = await probeProcessSnapshot(pid, processStartTime);
  if (!current.alive) {
    return { ok: true, alreadyExited: true, observed: current };
  }

  if (process.platform === "win32") {
    const args = options.force
      ? ["/F", "/T", "/PID", String(pid)]
      : ["/T", "/PID", String(pid)];
    try {
      await execFileAsync("taskkill", args, { windowsHide: true, timeout: 8_000 });
    } catch {
      if (!options.force) {
        try {
          await execFileAsync("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, timeout: 8_000 });
        } catch {
          // Verify whether process already exited.
        }
      }
    }
    const after = await probeProcessSnapshot(pid, processStartTime);
    if (!after.alive) return { ok: true };
    if (!options.force) {
      try {
        await execFileAsync("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, timeout: 8_000 });
      } catch {
        // Check again below.
      }
      const afterForce = await probeProcessSnapshot(pid, processStartTime);
      if (!afterForce.alive) return { ok: true };
    }
    return { ok: false, error: "Unable to stop process; it may require elevated permissions." };
  }

  // POSIX termination: signal process group only for managed processes with dedicated pgid.
  const target = source === "managed" && pgid && pgid === pid && pgid !== process.pid ? -pgid : pid;
  try {
    process.kill(target, options.force ? "SIGKILL" : "SIGTERM");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return { ok: true, alreadyExited: true };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  if (!options.force) {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      if (!isPidAliveBasic(pid)) return { ok: true };
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 120));
    }
    try {
      process.kill(target, "SIGKILL");
    } catch {
      // Ignore ESRCH race.
    }
  }
  return { ok: true };
}
