import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, type WriteStream } from "node:fs";
import { dirname } from "node:path";
import { createSecretStreamRedactor, resolveSessionRuntimeEnv } from "../identities/env-runtime";
import { notifyRunningChange } from "../rpc-running-status";
import { discoverWindowsBash } from "../windows-bash";
import type { DetectedProcessCandidate } from "./detector";
import { parseRedirectLogPaths } from "./detector";
import { probeExit, taskExit } from "./exit-state";
import { taskLogTargets } from "./redirects";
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
  safeTaskLogPath,
  writeTaskRecord,
} from "./store";
import {
  isBackgroundTaskTerminal,
  type BackgroundTaskRecord,
  type BackgroundTaskShell,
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
  stoppedExit?: { exitCode: number | null; signal?: string };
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

interface ForegroundShell {
  child: ChildProcess;
  startedAt: number;
  /** The foreground listener has already been redacting stdout/stderr from byte zero. */
  takeOutput(write: (chunk: Buffer) => void): () => void;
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

function emitSessionBackgroundEvent(record: BackgroundTaskRecord, redactedOutput?: string): void {
  try {
    const sessions = (globalThis as {
      __piSessions?: Map<string, { isAlive?: () => boolean; notifyBackgroundTaskChanged?: (taskId: string, status: string, result: BackgroundTaskRecord, output?: string) => void }>;
    }).__piSessions;
    const wrapper = sessions?.get(record.sessionId);
    if (wrapper?.isAlive?.() && typeof wrapper.notifyBackgroundTaskChanged === "function") {
      wrapper.notifyBackgroundTaskChanged(record.id, record.status, record, redactedOutput);
    }
  } catch {
    // Non-fatal; polling cursor still delivers updates.
  }
}

export class BackgroundTaskManager {
  private readonly managed = new Map<string, LiveManagedEntry>();
  private readonly foreground = new Map<string, Set<() => void>>();
  private readonly stops = new Set<string>();
  private readonly trackers = new Map<string, { sessionId: string; taskId: string; tracker: ProcessHandleTracker }>();
  private monitorTimer: ReturnType<typeof setInterval> | null = null;
  private rehydration?: Promise<void>;

  constructor(private readonly probeManaged = probeProcessSnapshot) {}

  trackForeground(sessionId: string, transfer: () => void): () => void {
    const entries = this.foreground.get(sessionId) ?? new Set();
    this.foreground.set(sessionId, entries);
    entries.add(transfer);
    return () => {
      entries.delete(transfer);
      if (!entries.size) this.foreground.delete(sessionId);
    };
  }

  preserveForeground(sessionId: string): void {
    for (const transfer of this.foreground.get(sessionId) ?? []) transfer();
  }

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

  ensureRehydrated(): Promise<void> {
    return this.rehydration ??= this.restoreTrackers().catch(error => {
      this.rehydration = undefined;
      throw error;
    });
  }

  private async restoreTrackers(): Promise<void> {
    const records = listAllTaskRecords();
    for (const record of records) {
      if (record.status !== "running") continue;
      const key = this.taskKey(record.sessionId, record.id);
      if (this.managed.has(key) || this.trackers.has(key)) continue;
      const tracker = await this.trackRecord(record);
      // A stop, dismissal or managed exit may have won during the probe.
      const current = readTaskRecord(record.sessionId, record.id);
      if (!current || current.status !== "running" || current.revision !== record.revision
        || this.managed.has(key) || this.trackers.has(key)) {
        tracker?.close();
        continue;
      }
      const fallback = current.source === "managed" ? "interrupted" : "exited";
      if (!tracker) continue; // Failed identity verification cannot prove exit.
      const exit = probeExit(tracker.check(), current.stopTargets?.length ? "stopped" : fallback);
      if (exit) {
        tracker.close();
        this.transitionRecord(current, exit);
        continue;
      }
      this.trackers.set(key, { sessionId: record.sessionId, taskId: record.id, tracker });
    }
    this.ensureMonitor();
  }

  private async trackRecord(record: BackgroundTaskRecord): Promise<ProcessHandleTracker | null> {
    if (!record.stopTargets?.length) return createProcessTracker(record.pid, record.processStartTime);
    const members = await Promise.all(record.stopTargets.map(item => createProcessTracker(item.pid, item.processStartTime)));
    return {
      pid: record.pid,
      check: () => ({ alive: members.some(member => member?.check().alive !== false) }),
      close: () => members.forEach(member => member?.close()),
    };
  }

  private transitionRecord(
    record: BackgroundTaskRecord,
    patch: Partial<BackgroundTaskRecord>,
    redactedOutput?: string,
  ): BackgroundTaskRecord {
    const next: BackgroundTaskRecord = {
      ...record,
      ...patch,
      revision: record.revision + 1,
    };
    writeTaskRecord(next);
    emitSessionBackgroundEvent(next, redactedOutput);
    notifyRunningChange();
    return next;
  }

  private async pollTrackedProcesses(): Promise<void> {
    for (const [key, entry] of [...this.trackers.entries()]) {
      if (this.stops.has(key)) continue;
      const record = readTaskRecord(entry.sessionId, entry.taskId);
      if (!record || record.status !== "running") {
        entry.tracker.close();
        this.trackers.delete(key);
        continue;
      }
      const exit = probeExit(entry.tracker.check(), record.stopTargets?.length ? "stopped" : "exited");
      if (!exit) continue;
      entry.tracker.close();
      this.trackers.delete(key);
      this.transitionRecord(record, exit);
    }
    this.stopMonitorIfIdle();
  }

  async startManagedBackgroundTask(
    options: StartManagedBackgroundTaskOptions,
    existing?: ForegroundShell,
  ): Promise<StartManagedBackgroundTaskResult> {
    const taskId = `bg_${randomUUID().slice(0, 12)}`;
    const startedAt = existing?.startedAt ?? Date.now();
    const logPath = managedTaskLogPath(options.sessionId, taskId);
    mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
    const logStream = createWriteStream(logPath, { flags: "a", mode: 0o600 });
    logStream.on("error", error => {
      console.warn("[pi-web] background task log unavailable", taskId, error.message);
    });
    let child: ChildProcess;
    let secrets: readonly string[] = [];
    if (existing) {
      // Keep the SDK's original process, shell configuration and running timeout.
      child = existing.child;
    } else {
      const effectiveCommand = options.commandPrefix
        ? `${options.commandPrefix}\n${options.command}`
        : options.command;
      const { executable, args } = resolveShellSpawn(options.shell, effectiveCommand, options.shellPath);
      const resolvedEnv = resolveSessionRuntimeEnv(options.sessionId, options.projectRoot);
      secrets = resolvedEnv.secrets;
      child = spawn(executable, args, {
        cwd: options.cwd,
        env: resolvedEnv.merged,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    }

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
    let flush: () => void;
    if (existing) {
      flush = existing.takeOutput(writeChunk);
    } else {
      const redactor = createSecretStreamRedactor(secrets, writeChunk);
      child.stdout?.on("data", (chunk: Buffer) => redactor.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => redactor.push(chunk));
      flush = redactor.flush;
    }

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
      flush();
      try { logStream.end(); } catch { /* ignore */ }
      this.managed.delete(key);
      exitState.result = { exitCode, ...(signal ? { signal } : {}) };
      resolveFastExit?.();
      // A shell can exit before its workers. The stop operation owns the
      // terminal transition until it has checked every captured process.
      if (entry.stopping) {
        entry.stoppedExit = exitState.result;
        return;
      }

      if (persistedRecord) {
        const current = readTaskRecord(options.sessionId, taskId) ?? persistedRecord;
        if (current.stopTargets?.length) return;
        if (current.status === "running" || (!current.exitCodeKnown && (current.status === "exited" || current.status === "stopped"))) {
          this.transitionRecord(current, taskExit(exitCode, signal ?? undefined, "exited", entry.stopping, current.endedAt), entry.ring);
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

    const probe = await this.probeManaged(pid);
    // Publish exactly one initial state. The child exit event can arrive
    // while loading the Windows bindings or after the snapshot sees exit.
    const lateExit = readExitResult();
    const exit = lateExit ? taskExit(lateExit.exitCode, lateExit.signal, "exited", entry.stopping) : probeExit(probe);
    if (existing && !exit && (!probe.processStartTime || probe.alive !== true)) {
      throw new Error("Cannot verify the foreground process for background monitoring.");
    }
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
      ...(exit ?? { status: "running" as const }),
      startedAt,
      logPath,
      logMode: "managed",
      revision: 1,
    };
    writeTaskRecord(persistedRecord);
    emitSessionBackgroundEvent(persistedRecord);
    notifyRunningChange();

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
    const redirects = parseRedirectLogPaths(options.command, options.cwd, options.shell);
    const created: BackgroundTaskSummary[] = [];

    for (const candidate of options.candidates) {
      if (isHostProtectedPid(candidate.pid) || activePids.has(candidate.pid)) continue;
      const tracker = await createProcessTracker(candidate.pid, candidate.processStartTime);
      if (!tracker) continue;
      const probe = tracker.check();
      if (probe.alive !== true || probeExit(probe)) {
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
    const safePath = safeTaskLogPath(record);
    const redirects = taskLogTargets(record.command, record.cwd, record.shell);
    let tailPreview: string | undefined;
    let logSize: number | undefined;
    if (live) {
      tailPreview = live.ring.slice(-4_096);
      logSize = Buffer.byteLength(live.ring, "utf8");
    } else if (safePath) {
      const tail = readTailPreviewSync(safePath);
      if (tail) {
        tailPreview = tail.preview;
        logSize = tail.size;
      }
    }
    return {
      ...record,
      ...(redirects.length ? { redirects } : {}),
      ...(tailPreview !== undefined ? { tailPreview } : {}),
      ...(logSize !== undefined ? { logSize } : {}),
      canStop: record.status === "running" && !isHostProtectedPid(record.pid),
      canViewFullLog: Boolean(safePath),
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
    if (this.stops.has(key)) return { error: "A stop is already in progress.", status: 409 };
    this.stops.add(key);
    try {
      return await this.stopVerified(record, key, options);
    } finally {
      this.stops.delete(key);
    }
  }

  private async stopVerified(record: BackgroundTaskRecord, key: string, options: { force?: boolean }) {
    const { sessionId, id: taskId } = record;
    const live = this.managed.get(key);
    if (live) live.stopping = true;

    const stopped = await stopProcessTree(record, options);
    if (!stopped.ok) {
      if (live) live.stopping = false;
      if (stopped.remaining?.length) {
        const next = this.transitionRecord(record, { stopTargets: stopped.remaining });
        const tracker = await this.trackRecord(next);
        this.trackers.get(key)?.tracker.close();
        if (tracker) {
          this.trackers.set(key, { sessionId, taskId, tracker });
          this.ensureMonitor();
        }
      } else if (live?.stoppedExit && !record.stopTargets?.length) {
        const { exitCode, signal } = live.stoppedExit;
        this.transitionRecord(record, taskExit(exitCode, signal), live.ring);
      }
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
      ? this.transitionRecord(latest, stopped.alreadyExited
        ? (stopped.observed && probeExit(stopped.observed)) ?? taskExit(null)
        : taskExit(live?.stoppedExit?.exitCode ?? null, live?.stoppedExit?.signal, "stopped", true), live?.ring)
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
