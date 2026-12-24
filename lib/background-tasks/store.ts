import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { MAX_INLINE_BASH_OUTPUT_BYTES, openRegularFileNoFollow } from "../bash-output";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "../file-access";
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
  writePrivateFileAtomicSync(taskRecordPath(record.sessionId, record.id), JSON.stringify(record));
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
