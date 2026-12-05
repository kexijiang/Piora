import { encodeFilePathForApi, normalizeFilePathSlashes } from "../file-paths";
import { canOpenWithSystemDefaultApp, getFileViewerKind } from "../file-types";

interface OpenLinkedFileDesktopBridge {
  openPath?: (filePath: string) => Promise<boolean>;
}

export type OpenLinkedFileFailureReason =
  | "denied"
  | "missing"
  | "executable"
  | "desktop-only"
  | "open-failed"
  | "meta-error";

export type OpenLinkedFileOutcome =
  | { kind: "built-in" }
  | { kind: "opened-external"; filePath: string }
  | {
    kind: "external-failed";
    filePath: string;
    reason: OpenLinkedFileFailureReason;
    status?: number;
    errorMessage?: string;
  };

interface OpenFileOptions {
  filePath: string;
  desktop?: OpenLinkedFileDesktopBridge;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export function buildFileMetaUrl(filePath: string, options?: { sessionId?: string | null; systemOpen?: boolean }): string {
  const params = new URLSearchParams({ type: "meta" });
  if (options?.sessionId) params.set("sessionId", options.sessionId);
  if (options?.systemOpen) params.set("systemOpen", "1");
  const uncPrefix = normalizeFilePathSlashes(filePath).startsWith("//") ? "%2F%2F" : "";
  return `/api/files/${uncPrefix}${encodeFilePathForApi(filePath)}?${params}`;
}

export async function openLinkedFile(options: OpenFileOptions): Promise<OpenLinkedFileOutcome> {
  if (getFileViewerKind(options.filePath) !== "unsupported" || !canOpenWithSystemDefaultApp(options.filePath)) {
    return { kind: "built-in" };
  }
  return openFileWithSystemDefaultApp(options);
}

/** Open the actual file approved by the metadata route. */
export async function openFileWithSystemDefaultApp({ filePath, desktop, fetchImpl = fetch, signal }: OpenFileOptions): Promise<Exclude<OpenLinkedFileOutcome, { kind: "built-in" }>> {
  if (!canOpenWithSystemDefaultApp(filePath)) return { kind: "external-failed", filePath, reason: "executable" };

  let response: Response;
  try {
    response = await fetchImpl(buildFileMetaUrl(filePath, { systemOpen: true }), {
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    return {
      kind: "external-failed",
      filePath,
      reason: "meta-error",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: unknown } | null;
    const errorMessage = typeof payload?.error === "string" && payload.error.trim()
      ? payload.error
      : `HTTP ${response.status}`;
    const reason: OpenLinkedFileFailureReason = response.status === 404
      ? "missing"
      : response.status === 403
        ? "denied"
        : "meta-error";
    return { kind: "external-failed", filePath, reason, status: response.status, errorMessage };
  }

  const payload = await response.json().catch(() => null) as { systemOpenPath?: unknown } | null;
  const approvedPath = payload?.systemOpenPath;
  if (approvedPath === null || typeof approvedPath === "string" && !canOpenWithSystemDefaultApp(approvedPath)) {
    return { kind: "external-failed", filePath, reason: "executable" };
  }
  if (typeof approvedPath !== "string" || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(approvedPath) || signal?.aborted) {
    return { kind: "external-failed", filePath, reason: "meta-error" };
  }
  if (!desktop?.openPath) {
    return { kind: "external-failed", filePath, reason: "desktop-only" };
  }

  try {
    const opened = await desktop.openPath(approvedPath);
    if (!opened) {
      return { kind: "external-failed", filePath, reason: "open-failed" };
    }
    return { kind: "opened-external", filePath };
  } catch (error) {
    return {
      kind: "external-failed",
      filePath,
      reason: "open-failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}
