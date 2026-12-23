import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { MAX_INLINE_BASH_OUTPUT_BYTES, openRegularFileNoFollow } from "../bash-output";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "../file-access";
import { getRuntimeAgentDataDirectory } from "../runtime-home";
import type {
  BackgroundTaskChangesPayload,
  BackgroundTaskOutputSlice,
  BackgroundTaskRecord,
  SessionBackgroundTasksSummary,
} from "./types";

const SAFE_SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_CHANGE_LOG = 500;
const DEFAULT_TAIL_PREVIEW_BYTES = 4_096;
const DEFAULT_SLICE_BYTES = 65_536;

interface BackgroundTaskChangeState {
  epoch: string;
  cursor: number;
  changes: Array<{ cursor: number; sessionId: string }>;
  activeSummariesCache?: {
    root: string;
    cursor: number;
    summaries: SessionBackgroundTasksSummary[];
  };
}

const CHANGE_STATE_KEY = Symbol.for("piora.background-tasks.changes");
const globalStore = globalThis as typeof globalThis & {
  [CHANGE_STATE_KEY]?: BackgroundTaskChangeState;
};

function getChangeState(): BackgroundTaskChangeState {
  return globalStore[CHANGE_STATE_KEY] ??= {
    epoch: randomUUID(),
    cursor: 0,
    changes: [],
  };
}

export function isValidTaskSegment(value: string): boolean {
  return SAFE_SEGMENT.test(value) && value !== "." && value !== "..";
}

export function backgroundTasksRoot(): string {
  return join(getRuntimeAgentDataDirectory(), "piora", "background-tasks");
}

export function sessionTasksDirectory(sessionId: string): string {
  if (!isValidTaskSegment(sessionId)) throw new Error("Invalid sessionId");
  return join(backgroundTasksRoot(), sessionId);
}

export function taskRecordPath(sessionId: string, taskId: string): string {
  if (!isValidTaskSegment(taskId)) throw new Error("Invalid taskId");
  return join(sessionTasksDirectory(sessionId), `${taskId}.json`);
}

export function managedTaskLogPath(sessionId: string, taskId: string): string {
  if (!isValidTaskSegment(taskId)) throw new Error("Invalid taskId");
  return join(sessionTasksDirectory(sessionId), `${taskId}.log`);
}

export function recordBackgroundTaskChange(sessionId: string): void {
  const state = getChangeState();
  state.cursor += 1;
  state.changes.push({ cursor: state.cursor, sessionId });
  if (state.changes.length > MAX_CHANGE_LOG) {
    state.changes.splice(0, state.changes.length - MAX_CHANGE_LOG);
  }
}

export function readBackgroundTaskChanges(
  epoch: string | null | undefined,
  afterCursor: number,
): BackgroundTaskChangesPayload {
  const state = getChangeState();
  const validCursor = Number.isSafeInteger(afterCursor) && afterCursor >= 0;
  if (!epoch || !validCursor || epoch !== state.epoch) {
    return {
      bgTasksRefreshEpoch: state.epoch,
      bgTasksRefreshCursor: state.cursor,
      bgTaskChanges: [],
      bgTasksRefreshReset: Boolean(epoch && epoch !== state.epoch),
    };
  }
  const oldest = state.changes[0]?.cursor;
  if (afterCursor < state.cursor && oldest !== undefined && afterCursor < oldest - 1) {
    return {
      bgTasksRefreshEpoch: state.epoch,
      bgTasksRefreshCursor: state.cursor,
      bgTaskChanges: [],
      bgTasksRefreshReset: true,
    };
  }
  const changed = new Set<string>();
  for (const item of state.changes) {
    if (item.cursor > afterCursor) changed.add(item.sessionId);
  }
  return {
    bgTasksRefreshEpoch: state.epoch,
    bgTasksRefreshCursor: state.cursor,
    bgTaskChanges: [...changed],
  };
}

export function writeTaskRecord(record: BackgroundTaskRecord): void {
  const dir = sessionTasksDirectory(record.sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(taskRecordPath(record.sessionId, record.id), JSON.stringify(record));
  recordBackgroundTaskChange(record.sessionId);
}

export function readTaskRecord(sessionId: string, taskId: string): BackgroundTaskRecord | null {
  if (!isValidTaskSegment(sessionId) || !isValidTaskSegment(taskId)) return null;
  const file = taskRecordPath(sessionId, taskId);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<BackgroundTaskRecord>;
    if (!parsed || typeof parsed.id !== "string" || typeof parsed.sessionId !== "string" || typeof parsed.pid !== "number") {
      return null;
    }
    return parsed as BackgroundTaskRecord;
  } catch {
    return null;
  }
}

export function listSessionTaskRecords(sessionId: string): BackgroundTaskRecord[] {
  if (!isValidTaskSegment(sessionId)) return [];
  const dir = sessionTasksDirectory(sessionId);
  if (!existsSync(dir)) return [];
  const records: BackgroundTaskRecord[] = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    const taskId = entry.slice(0, -5);
    const record = readTaskRecord(sessionId, taskId);
    if (record) records.push(record);
  }
  return records.sort((a, b) => b.startedAt - a.startedAt);
}

export function listAllTaskRecords(): BackgroundTaskRecord[] {
  const root = backgroundTasksRoot();
  if (!existsSync(root)) return [];
  const all: BackgroundTaskRecord[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isValidTaskSegment(entry.name)) continue;
    all.push(...listSessionTaskRecords(entry.name));
  }
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export function listActiveSessionBackgroundSummaries(): SessionBackgroundTasksSummary[] {
  const state = getChangeState();
  const root = backgroundTasksRoot();
  if (
    state.activeSummariesCache
    && state.activeSummariesCache.root === root
    && state.activeSummariesCache.cursor === state.cursor
  ) {
    return state.activeSummariesCache.summaries;
  }
  const bySession = new Map<string, SessionBackgroundTasksSummary>();
  for (const record of listAllTaskRecords()) {
    if (record.dismissed) continue;
    let summary = bySession.get(record.sessionId);
    if (!summary) {
      summary = {
        sessionId: record.sessionId,
        runningCount: 0,
        totalVisibleCount: 0,
      };
      bySession.set(record.sessionId, summary);
    }
    summary.totalVisibleCount += 1;
    if (record.status === "running") {
      summary.runningCount += 1;
      summary.earliestStartedAt = summary.earliestStartedAt === undefined
        ? record.startedAt
        : Math.min(summary.earliestStartedAt, record.startedAt);
    }
  }
  const summaries = [...bySession.values()].filter((item) => item.runningCount > 0);
  state.activeSummariesCache = { root, cursor: state.cursor, summaries };
  return summaries;
}

export function deleteSessionTaskArtifacts(sessionId: string): void {
  if (!isValidTaskSegment(sessionId)) return;
  const dir = sessionTasksDirectory(sessionId);
  if (!existsSync(dir)) return;
  try {
    rmSync(dir, { recursive: true, force: true });
    recordBackgroundTaskChange(sessionId);
  } catch {
    // Ignore cleanup errors during session removal.
  }
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  const normTarget = process.platform === "win32" ? resolve(targetPath).toLowerCase() : resolve(targetPath);
  const normRoot = process.platform === "win32" ? resolve(rootPath).toLowerCase() : resolve(rootPath);
  return normTarget === normRoot || normTarget.startsWith(normRoot.endsWith(sep) ? normRoot : normRoot + sep);
}

export async function resolveReadableTaskLogPath(record: BackgroundTaskRecord): Promise<string | null> {
  if (!record.logPath || record.logMode === "unavailable") return null;
  const resolved = resolve(record.logPath);
  if (!existsSync(resolved)) return null;
  if (record.logMode === "managed") {
    return isWithinRoot(resolved, sessionTasksDirectory(record.sessionId)) ? resolved : null;
  }
  // Redirected ad-hoc logs must stay inside the task cwd, system temp dir, or allowed roots.
  const allowedRoots = new Set(await getAllowedFileRoots());
  allowedRoots.add(resolve(record.cwd));
  allowedRoots.add(resolve(tmpdir()));
  return isExistingFilePathAllowed(resolved, allowedRoots) ? resolved : null;
}

export function readTailPreviewSync(filePath: string | undefined, maxBytes = DEFAULT_TAIL_PREVIEW_BYTES): { preview: string; size: number } | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const info = statSync(filePath);
    if (!info.isFile()) return null;
    if (info.size === 0) return { preview: "", size: 0 };
    const full = readFileSync(filePath);
    const slice = full.length > maxBytes ? full.subarray(full.length - maxBytes) : full;
    return { preview: slice.toString("utf8"), size: info.size };
  } catch {
    return null;
  }
}

export async function readTaskLogSlice(
  record: BackgroundTaskRecord,
  options: { offset?: number; maxBytes?: number; full?: boolean } = {},
): Promise<BackgroundTaskOutputSlice> {
  const base = {
    taskId: record.id,
    status: record.status,
    exitCode: record.exitCode,
    exitCodeKnown: record.exitCodeKnown,
    logMode: record.logMode,
  };
  const logPath = await resolveReadableTaskLogPath(record);
  if (!logPath) {
    return {
      ...base,
      content: "",
      offset: 0,
      nextOffset: 0,
      size: 0,
      truncated: false,
    };
  }

  const { handle, fileInfo } = await openRegularFileNoFollow(logPath);
  try {
    const size = fileInfo.size;
    if (options.full) {
      if (size > MAX_INLINE_BASH_OUTPUT_BYTES) {
        const tailSize = Math.min(size, DEFAULT_SLICE_BYTES);
        const start = size - tailSize;
        const buf = Buffer.alloc(tailSize);
        const res = await handle.read(buf, 0, tailSize, start);
        return {
          ...base,
          content: buf.subarray(0, res.bytesRead).toString("utf8"),
          offset: start,
          nextOffset: start + res.bytesRead,
          size,
          truncated: true,
          tooLarge: true,
        };
      }
      const buf = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const res = await handle.read(buf, read, size - read, read);
        if (res.bytesRead === 0) break;
        read += res.bytesRead;
      }
      return {
        ...base,
        content: buf.subarray(0, read).toString("utf8"),
        offset: 0,
        nextOffset: read,
        size,
        truncated: false,
      };
    }

    const maxBytes = Math.max(1_024, Math.min(options.maxBytes ?? DEFAULT_SLICE_BYTES, MAX_INLINE_BASH_OUTPUT_BYTES));
    let start: number;
    let truncated = false;
    if (typeof options.offset === "number" && Number.isSafeInteger(options.offset) && options.offset >= 0) {
      start = Math.min(options.offset, size);
      if (size - start > maxBytes) {
        start = size - maxBytes;
        truncated = true;
      }
    } else {
      start = Math.max(0, size - maxBytes);
      truncated = start > 0;
    }

    const length = Math.min(maxBytes, Math.max(0, size - start));
    if (length === 0) {
      return { ...base, content: "", offset: start, nextOffset: start, size, truncated };
    }
    const buf = Buffer.alloc(length);
    const res = await handle.read(buf, 0, length, start);
    return {
      ...base,
      content: buf.subarray(0, res.bytesRead).toString("utf8"),
      offset: start,
      nextOffset: start + res.bytesRead,
      size,
      truncated,
    };
  } finally {
    await handle.close();
  }
}
