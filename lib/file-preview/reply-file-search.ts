import { stat } from "node:fs/promises";
import path from "node:path";
import { isExistingFilePathAllowed, isFilePathAllowed, normalizeSlashes } from "../file-access";
import { fileReferenceKey, resolveLocalFileHref } from "../file-links";
import { historyMessage, historyPath } from "../session-history";
import { getSessionEntries, readSessionHeader, resolveSessionPath } from "../session-reader";
import { isFilePathReferencedByEntries, isValidSessionId } from "../session-file-references-core";
import { indexTurnFiles, matchTurnFiles } from "./turn-files";
import type { AgentMessage } from "../types";

/** Only consider the actual ancestors of this reply. An old history page
 * may omit the tool calls, or contain a deferred result instead of its paths. */
export async function replyHistoryPaths(
  sessionId: string | null, entryId: string | null, name: string, roots: Set<string>,
) {
  if (!isValidSessionId(sessionId)) return [];
  const file = await resolveSessionPath(sessionId);
  if (!file) return [];
  const header = readSessionHeader(file);
  if (header?.id !== sessionId) return [];
  const entries = getSessionEntries(file);
  const branch = historyPath(entries, entryId || entries.at(-1)?.id || null);
  const messages = branch.map(historyMessage).filter((message): message is AgentMessage => !!message);
  const paths = new Map<string, string>();
  const add = (candidate: string | null) => {
    if (!candidate || !path.isAbsolute(candidate) || /^[\\/]{2}/.test(candidate)) return;
    const normalized = normalizeSlashes(candidate);
    const base = path.basename(normalized);
    if (process.platform === "win32" ? base.toLowerCase() !== name.toLowerCase() : base !== name) return;
    paths.set(fileReferenceKey(normalized), normalized);
  };
  const turns = indexTurnFiles(messages, header.cwd);
  for (const files of new Set(turns.values())) {
    for (const candidate of matchTurnFiles(files, name, header.cwd) ?? []) add(candidate);
  }
  // Also support an exact absolute reference from an earlier user/assistant
  // message. Do not search free-form command output or enumerate its parent.
  for (const message of messages) {
    if (message.role !== "assistant" && message.role !== "user") continue;
    const texts = typeof message.content === "string" ? [message.content]
      : message.content.flatMap(block => block.type === "text" ? [block.text] : []);
    for (const text of texts) {
      if (!text.includes("/") && !text.includes("\\")) continue;
      for (const item of text.matchAll(/(?:^|[\s(\x60"'「])((?:file:\/\/|[a-z]:[\\/]|\/(?!\/))[^\n\r\x60"'<>「」()，。；]{1,2048})/gi)) {
        const value = item[1].trim();
        add(resolveLocalFileHref(value));
        if (value.includes(" ")) add(resolveLocalFileHref(value.split(" ")[0]));
      }
    }
  }
  const found: string[] = [];
  for (const candidate of paths.values()) {
    const inWorkspace = isFilePathAllowed(candidate, roots);
    if (!inWorkspace && !isFilePathReferencedByEntries(candidate, branch)) continue;
    if (inWorkspace && !isExistingFilePathAllowed(candidate, roots)) continue;
    if (await stat(candidate).then(info => info.isFile(), () => false)) found.push(candidate);
    if (found.length > 100) break;
  }
  return found;
}

/** Other explicitly allowed local workspaces share one bounded walk. Never
 * turn a bare filename into a scan of a whole drive or a network share. */
export function otherSearchRoots(cwd: string, allowed: Set<string>) {
  const roots = new Map<string, string>();
  for (const item of allowed) {
    if (!path.isAbsolute(item) || /^[\\/]{2}/.test(item)) continue;
    const root = path.resolve(item);
    if (root === path.parse(root).root || isFilePathAllowed(root, new Set([cwd]))) continue;
    roots.set(fileReferenceKey(root), root);
  }
  return [...roots.values()];
}
