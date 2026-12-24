import { isApiRequestAllowed, hasJsonContentType } from "@/lib/request-security";
import { InvalidJsonBodyError, JsonBodyTooLargeError, parseJsonWithinLimit } from "@/lib/bounded-json";
import { requireSSHSession } from "@/lib/ssh/access";
import { assertSSHV2 } from "@/lib/ssh/settings";
import { command, fail, fileError, filePath, statFile } from "@/lib/ssh/remote-files";
import type { SSHFileEntry } from "@/lib/ssh/types";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  try {
    const session = requireSSHSession(request, (await context.params).id);
    const requestedPath = new URL(request.url).searchParams.get("path") || ".";
    if (requestedPath.includes("\0")) fail(400, "Invalid path");
    const sftp = await session.sftp();
    const path = await new Promise<string>((resolve, reject) =>
      sftp.realpath(requestedPath, (error, result) => error ? reject(error) : resolve(result)));
    const entries = await new Promise<SSHFileEntry[]>((resolve, reject) => {
      sftp.readdir(path, (error, list) => {
        if (error) return reject(error);
        resolve(list.filter(item => item.filename && !/[\0/]/.test(item.filename) && !/^\.{1,2}$/.test(item.filename)).map(item => ({
          name: item.filename,
          path: path.replace(/\/$/, "") + "/" + item.filename,
          type: item.attrs.isDirectory() ? "directory" : item.attrs.isFile() ? "file" : "other",
          size: item.attrs.size ?? 0,
          modifiedAt: item.attrs.mtime ? item.attrs.mtime * 1000 : null,
        })));
      });
    });
    return Response.json({ path, entries }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return fileError(error); }
}

export async function POST(request: Request, context: Context) {
  if (!isApiRequestAllowed(request)) return Response.json({ error: "Untrusted API request" }, { status: 403 });
  if (!hasJsonContentType(request)) return Response.json({ error: "JSON required" }, { status: 415 });
  try {
    assertSSHV2();
    const session = requireSSHSession(request, (await context.params).id);
    const path = filePath(request);
    const body = await parseJsonWithinLimit(request, 4096) as { action?: string; name?: string };
    await session.withTransfer(async (sftp, signal) => {
      signal.throwIfAborted();
      request.signal.throwIfAborted();
      if (body?.action === "mkdir") return command(done => sftp.mkdir(path, done));
      if (body?.action !== "rename" || typeof body.name !== "string" || !body.name.trim()
        || /[\0/]/.test(body.name) || /^\.{1,2}$/.test(body.name)) fail(400, "Invalid name or action");
      const target = path.slice(0, path.lastIndexOf("/") + 1) + body.name;
      if (await statFile(sftp, target)) fail(409, "Remote path already exists");
      await command(done => sftp.rename(path, target, done));
    });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof InvalidJsonBodyError || error instanceof JsonBodyTooLargeError) return Response.json({ error: error.message }, { status: 400 });
    return fileError(error);
  }
}
