import { createReadStream, realpathSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { isAbsolute, relative } from "node:path";
import { TeamError } from "./team-errors";
import { MAX_PATH_REFERENCE_BYTES } from "./prompt-input-policy";

/** Room metadata grants access only to immutable copies within its artifact directory. */
export function roomArtifactDownload(root: string, storedPath: string, name: string): Response {
  const actual = realpathSync(storedPath);
  const inside = relative(realpathSync(root), actual);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new TeamError("TEAM_INVALID_CONTEXT", "成果文件超出群聊目录。");
  return roomFileDownload(actual, name, 50 * 1024 * 1024);
}

export function roomFileDownload(path: string, name: string, maxBytes = MAX_PATH_REFERENCE_BYTES): Response {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > maxBytes) throw new TeamError("TEAM_INVALID_INPUT", `文件不可读取或超过 ${maxBytes / 1024 / 1024} MiB。`);
  // A referenced file can be large and may grow while a download is active.
  const body = stat.size ? Readable.toWeb(createReadStream(path, { end: stat.size - 1 }), {
    strategy: { highWaterMark: 1 },
  }) as ReadableStream<Uint8Array> : null;
  return new Response(body, { headers: {
    "Content-Type": "application/octet-stream", "Content-Length": String(stat.size),
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name.replace(/[\r\n]/gu, ""))}`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
