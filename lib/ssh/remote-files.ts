import { createHash } from "node:crypto";
import type { SFTPWrapper, Stats, Callback } from "ssh2";

export const TEXT_LIMIT = 2 * 1024 * 1024;
export const FILE_LIMIT = 100 * 1024 * 1024;

export function fileError(error: unknown) {
  if (error instanceof Response) return error;
  return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
}

export function fail(status: number, error: string): never {
  throw Response.json({ error }, { status });
}

export function filePath(request: Request) {
  const path = new URL(request.url).searchParams.get("path");
  if (!path || !path.startsWith("/") || path.includes("\0") || /\/(?:\.{0,2})$/.test(path)) {
    fail(400, "An absolute remote file path is required");
  }
  return path;
}

export function command(run: (done: Callback) => void): Promise<void> {
  return new Promise((resolve, reject) => run(error => error ? reject(error) : resolve()));
}

export function statFile(sftp: SFTPWrapper, path: string) {
  return new Promise<Stats | null>((resolve, reject) => sftp.lstat(path, (error, result) => {
    if (!error) return resolve(result);
    // SSH_FX_NO_SUCH_FILE is the only case in which a create is safe.
    if ((error as Error & { code?: number }).code === 2) return resolve(null);
    reject(error);
  }));
}

export async function regularFile(sftp: SFTPWrapper, path: string, limit: number) {
  const stat = await statFile(sftp, path);
  if (!stat) fail(404, "Remote file not found");
  if (!stat.isFile()) fail(400, "Select a regular file");
  if (stat.size > limit) fail(413, `File exceeds the ${limit / 1048576} MB limit`);
  return stat;
}

export function versionOf(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readText(sftp: SFTPWrapper, path: string, signal: AbortSignal) {
  await regularFile(sftp, path, TEXT_LIMIT);
  signal.throwIfAborted();
  const stream = sftp.createReadStream(path);
  const abort = () => stream.destroy();
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > TEXT_LIMIT) fail(413, "Remote text exceeds the 2 MB limit");
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    const data = Buffer.concat(chunks, size);
    return { text: decodeText(data), version: versionOf(data) };
  } finally { signal.removeEventListener("abort", abort); }
}

export function decodeText(data: Uint8Array) {
  if (data.includes(0)) fail(415, "Binary files cannot be edited as text");
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data); }
  catch { fail(415, "Only UTF-8 text can be edited"); }
}

/** The transfer lease belongs to the response stream, not just the route invocation. */
export async function streamDownload(sftp: SFTPWrapper, path: string, signal: AbortSignal, release: () => void) {
  const { size } = await regularFile(sftp, path, FILE_LIMIT);
  signal.throwIfAborted();
  const source = sftp.createReadStream(path);
  const iterator = source[Symbol.asyncIterator]();
  let closed = false;
  let bytes = 0;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    source.destroy();
    release();
  }
  signal.addEventListener("abort", close, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted();
        const { value, done } = await iterator.next();
        signal.throwIfAborted();
        if (done) {
          if (bytes !== size) throw new Error("File changed during download");
          controller.close();
          close();
        } else {
          bytes += value.byteLength;
          if (bytes > size) throw new Error("File changed during download");
          controller.enqueue(value);
        }
      } catch (error) { close(); controller.error(error); }
    },
    cancel: close,
  });
  const name = encodeURIComponent(path.split("/").pop() || "download").replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
  return new Response(body, { headers: {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
    "Content-Length": String(size),
    "Cache-Control": "private, no-store",
  } });
}
