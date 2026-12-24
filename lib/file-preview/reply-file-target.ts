import { fileReferenceKey, resolveWorkspaceFilePath } from "../file-links";
import { getFileName } from "../file-paths";
import { buildFileMetaUrl, failureMessage, fileFailure } from "./open-linked-file";

interface WorkspaceMatches {
  matches: string[];
  truncated: boolean;
}

export interface ReplyFileTarget {
  path: string;
  size?: number;
  access?: "workspace" | "reference";
  choices?: WorkspaceMatches;
  error?: "fileReference.missing" | "fileReference.denied" | "fileReference.osDenied" | "fileReference.outsideWorkspace" | "fileReference.unavailable" | "fileReference.searchFailed";
}

export async function findWorkspaceFiles(filePath: string, cwd: string, signal: AbortSignal): Promise<WorkspaceMatches> {
  const name = getFileName(filePath);
  const query = new URLSearchParams({ cwd, name });
  const response = await fetch("/api/file-index?" + query, { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const result = await response.json() as { matches: Array<{ path: string; isDir?: boolean }>; truncated?: boolean };
  const matches = new Map<string, string>();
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

/** Only a real miss may trigger a workspace lookup. Recheck the candidate with the normal file API. */
export async function resolveReplyFileTarget(
  path: string, cwd: string | undefined, sessionId: string | undefined, signal: AbortSignal,
): Promise<ReplyFileTarget> {
  const direct = await inspect(path, sessionId, signal);
  if (direct.error !== "fileReference.missing" || !cwd || signal.aborted || path.startsWith("//")) return direct;

  try {
    const choices = await findWorkspaceFiles(path, cwd, signal);
    if (signal.aborted) return direct;
    if (choices.matches.length === 1 && !choices.truncated) return inspect(choices.matches[0], sessionId, signal);
    if (choices.matches.length || choices.truncated) return { path, choices };
    return direct;
  } catch {
    return { path, error: "fileReference.searchFailed" };
  }
}
