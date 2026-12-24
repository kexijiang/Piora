import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { MAX_INLINE_BASH_OUTPUT_BYTES, openRegularFileNoFollow } from "../bash-output";
import { normalizeTaskRecord } from "./exit-state";
import { taskLogTargets } from "./redirects";
import {
  backgroundTasksRoot,
  isValidTaskSegment,
  listActiveSessionBackgroundSummaries,
  listAllTaskRecords,
  listSessionTaskRecords,
  managedTaskLogPath,
  readBackgroundTaskChanges,
  readTaskRecord,
  recordBackgroundTaskChange,
  sessionTasksDirectory,
  taskRecordPath,
} from "./status-store";
import type {
  BackgroundTaskOutputSlice,
  BackgroundTaskRecord,
} from "./types";

export {
  backgroundTasksRoot,
  isValidTaskSegment,
  listActiveSessionBackgroundSummaries,
  listAllTaskRecords,
  listSessionTaskRecords,
  managedTaskLogPath,
  readBackgroundTaskChanges,
  readTaskRecord,
  recordBackgroundTaskChange,
  sessionTasksDirectory,
  taskRecordPath,
};

const DEFAULT_TAIL_PREVIEW_BYTES = 4_096;
const DEFAULT_SLICE_BYTES = 65_536;

export function writeTaskRecord(record: BackgroundTaskRecord): void {
  const dir = sessionTasksDirectory(record.sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writePrivateFileAtomicSync(taskRecordPath(record.sessionId, record.id), JSON.stringify(normalizeTaskRecord(record)));
  recordBackgroundTaskChange(record.sessionId);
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

/** The session's private capture and an explicit workspace redirect are
 * different capabilities. Never upgrade a redirect to a system-temp read.
 * Check the lexical path before touching it, then the resolved parent chain.
 */
export function safeTaskLogPath(record: BackgroundTaskRecord): string | null {
  if (!record.logPath || record.logMode === "unavailable") return null;
  const path = resolve(record.logPath);
  const managed = record.logMode === "managed";
  const root = managed ? sessionTasksDirectory(record.sessionId) : record.cwd;
  if (!isWithinRoot(path, root)) return null;
  if (managed && path !== managedTaskLogPath(record.sessionId, record.id)) return null;
  try {
    const canonical = realpathSync(path);
    if (!isWithinRoot(canonical, realpathSync(root)) || !lstatSync(path).isFile()) return null;
    return canonical;
  } catch {
    return null;
  }
}

export async function resolveReadableTaskLogPath(record: BackgroundTaskRecord): Promise<string | null> {
  return safeTaskLogPath(record);
}

/** The client selects only a known stream. Re-derive the path from the
 * stored command for every open, including reads following a file rotation. */
export function selectRedirectedLog(record: BackgroundTaskRecord, stream: string): BackgroundTaskRecord | null {
  const target = taskLogTargets(record.command, record.cwd, record.shell).find(item => item.stream === stream);
  if (!target) return null;
  const redirected: BackgroundTaskRecord = { ...record, logPath: target.path, logMode: "redirected" };
  return safeTaskLogPath(redirected) ? redirected : null;
}

export function readTailPreviewSync(filePath: string | undefined, maxBytes = DEFAULT_TAIL_PREVIEW_BYTES): { preview: string; size: number } | null {
  if (!filePath) return null;
  let fd: number | undefined;
  try {
    fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const info = fstatSync(fd);
    if (!info.isFile()) return null;
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, info.size - length);
    return { preview: buffer.toString("utf8", 0, read), size: info.size };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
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
