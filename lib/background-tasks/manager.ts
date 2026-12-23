import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";
import { createSecretStreamRedactor, resolveSessionRuntimeEnv } from "../identities/env-runtime";
import { notifyRunningChange } from "../rpc-running-status";
import { discoverWindowsBash } from "../windows-bash";
import type { DetectedProcessCandidate } from "./detector";
import { parseRedirectLogPaths } from "./detector";
import {
  createProcessTracker,
  isHostProtectedPid,
  probeProcessSnapshot,
  stopProcessTree,
  type ProcessHandleTracker,
} from "./process-probe";
import {
  listActiveSessionBackgroundSummaries,
  listAllTaskRecords,
  listSessionTaskRecords,
  managedTaskLogPath,
  readTailPreviewSync,
  readTaskRecord,
  recordBackgroundTaskChange,
  resolveReadableTaskLogPath,
  writeTaskRecord,
} from "./store";
import {
  isBackgroundTaskTerminal,
  type BackgroundTaskRecord,
  type BackgroundTaskShell,
  type BackgroundTaskStatus,
  type BackgroundTaskSummary,
  type SessionBackgroundTasksSummary,
} from "./types";

const MAX_RING_BYTES = 64 * 1024;
const DEFAULT_FAST_EXIT_MS = 1_000;
const MONITOR_INTERVAL_MS = 2_000;
const MAX_VISIBLE_FINISHED_PER_SESSION = 20;

interface LiveManagedEntry {
  child: ChildProcess;
  logStream: WriteStream;
  ring: string;
  stopping: boolean;
}

export interface StartManagedBackgroundTaskOptions {
  sessionId: string;
  toolCallId?: string;
  shell: BackgroundTaskShell;
  command: string;
  description?: string;
  cwd: string;
  projectRoot?: string;
  shellPath?: string;
  commandPrefix?: string;
  fastExitMs?: number;
}

export type StartManagedBackgroundTaskResult =
  | { completedFast: true; exitCode: number | null; signal?: string; output: string }
  | { completedFast: false; task: BackgroundTaskSummary; initialOutput: string };

function resolveShellSpawn(
  shell: BackgroundTaskShell,
  command: string,
  shellPath?: string,
): { executable: string; args: string[] } {
  if (shell === "powershell") {
    const executable = process.platform === "win32" ? "powershell.exe" : "pwsh";
    const utf8Wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`;
    return {
      executable: shellPath && existsSync(shellPath) ? shellPath : executable,
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", utf8Wrapped],
    };
  }
  if (process.platform === "win32") {
    const bash = (shellPath && existsSync(shellPath) ? shellPath : undefined)
      ?? discoverWindowsBash()
      ?? "bash.exe";
    return { executable: bash, args: ["-c", command] };
  }
  const bash = (shellPath && existsSync(shellPath) ? shellPath : undefined)
    ?? (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");
  return { executable: bash, args: ["-c", command] };
}

function appendRing(current: string, chunk: string): string {
  const combined = current + chunk;
  if (Buffer.byteLength(combined, "utf8") <= MAX_RING_BYTES) return combined;
  return combined.slice(-Math.floor(MAX_RING_BYTES / 2));
}

function emitSessionBackgroundEvent(record: BackgroundTaskRecord): void {
  try {
    const sessions = (globalThis as {
      __piSessions?: Map<string, { isAlive?: () => boolean; notifyBackgroundTaskChanged?: (taskId: string, status: string) => void }>;
    }).__piSessions;
    const wrapper = sessions?.get(record.sessionId);
    if (wrapper?.isAlive?.() && typeof wrapper.notifyBackgroundTaskChanged === "function") {
      wrapper.notifyBackgroundTaskChanged(record.id, record.status);
    }
  } catch {
    // Non-fatal; polling cursor still delivers updates.
  }
}

export class BackgroundTaskManager {
  private readonly managed = new Map<string, LiveManagedEntry>();
  private readonly trackers = new Map<string, { sessionId: string; taskId: string; tracker: ProcessHandleTracker }>();
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private rehydrated = false;

  private taskKey(sessionId: string, taskId: string): string {
    return `${sessionId}\0${taskId}`;
  }

  private ensureMonitor(): void {
    if (this.monitorTimer || this.trackers.size === 0) return;
    this.monitorTimer = setInterval(() => {
      void this.pollTrackedProcesses();
    }, MONITOR_INTERVAL_MS);
    this.monitorTimer.unref?.();
  }

  private stopMonitorIfIdle(): void {
    if (this.trackers.size === 0 && this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
  }

  async ensureRehydrated(): Promise<void> {
    if (this.rehydrated) return;
    this.rehydrated = true;
    const records = listAllTaskRecords();
    for (const record of records) {
      if (record.status !== "running") continue;
      const key = this.taskKey(record.sessionId, record.id);
      if (this.managed.has(key) || this.trackers.has(key)) continue;
      const tracker = await createProcessTracker(record.pid, record.processStartTime);
      if (!tracker) {
        this.transitionRecord(record, {
          status: record.source === "managed" ? "interrupted" : "exited",
          endedAt: Date.now(),
          exitCode: null,
          exitCodeKnown: false,
        });
        continue;
      }
      const probe = tracker.check();
      if (!probe.alive) {
        tracker.close();
        const status: BackgroundTaskStatus = probe.exitCodeKnown
          ? (probe.exitCode === 0 ? "completed" : "failed")
          : (record.source === "managed" ? "interrupted" : "exited");
        this.transitionRecord(record, {
          status,
          endedAt: Date.now(),
          exitCode: probe.exitCode ?? null,
          exitCodeKnown: Boolean(probe.exitCodeKnown),
        });
        continue;
      }
      this.trackers.set(key, { sessionId: record.sessionId, taskId: record.id, tracker });
    }
    this.ensureMonitor();
  }

  private transitionRecord(
    record: BackgroundTaskRecord,
    patch: Partial<BackgroundTaskRecord>,
  ): BackgroundTaskRecord {
    const next: BackgroundTaskRecord = {
      ...record,
      ...patch,
      revision: record.revision + 1,
    };
    writeTaskRecord(next);
    emitSessionBackgroundEvent(next);
    notifyRunningChange();
    return next;
  }

  private async pollTrackedProcesses(): Promise<void> {
    for (const [key, entry] of [...this.trackers.entries()]) {
      const record = readTaskRecord(entry.sessionId, entry.taskId);
      if (!record || record.status !== "running") {
        entry.tracker.close();
        this.trackers.delete(key);
        continue;
      }
      const probe = entry.tracker.check();
      if (probe.alive) continue;
      entry.tracker.close();
      this.trackers.delete(key);
      const status: BackgroundTaskStatus = probe.exitCodeKnown
        ? (probe.exitCode === 0 ? "completed" : "failed")
        : "exited";
      this.transitionRecord(record, {
        status,
        endedAt: Date.now(),
        exitCode: probe.exitCode ?? null,
        exitCodeKnown: Boolean(probe.exitCodeKnown),
      });
    }
    this.stopMonitorIfIdle();
  }

  async startManagedBackgroundTask(
    options: StartManagedBackgroundTaskOptions,
  ): Promise<StartManagedBackgroundTaskResult> {
    const taskId = `bg_${randomUUID().slice(0, 12)}`;
    const startedAt = Date.now();
    const effectiveCommand = options.commandPrefix
      ? `${options.commandPrefix}\n${options.command}`
      : options.command;
    const { executable, args } = resolveShellSpawn(options.shell, effectiveCommand, options.shellPath);
    const resolvedEnv = resolveSessionRuntimeEnv(options.sessionId, options.projectRoot);
    const logPath = managedTaskLogPath(options.sessionId, taskId);
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    const logStream = createWriteStream(logPath, { flags: "a", mode: 0o600 });

    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: resolvedEnv.merged,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const pid = child.pid;
    if (!pid) {
      logStream.end();
      throw new Error(`Failed to spawn background ${options.shell} command`);
    }

    const entry: LiveManagedEntry = {
      child,
      logStream,
      ring: "",
      stopping: false,
    };
    const key = this.taskKey(options.sessionId, taskId);
    this.managed.set(key, entry);

    const writeChunk = (buf: Buffer) => {
      const text = buf.toString("utf8");
      entry.ring = appendRing(entry.ring, text);
      try {
        if (!logStream.writableEnded) logStream.write(buf);
      } catch {
        // Ignore stream write race during shutdown.
      }
    };
    const redactor = createSecretStreamRedactor(resolvedEnv.secrets, writeChunk);
    child.stdout?.on("data", (chunk: Buffer) => redactor.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => redactor.push(chunk));

    let settled = false;
    type FastExitResult = { exitCode: number | null; signal?: string };
    const exitState: { result: FastExitResult | null } = { result: null };
    const readExitResult = (): FastExitResult | null => exitState.result;
    let resolveFastExit: (() => void) | undefined;
    const fastExitPromise = new Promise<void>((resolveWait) => {
      resolveFastExit = resolveWait;
    });

    let persistedRecord: BackgroundTaskRecord | null = null;

    const finalize = (exitCode: number | null, signal?: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      redactor.flush();
      try { logStream.end(); } catch { /* ignore */ }
      this.managed.delete(key);
      exitState.result = { exitCode, ...(signal ? { signal } : {}) };
      resolveFastExit?.();

      if (persistedRecord) {
        const current = readTaskRecord(options.sessionId, taskId) ?? persistedRecord;
        if (current.status === "running") {
          const status: BackgroundTaskStatus = entry.stopping
            ? "stopped"
            : exitCode === 0
              ? "completed"
              : "failed";
          this.transitionRecord(current, {
            status,
            endedAt: Date.now(),
            exitCode,
            exitCodeKnown: exitCode !== null,
            ...(signal ? { exitSignal: signal } : {}),
          });
        }
      }
    };

    child.once("error", (err) => {
      writeChunk(Buffer.from(`\n[spawn error] ${err.message}\n`, "utf8"));
      finalize(1, null);
    });
    child.once("exit", (code, signal) => {
      finalize(code, signal);
    });

    const fastExitMs = Math.max(0, options.fastExitMs ?? DEFAULT_FAST_EXIT_MS);
    if (fastExitMs > 0) {
      await Promise.race([
        fastExitPromise,
        new Promise<void>((resolveDelay) => {
          const timer = setTimeout(resolveDelay, fastExitMs);
          timer.unref?.();
        }),
      ]);
    }

    if (exitState.result) {
      return {
        completedFast: true,
        exitCode: exitState.result.exitCode,
        ...(exitState.result.signal ? { signal: exitState.result.signal } : {}),
        output: entry.ring,
      };
    }

    const probe = await probeProcessSnapshot(pid);
    persistedRecord = {
      id: taskId,
      sessionId: options.sessionId,
      ...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
      source: "managed",
      shell: options.shell,
      command: options.command,
      ...(options.description ? { description: options.description } : {}),
      cwd: options.cwd,
      pid,
      ...(process.platform !== "win32" ? { pgid: pid } : {}),
      ...(probe.processStartTime ? { processStartTime: probe.processStartTime } : {}),
      status: "running",
      startedAt,
      logPath,
      logMode: "managed",
      revision: 1,
    };
    writeTaskRecord(persistedRecord);
    emitSessionBackgroundEvent(persistedRecord);
    notifyRunningChange();

    // Handle exit that occurred while awaiting probeProcessSnapshot.
    const lateExit = readExitResult();
    if (settled && lateExit) {
      const status: BackgroundTaskStatus = entry.stopping
        ? "stopped"
        : lateExit.exitCode === 0
          ? "completed"
          : "failed";
      persistedRecord = this.transitionRecord(persistedRecord, {
        status,
        endedAt: Date.now(),
        exitCode: lateExit.exitCode,
        exitCodeKnown: lateExit.exitCode !== null,
        ...(lateExit.signal ? { exitSignal: lateExit.signal } : {}),
      });
    }

    return {
      completedFast: false,
      task: this.summarize(persistedRecord),
      initialOutput: entry.ring,
    };
  }

  async registerDetectedProcesses(options: {
    sessionId: string;
    toolCallId?: string;
    shell: BackgroundTaskShell;
    command: string;
    description?: string;
    cwd: string;
    candidates: readonly DetectedProcessCandidate[];
  }): Promise<BackgroundTaskSummary[]> {
    const existing = listSessionTaskRecords(options.sessionId);
    const activePids = new Set(existing.filter((item) => item.status === "running").map((item) => item.pid));
    const redirects = parseRedirectLogPaths(options.command, options.cwd);
    const created: BackgroundTaskSummary[] = [];

    for (const candidate of options.candidates) {
      if (isHostProtectedPid(candidate.pid) || activePids.has(candidate.pid)) continue;
      const tracker = await createProcessTracker(candidate.pid, candidate.processStartTime);
      if (!tracker) continue;
      const probe = tracker.check();
      if (!probe.alive) {
        tracker.close();
        continue;
      }

      const taskId = `bg_${randomUUID().slice(0, 12)}`;
      const logPath = redirects.stdoutPath ?? redirects.stderrPath;
      const record: BackgroundTaskRecord = {
        id: taskId,
        sessionId: options.sessionId,
        ...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
        source: "detected",
        shell: options.shell,
        command: options.command,
        ...(options.description ? { description: options.description } : {}),
        cwd: options.cwd,
        pid: candidate.pid,
        ...(candidate.msysPid ? { msysPid: candidate.msysPid } : {}),
        ...(tracker.processStartTime ? { processStartTime: tracker.processStartTime } : {}),
        status: "running",
        startedAt: Date.now(),
        ...(logPath ? { logPath } : {}),
        ...(redirects.stderrPath && redirects.stderrPath !== logPath ? { stderrLogPath: redirects.stderrPath } : {}),
        logMode: logPath ? "redirected" : "unavailable",
        revision: 1,
      };
      writeTaskRecord(record);
      this.trackers.set(this.taskKey(options.sessionId, taskId), {
        sessionId: options.sessionId,
        taskId,
        tracker,
      });
      activePids.add(candidate.pid);
      emitSessionBackgroundEvent(record);
      created.push(this.summarize(record));
    }

    if (created.length > 0) {
      this.ensureMonitor();
      notifyRunningChange();
    }
    return created;
  }

  private summarize(record: BackgroundTaskRecord): BackgroundTaskSummary {
    const key = this.taskKey(record.sessionId, record.id);
    const live = this.managed.get(key);
    let tailPreview: string | undefined;
    let logSize: number | undefined;
    if (live) {
      tailPreview = live.ring.slice(-4_096);
      logSize = Buffer.byteLength(live.ring, "utf8");
    } else if (record.logPath && record.logMode !== "unavailable") {
      const tail = readTailPreviewSync(record.logPath);
      if (tail) {
        tailPreview = tail.preview;
        logSize = tail.size;
      }
    }
    return {
      ...record,
      ...(tailPreview !== undefined ? { tailPreview } : {}),
      ...(logSize !== undefined ? { logSize } : {}),
      canStop: record.status === "running" && !isHostProtectedPid(record.pid),
      canViewFullLog: record.logMode !== "unavailable" && Boolean(record.logPath && existsSync(record.logPath)),
    };
  }

  async listSessionTasks(
    sessionId: string,
    options: { includeDismissed?: boolean } = {},
  ): Promise<BackgroundTaskSummary[]> {
    await this.ensureRehydrated();
    const records = listSessionTaskRecords(sessionId);
    const visible = options.includeDismissed
      ? records
      : records.filter((item) => !item.dismissed);

    // Keep all running tasks + latest N finished tasks visible.
    const running = visible.filter((item) => item.status === "running");
    const finished = visible
      .filter((item) => item.status !== "running")
      .slice(0, MAX_VISIBLE_FINISHED_PER_SESSION);
    return [...running, ...finished].map((record) => this.summarize(record));
  }

  async listAllVisibleTasks(): Promise<BackgroundTaskSummary[]> {
    await this.ensureRehydrated();
    const records = listAllTaskRecords().filter((item) => !item.dismissed);
    const running = records.filter((item) => item.status === "running");
    const finished = records.filter((item) => item.status !== "running").slice(0, MAX_VISIBLE_FINISHED_PER_SESSION);
    return [...running, ...finished].map((record) => this.summarize(record));
  }

  async getTask(sessionId: string, taskId: string): Promise<BackgroundTaskSummary | null> {
    await this.ensureRehydrated();
    const record = readTaskRecord(sessionId, taskId);
    return record ? this.summarize(record) : null;
  }

  async getTaskReadableLogPath(sessionId: string, taskId: string): Promise<string | null> {
    const record = readTaskRecord(sessionId, taskId);
    if (!record) return null;
    return resolveReadableTaskLogPath(record);
  }

  async stopTask(
    sessionId: string,
    taskId: string,
    options: { force?: boolean } = {},
  ): Promise<{ task: BackgroundTaskSummary; alreadyExited?: boolean } | { error: string; status: number }> {
    await this.ensureRehydrated();
    const record = readTaskRecord(sessionId, taskId);
    if (!record) return { error: "Background task not found", status: 404 };
    if (isBackgroundTaskTerminal(record.status)) {
      return { task: this.summarize(record), alreadyExited: true };
    }

    const key = this.taskKey(sessionId, taskId);
    const live = this.managed.get(key);
    if (live) live.stopping = true;

    const stopped = await stopProcessTree(record, options);
    if (!stopped.ok) {
      if (live) live.stopping = false;
      return { error: stopped.error ?? "Failed to stop background task", status: 500 };
    }

    const tracked = this.trackers.get(key);
    if (tracked) {
      tracked.tracker.close();
      this.trackers.delete(key);
      this.stopMonitorIfIdle();
    }

    const latest = readTaskRecord(sessionId, taskId) ?? record;
    const next = latest.status === "running"
      ? this.transitionRecord(latest, {
        status: stopped.alreadyExited ? (latest.source === "managed" ? "completed" : "exited") : "stopped",
        endedAt: Date.now(),
        ...(latest.exitCode === undefined ? { exitCode: null, exitCodeKnown: false } : {}),
      })
      : latest;
    return { task: this.summarize(next), alreadyExited: stopped.alreadyExited };
  }

  async dismissTask(
    sessionId: string,
    taskId: string,
  ): Promise<{ task: BackgroundTaskSummary } | { error: string; status: number }> {
    await this.ensureRehydrated();
    const record = readTaskRecord(sessionId, taskId);
    if (!record) return { error: "Background task not found", status: 404 };
    if (record.status === "running") {
      return { error: "Stop the running task before dismissing it", status: 409 };
    }
    const next = this.transitionRecord(record, { dismissed: true });
    return { task: this.summarize(next) };
  }

  getActiveSessionSummaries(): SessionBackgroundTasksSummary[] {
    return listActiveSessionBackgroundSummaries();
  }

  async shutdownManagedTasks(): Promise<void> {
    if (this.monitorTimer) {
      clearInterval(this.monitorTimer);
      this.monitorTimer = null;
    }
    // Release Win32 handles for detached tasks without killing user-owned detached jobs.
    for (const entry of this.trackers.values()) {
      entry.tracker.close();
    }
    this.trackers.clear();

    // Cleanly stop Piora-managed background children on app shutdown.
    const stops: Promise<unknown>[] = [];
    for (const [key, live] of [...this.managed.entries()]) {
      const [sessionId, taskId] = key.split("\0");
      live.stopping = true;
      const record = sessionId && taskId ? readTaskRecord(sessionId, taskId) : null;
      if (record && record.status === "running") {
        stops.push(
          stopProcessTree(record, { force: true }).finally(() => {
            const latest = readTaskRecord(sessionId, taskId);
            if (latest && latest.status === "running") {
              this.transitionRecord(latest, { status: "interrupted", endedAt: Date.now() });
            }
          }),
        );
      }
    }
    await Promise.allSettled(stops);
    recordBackgroundTaskChange("*");
  }
}

declare global {
  var __pioraBackgroundTasks: BackgroundTaskManager | undefined;
}

export function getBackgroundTaskManager(): BackgroundTaskManager {
  return globalThis.__pioraBackgroundTasks ??= new BackgroundTaskManager();
}

export function shutdownManagedBackgroundTasks(): Promise<void> {
  return globalThis.__pioraBackgroundTasks?.shutdownManagedTasks() ?? Promise.resolve();
}
