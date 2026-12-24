import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stopWindowsTree, taskkill, windowsChildren, type StopResult } from "./windows-tree";
import type { BackgroundTaskRecord } from "./types";

export interface ProcessProbeResult {
  alive: boolean | "unknown";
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

function probeSignal(pid: number): ProcessProbeResult["alive"] {
  if (!Number.isSafeInteger(pid) || !pid) return "unknown";
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ESRCH" ? false : "unknown";
  }
}

export function isPidAliveBasic(pid: number): boolean {
  return pid > 0 && probeSignal(pid) === true;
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
          processStartTime: creation,
          check(): ProcessProbeResult {
            if (closed) return { alive: false, exitCode: null, exitCodeKnown: false };
            if (!api.getExitCodeProcess(handle, codeBuf)) {
              return { alive: "unknown", exitCode: null, exitCodeKnown: false, processStartTime: creation };
            }
            let rawCode = codeBuf.readUInt32LE(0);
            if (rawCode === STILL_ACTIVE) {
              // A process may actually return 259. If it became signalled
              // between the two calls, fetch the final DWORD again.
              const wait = api.waitForSingleObject(handle, 0);
              if (wait !== 0) return { alive: wait === 258 ? true : "unknown", processStartTime: creation };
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

  const startTime = readPosixProcessStartTime(pid);
  if (expectedStartTime && startTime && startTime !== expectedStartTime) {
    return null;
  }
  return {
    pid,
    processStartTime: startTime,
    check(): ProcessProbeResult {
      const alive = probeSignal(pid);
      if (alive !== true || !startTime) {
        return { alive: alive === false ? false : "unknown", exitCode: null, exitCodeKnown: false, processStartTime: startTime };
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
  if (!tracker) return { alive: "unknown", exitCode: null, exitCodeKnown: false };
  try {
    return tracker.check();
  } finally {
    tracker.close();
  }
}

export async function stopProcessTree(
  record: Pick<BackgroundTaskRecord, "pid" | "pgid" | "source" | "processStartTime" | "stopTargets">,
  options: { force?: boolean } = {},
): Promise<StopResult> {
  const { pid, pgid, source, processStartTime } = record;
  if (isHostProtectedPid(pid)) return { ok: false, error: "Refused to stop a Piora host process." };
  if (process.platform === "win32") {
    return stopWindowsTree(record.stopTargets?.length ? record.stopTargets : [record], options.force === true, {
      open: createProcessTracker, protectedPid: isHostProtectedPid, children: windowsChildren, stop: taskkill,
    });
  }

  const current = await probeProcessSnapshot(pid, processStartTime);
  const target = source === "managed" && pgid === pid ? -pid : pid;
  if (current.alive === false && probeSignal(target) === false) {
    return { ok: true, alreadyExited: true, observed: current };
  }
  if (current.alive !== true || !processStartTime || current.processStartTime !== processStartTime) {
    return { ok: false, error: "Could not verify the background process identity." };
  }
  const waitForExit = async () => {
    const deadline = Date.now() + 2000;
    while (probeSignal(target) !== false) {
      if (Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return true;
  };
  try {
    if (!options.force) {
      process.kill(target, "SIGTERM");
      if (await waitForExit()) return { ok: true };
      if (readPosixProcessStartTime(pid) !== processStartTime) {
        return { ok: false, error: "Could not verify the process group after termination." };
      }
    }
    process.kill(target, "SIGKILL");
    if (await waitForExit()) return { ok: true };
    return { ok: false, error: "Could not confirm process tree exit." };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH" && probeSignal(target) === false) {
      return { ok: true, alreadyExited: true };
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
