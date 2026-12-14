import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, win32 } from "node:path";
import { isPathWithinRoots } from "../path-security.ts";
import { requireThat, str } from "./validation.ts";
import { shareImport } from "./share-import.ts";

const loadFileAccess = shareImport(() => import("../file-access"));

export const MAX_FILE_SIZE = 8 * 1024 * 1024;
export function digest(data: string | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}
export function pathParts(value: string) {
  const path = str(value, 2048);
  const parts = path.split(/[\\/]/);
  requireThat(!isAbsolute(path) && !win32.isAbsolute(path) && parts.length <= 40 && parts.every(p =>
    !!p && !/[<>:"|?*\p{Cc}]/u.test(p) && !/[ .]$/.test(p) &&
    !/^(?:\.git|\.pi|\.ssh|\.aws|\.gnupg|\.codex|\.env(?:\..*)?|\.npmrc|\.netrc|auth\.json|credentials(?:\.json)?|id_rsa|con|prn|aux|nul|com\d|lpt\d)$/i.test(p)
    && !/\.(?:pem|key|p12|pfx)$/i.test(p)), "Use a relative project path without links or private files", 403);
  return parts;
}
export async function allowedProject(project?: string, exactRoot = false) {
  requireThat(project && isAbsolute(project) && !/^(?:\\\\|\/\/)/.test(project), "Select a local project first", 403);
  const { getAllowedFileRoots, isExistingFilePathAllowed, isFilePathAllowed } = await loadFileAccess();
  const roots = await getAllowedFileRoots();
  const base = resolve(project);
  // Bulk browsing starts only at a project already opened by the user. Its
  // relative path policy must not be bypassed by sending a different base.
  if (exactRoot) requireThat([...roots].some(root => isAbsolute(root) && !relative(root,base)) &&
    !(await lstat(base)).isSymbolicLink(), "folderProject", 403);
  requireThat(isFilePathAllowed(base, roots) && isExistingFilePathAllowed(base, roots) && (await stat(base)).isDirectory(),
    "Reopen this project in Piora to grant access", 403);
  return realpath(base);
}
export async function resolveChild(base: string, name: string) {
  let path = base;
  for (const part of pathParts(name)) {
    path = join(path, part);
    requireThat(!(await lstat(path)).isSymbolicLink(), "Project links are not followed", 403);
  }
  const actual = await realpath(path);
  requireThat(isPathWithinRoots(actual, new Set([base])), "File is outside this project", 403);
  return actual;
}
export async function readChild(base: string, name: string) {
  const path = await resolveChild(base, name);
  const before = await lstat(path);
  requireThat(before.isFile() && before.size <= MAX_FILE_SIZE, "Select a file up to 8 MiB");
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    requireThat(info.isFile() && info.ino === before.ino && info.dev === before.dev && info.size <= MAX_FILE_SIZE &&
      await resolveChild(base, name) === path, "The file changed. Please retry.", 409);
    const buffer = Buffer.alloc(info.size + 1);
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await handle.read(buffer, position, buffer.length - position, position);
      if (!bytesRead) break;
      position += bytesRead;
    }
    requireThat(position === info.size && info.mtimeMs === (await handle.stat()).mtimeMs,
      "The file changed. Please retry.", 409);
    const body = buffer.subarray(0, position);
    return { body, name: basename(path), digest: digest(body), modified: info.mtimeMs };
  } finally { await handle.close(); }
}
export async function observePath(project: string | undefined, name: string) {
  const base = await allowedProject(project);
  const path = await resolveChild(base, name);
  const info = await stat(path);
  if (info.isFile()) return digest([info.size, info.mtimeMs, info.ino].join(":"));
  requireThat(info.isDirectory(), "A file or folder is required");
  const files: string[] = [];
  let count = 0;
  for await (const file of await opendir(path)) {
    requireThat(++count <= 1000, "Choose a folder with at most 1,000 items");
    if (!file.isFile() || file.name.startsWith(".")) continue;
    const child = await lstat(join(path, file.name));
    files.push(JSON.stringify([file.name, child.size, child.mtimeMs]));
  }
  return digest(JSON.stringify(files.sort()));
}
