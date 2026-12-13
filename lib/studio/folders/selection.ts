import { extname, resolve } from "node:path";
import { pathParts } from "../files.ts";
import { array, object, requireThat, str } from "../validation.ts";
import { folderLimits, type FileMark, type FolderScope } from "./contracts.ts";

const rejected = /^(?:node_modules|dist|build|vendor|target|venv|__pycache__|out|coverage|system volume information|\$recycle\.bin)$/i;
const privateName = /(?:^|[- _.])(?:auth|credentials?|passwords?|passwd|tokens?|secrets?|api[-_ ]?key|private[-_ ]?key|id_(?:rsa|ed25519|ecdsa))(?:$|[- _.])|密码|密钥|口令|私钥/i;

export function visibleName(name: string) {
  if (!name || /^[.~]/.test(name) || /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(name)
      || rejected.test(name) || privateName.test(name)) return false;
  try { return pathParts(name).length === 1; } catch { return false; }
}

export function documentName(name: string) {
  return name.length <= 160 && /^\.(?:txt|md|mdx|csv|tsv|docx|xlsx|pdf)$/i.test(extname(name));
}

function checkedParts(path: string) {
  const parts = pathParts(path);
  requireThat(parts.every(visibleName), "folderPrivate", 403);
  return parts;
}

export function scopeFrom(input: Record<string, unknown>): FolderScope {
  const project = str(input.project, 2048);
  const name = str(input.folder, 2048, false);
  const folder = name ? checkedParts(name).join("/") : "";
  return { project, folder, nested: input.nested === true };
}

// A source may have been linked from a parent project or with the other
// slash convention. Never expand a stored source's path to read its file.
export function documentKey(project: string, path: string) {
  const absolute = resolve(project, ...path.split(/[\\/]/));
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

export function selectionOf(scope: FolderScope, input: unknown, apply: boolean) {
  const selected = new Set<string>();
  const prefix = scope.folder ? scope.folder.split("/") : [];
  const list = array(input, folderLimits.files, raw => {
    const item = object(raw);
    const parts = checkedParts(str(item.path, 2048));
    const depth = parts.length - prefix.length - 1;
    const path = parts.join("/");
    const key = documentKey(scope.project, path);
    requireThat(depth >= 0 && depth <= (scope.nested ? folderLimits.depth : 0)
      && prefix.every((part, i) => parts[i] === part) && documentName(parts.at(-1)!), "folderOutside", 403);
    requireThat(!selected.has(key), "folderDuplicate");
    selected.add(key);
    const mark: FileMark = { path, stamp: str(item.stamp, 64) };
    return { ...mark, token: apply ? str(item.token, 128) : undefined };
  });
  requireThat(list.length > 0, "folderEmpty");
  return list;
}
