import { createHash } from "node:crypto";
import { fstatSync, readSync, statSync } from "node:fs";

const CHUNK_BYTES = 256 * 1024;
const ANCHOR_BYTES = 4096;

export function sessionFileStat(pathOrFd) {
  const options = { bigint: true };
  const stat = typeof pathOrFd === "number" ? fstatSync(pathOrFd, options) : statSync(pathOrFd, options);
  // Windows file IDs can exceed Number.MAX_SAFE_INTEGER. Store their exact
  // decimal identity and use numbers only for seek offsets and times.
  return {
    dev: String(stat.dev), ino: String(stat.ino), size: Number(stat.size), isFile: stat.isFile(),
    birthtimeMs: Number(stat.birthtimeNs) / 1e6, mtimeMs: Number(stat.mtimeNs) / 1e6, ctimeMs: Number(stat.ctimeNs) / 1e6,
  };
}

export function revision(stat) {
  return [stat.dev, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

export function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function readBytes(fd, offset, length) {
  const buffer = Buffer.allocUnsafe(length);
  let used = 0;
  while (used < length) {
    const count = readSync(fd, buffer, used, length - used, offset + used);
    if (!count) break;
    used += count;
  }
  return buffer.subarray(0, used);
}

function parseJsonText(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function parseJsonLine(buffer) {
  return parseJsonText(buffer.toString("utf8"));
}

export function readAnchors(fd, offset, read = readBytes) {
  const size = Math.min(offset, ANCHOR_BYTES);
  const head = read(fd, 0, size);
  const tail = offset === size ? head : read(fd, offset - size, size);
  return { head, tail };
}

function rollTail(previous, next) {
  if (next.length >= ANCHOR_BYTES) return next.subarray(-ANCHOR_BYTES);
  return Buffer.concat([previous.subarray(Math.max(0, previous.length + next.length - ANCHOR_BYTES)), next]);
}

// Checkpoint only complete lines. Anchors are captured from the same read, so
// advancing a checkpoint needs no additional reads of the old file.
export function scanJsonLines(fd, start, end, accept, check, initial, read = readBytes) {
  let offset = start;
  let lineStart = start;
  const parts = [];
  let head = initial?.head ?? Buffer.alloc(0);
  let rollingTail = initial?.tail ?? Buffer.alloc(0);
  let tail = rollingTail;
  while (offset < end) {
    check();
    const chunk = read(fd, offset, Math.min(CHUNK_BYTES, end - offset));
    if (!chunk.length) break;
    if (head.length < ANCHOR_BYTES) {
      head = Buffer.concat([head, chunk.subarray(0, ANCHOR_BYTES - head.length)]);
    }
    const lastNewline = chunk.lastIndexOf(10);
    if (lastNewline >= 0) tail = rollTail(rollingTail, chunk.subarray(0, lastNewline + 1));
    let cursor = 0;
    if (parts.length && lastNewline >= 0) {
      const newline = chunk.indexOf(10);
      const entry = parseJsonLine(Buffer.concat([...parts, chunk.subarray(0, newline)]));
      if (entry) accept(entry, lineStart, offset + newline - lineStart);
      parts.length = 0;
      cursor = newline + 1;
      lineStart = offset + cursor;
    }
    if (cursor <= lastNewline) {
      // Decode complete lines in one call. Only a line split across chunks
      // needs its raw fragments joined before decoding UTF-8.
      const text = chunk.toString("utf8", cursor, lastNewline + 1);
      const directOffsets = text.length === lastNewline + 1 - cursor;
      let byteStart = cursor;
      let textStart = 0;
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", textStart)) {
        const newline = directOffsets ? cursor + end : chunk.indexOf(10, byteStart);
        const entry = parseJsonText(text.slice(textStart, end));
        if (entry) accept(entry, lineStart, offset + newline - lineStart);
        textStart = end + 1;
        byteStart = newline + 1;
        lineStart = offset + byteStart;
      }
    }
    if (lastNewline + 1 < chunk.length) parts.push(chunk.subarray(lastNewline + 1));
    rollingTail = rollTail(rollingTail, chunk);
    offset += chunk.length;
  }
  const trailingEntry = parts.length ? parseJsonLine(parts.length === 1 ? parts[0] : Buffer.concat(parts)) : undefined;
  return { offset: lineStart, headHash: hash(head.subarray(0, lineStart)), tailHash: hash(tail), trailingEntry };
}
