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

function completeUtf8End(buf: Buffer, start: number, end: number) {
  let i = end - 1;
  while (i >= start && end - i < 4 && (buf[i] & 0xc0) === 0x80) i--;
  if (i < start || buf[i] < 0xc2 || buf[i] > 0xf4) return end;
  const width = buf[i] < 0xe0 ? 2 : buf[i] < 0xf0 ? 3 : 4;
  return i + width > end ? i : end;
}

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
    const tooLarge = options.full && size > MAX_INLINE_BASH_OUTPUT_BYTES;
    const maxBytes = options.full && !tooLarge ? size
      : Math.max(1_024, Math.min(options.maxBytes ?? DEFAULT_SLICE_BYTES, MAX_INLINE_BASH_OUTPUT_BYTES));
    // Even a full view reads incrementally after the first request. Restart
    // from a bounded tail on shrink or when a full log crosses the limit.
    const offset = options.offset ?? 0;
    const restart = tooLarge && offset <= MAX_INLINE_BASH_OUTPUT_BYTES;
    const requested = !restart && Number.isSafeInteger(offset) && offset >= 0 && offset <= size ? offset : 0;
    const start = Math.max(requested, size - maxBytes);
    const length = size - start;
    const buf = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buf, read, length - read, start + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    // A tail may start inside a UTF-8 character. Leave an incomplete final
    // character for the next poll; offsets always refer to the original bytes.
    let skip = 0;
    if (start > requested) {
      while (skip < read && (buf[skip] & 0xc0) === 0x80) skip++;
    }
    const end = record.status === "running" ? completeUtf8End(buf, skip, read) : read;
    return {
      ...base,
      content: buf.toString("utf8", skip, end),
      offset: start + skip,
      nextOffset: start + end,
      size,
      truncated: start > requested,
      ...(tooLarge ? { tooLarge: true } : {}),
    };
  } finally {
    await handle.close();
  }
}
