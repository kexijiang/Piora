import { lstat, opendir } from "node:fs/promises";
import { digest, MAX_FILE_SIZE, resolveChild } from "../files.ts";
import type { Source } from "../types.ts";
import { requireThat, StudioError } from "../validation.ts";
import { folderLimits, type DirectoryList, type FolderScope } from "./contracts.ts";
import { documentKey, documentName, visibleName } from "./selection.ts";

/** Keep both raw bytes and extracted text out of the directory listing.
 * Treat a hard link conservatively when working with a whole folder. */
export async function metadata(base: string, path: string) {
  const info = await lstat(await resolveChild(base, path));
  requireThat(info.isFile() && info.nlink === 1, "folderPrivate", 403);
  const stamp = digest(JSON.stringify([base,path,info.dev,info.ino,info.ctimeMs,info.mtimeMs,info.size]));
  return { path, size: info.size, modified: Math.trunc(info.mtimeMs), stamp };
}

async function directory(base: string, name: string) {
  const actual = name ? await resolveChild(base, name) : base;
  const info = await lstat(actual);
  requireThat(info.isDirectory() && !info.isSymbolicLink(), "folderUnavailable", 409);
  return { actual, ino: info.ino, dev: info.dev };
}

export async function scanFolder(base: string, scope: FolderScope, links: Map<string, Source | null>, signal: AbortSignal) {
  const excluded = { hidden: 0, other: 0, size: 0, inaccessible: 0 };
  const result: DirectoryList = { folders: [], documents: [], limited: false, excluded };
  const pending = [{ name: scope.folder, depth: 0 }];
  let visited = 0;
  try {
    for (const {name, depth} of pending) {
      signal.throwIfAborted();
      const before = await directory(base, name).catch(() => null);
      if (!before && depth) { excluded.inaccessible++; continue; }
      requireThat(before, "folderUnavailable",409);
      for await (const child of await opendir(before.actual)) {
        signal.throwIfAborted();
        if (++visited > folderLimits.entries || result.documents.length >= folderLimits.candidates) {
          result.limited = true;
          break;
        }
        if (!visibleName(child.name) || child.isSymbolicLink()) { excluded.hidden++; continue; }
        const path = name ? name + "/" + child.name : child.name;
        if (path.length > 2048 || path.split("/").length > 40) { excluded.other++; continue; }
        if (child.isDirectory()) {
          try { await directory(base,path); } catch { excluded.inaccessible++; continue; }
          if (!depth) result.folders.push(path);
          if (scope.nested && depth < folderLimits.depth) pending.push({ name:path, depth:depth+1 });
          else if (scope.nested) result.limited = true;
          continue;
        }
        if (!child.isFile() || !documentName(child.name)) { excluded.other++; continue; }
        try {
          const info = await metadata(base,path);
          if (!info.size || info.size > MAX_FILE_SIZE) { excluded.size++; continue; }
          const link = links.get(documentKey(scope.project,path));
          result.documents.push({ ...info, link: link === null ? "ambiguous" : link ? "linked" : "new" });
        } catch { excluded.inaccessible++; }
      }
      // Discard the whole listing if a directory was replaced during enumeration.
      const after = await directory(base,name);
      requireThat(before.actual===after.actual && before.ino===after.ino && before.dev===after.dev,"folderUnavailable",409);
      if (visited > folderLimits.entries || result.documents.length >= folderLimits.candidates) {
        result.limited ||= pending.at(-1)?.name !== name;
        break;
      }
    }
  } catch {
    signal.throwIfAborted();
    throw new StudioError("folderUnavailable",409);
  }
  result.folders.sort((a,b)=>a.localeCompare(b));
  result.documents.sort((a,b)=>a.path.localeCompare(b.path,undefined,{numeric:true}));
  return result;
}
