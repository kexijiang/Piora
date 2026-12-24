import { fileReferenceKey, resolveWorkspaceFilePath } from "../file-links";
import { getFileName } from "../file-paths";
import { buildFileMetaUrl, failureMessage, fileFailure } from "./open-linked-file";

interface WorkspaceMatches {
  matches: string[];
  truncated: boolean;
}

export interface ReplyFileSource {
  paths?: readonly string[];
  bare?: boolean;
  entryId?: string;
}

export interface ReplyFileTarget {
  path: string;
  size?: number;
  access?: "workspace" | "reference";
  choices?: WorkspaceMatches;
  error?: "fileReference.missing" | "fileReference.denied" | "fileReference.osDenied" | "fileReference.outsideWorkspace" | "fileReference.unavailable" | "fileReference.searchFailed" | "fileReference.driveUnavailable" | "fileReference.incomplete";
}

export async function findWorkspaceFiles(filePath: string, cwd: string, signal: AbortSignal, reply?: { sessionId?: string; entryId?: string }): Promise<WorkspaceMatches> {
  const name = getFileName(filePath);
  const query = new URLSearchParams({ cwd, name });
  if (reply) {
    query.set("scope", "reply");
    if (reply.sessionId) query.set("sessionId", reply.sessionId);
    if (reply.entryId) query.set("entryId", reply.entryId);
  }
  const response = await fetch("/api/file-index?" + query, { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const result = await response.json() as { matches: Array<{ path: string; isDir?: boolean }>; references?: string[]; truncated?: boolean };
  const matches = new Map<string, string>();
  // Only the scoped resolver can return absolute paths. Each still has to
  // pass the normal session-aware metadata check before it can be opened.
  if (reply) for (const path of result.references ?? []) {
    if (!/^(?:[a-z]:\/|\/(?!\/))/i.test(path) || getFileName(path).toLowerCase() !== name.toLowerCase()) continue;
    matches.set(fileReferenceKey(path), path);
  }
  for (const item of result.matches) {
    // The index returns workspace-relative filenames only.
    if (item.isDir || /^(?:[\\/]|[a-z]:)/i.test(item.path)) continue;
    const path = resolveWorkspaceFilePath(item.path, cwd);
    if (!path || getFileName(path).toLowerCase() !== name.toLowerCase()) continue;
    const key = fileReferenceKey(path);
    if (!matches.has(key)) matches.set(key, path);
  }
  return { matches: [...matches.values()], truncated: Boolean(result.truncated) };
}

async function inspect(path: string, sessionId: string | undefined, signal: AbortSignal): Promise<ReplyFileTarget> {
  try {
    const response = await fetch(buildFileMetaUrl(path, { sessionId }), { signal, cache: "no-store", redirect: "error" });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      return { path, error: failureMessage[fileFailure(response.status, body?.code)] };
    }
    const { size, access } = await response.json();
    return { path, size: typeof size === "number" ? size : undefined, access };
  } catch {
    return { path, error: "fileReference.unavailable" };
  }
}

/** Tool paths and explicit selections are exact. An unqualified name alone
 * is ambiguous even when a file by that name happens to exist at cwd. */
export async function resolveReplyFileTarget(
  path: string, cwd: string | undefined, sessionId: string | undefined, signal: AbortSignal,
  source?: ReplyFileSource,
): Promise<ReplyFileTarget> {
  if (source?.paths && source.paths.length > 1) {
    return { path, choices: { matches: [...source.paths], truncated: false } };
  }
  if (source?.paths?.length === 1) return inspect(source.paths[0], sessionId, signal);
  const direct = await inspect(path, sessionId, signal);
  if (!cwd || signal.aborted || path.startsWith("//")) return direct;
  if (direct.error ? direct.error !== "fileReference.missing" : !source?.bare) return direct;

  try {
    const choices = await findWorkspaceFiles(path, cwd, signal, source?.bare ? { sessionId, entryId: source.entryId } : undefined);
    if (signal.aborted) return direct;
    if (!direct.error && !choices.matches.some(match => fileReferenceKey(match) === fileReferenceKey(path))) {
      choices.matches.unshift(path);
    }
    if (!choices.matches.length && choices.truncated) return { path, error: "fileReference.incomplete" };
    if (!direct.error && choices.matches.length === 1 && !choices.truncated) return direct;
    if (choices.matches.length === 1 && !choices.truncated) return inspect(choices.matches[0], sessionId, signal);
    if (choices.matches.length || choices.truncated) return { path, choices };
    return direct;
  } catch {
    return { path, error: "fileReference.searchFailed" };
  }
}
