import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type { SFTPWrapper } from "ssh2";
import { command, decodeText, fail, FILE_LIMIT, readText, statFile, TEXT_LIMIT, versionOf } from "./remote-files";

// A normal SFTP v3 rename may not replace existing targets. Prefer the atomic
// OpenSSH extension for an explicitly approved replacement. Never unlink the
// original to emulate replacement on servers without that capability.
async function publish(sftp: SFTPWrapper, stage: string, target: string, replace: boolean) {
  if (replace) {
    try { await command(done => sftp.ext_openssh_rename(stage, target, done)); return; }
    catch (err) {
      if (!(err instanceof Error) || !err.message.includes("does not support this extended request")) throw err;
    }
  }
  await command(done => sftp.rename(stage, target, done));
}

async function* bodyChunks(request: Request, signal: AbortSignal, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) return;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return;
      size += value.byteLength;
      if (size > limit) {
        abort();
        fail(413, "File exceeds size limit");
      }
      yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

type WriteOptions = { overwrite: boolean; textVersion?: string };

// Sibling terminals share SFTP. Protect the version check and rename from two
// saves that started with the very same editor version.
const writing = new WeakMap<SFTPWrapper, Set<string>>();

export async function uploadFile(sftp: SFTPWrapper, path: string, request: Request, signal: AbortSignal, options: WriteOptions) {
  const paths = writing.get(sftp) ?? new Set<string>();
  const key = posix.normalize(path);
  if (paths.has(key)) fail(423, "Another transfer is writing this file. Retry after it finishes.");
  writing.set(sftp, paths);
  paths.add(key);
  try { return await stageUpload(sftp, path, request, signal, options); }
  finally { paths.delete(key); }
}

/** A single transfer never exposes a partially written target. */
async function stageUpload(
  sftp: SFTPWrapper, path: string, request: Request, signal: AbortSignal, { overwrite, textVersion }: WriteOptions,
) {
  const isText = textVersion !== undefined;
  const limit = isText ? TEXT_LIMIT : FILE_LIMIT;
  const length = request.headers.get("content-length");
  if (length && Number(length) > limit) fail(413, "File exceeds size limit");
  const initial = await statFile(sftp, path);
  if (initial && !initial.isFile()) fail(400, "Target is not a regular file");
  if (initial && !overwrite) fail(409, "Remote path already exists");
  if (isText && !initial) fail(409, "Remote file was removed");
  signal.throwIfAborted();
  const stage = posix.join(posix.dirname(path), ".piora-upload-" + randomUUID());
  const handle = await new Promise<Buffer>((resolve, reject) => {
    sftp.open(stage, "wx", 0o600, (error, h) => error ? reject(error) : resolve(h));
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let published = false;
  try {
    try {
      for await (const chunk of bodyChunks(request, signal, limit)) {
        if (isText) chunks.push(chunk);
        await command(done => sftp.write(handle, chunk, 0, chunk.length, bytes, done));
        bytes += chunk.length;
      }
    } finally { await command(done => sftp.close(handle, done)); }
    signal.throwIfAborted();
    if (length && bytes !== Number(length)) fail(400, "Incomplete upload");
    const data = isText ? Buffer.concat(chunks, bytes) : undefined;
    if (data) decodeText(data);
    if (initial) await command(done => sftp.chmod(stage, initial.mode & 0o777, done));
    if (isText) {
      const latest = await readText(sftp, path, signal);
      if (latest.version !== textVersion) fail(409, "Remote file changed. Reload it before saving.");
    } else if (!overwrite && await statFile(sftp, path)) {
      fail(409, "Remote path already exists");
    }
    signal.throwIfAborted();
    await publish(sftp, stage, path, overwrite);
    published = true;
    return { ok: true, path, bytes, ...(data && { version: versionOf(data) }) };
  } finally {
    if (!published) await command(done => sftp.unlink(stage, done)).catch(() => {});
  }
}
