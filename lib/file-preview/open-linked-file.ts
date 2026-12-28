import { getFileApiUrl } from "../file-paths";
import { canOpenWithSystemDefaultApp, getFileViewerKind } from "../file-types";

interface OpenLinkedFileDesktopBridge {
  revealPath?: (filePath: string) => Promise<boolean>;
  openPath?: (filePath: string) => Promise<boolean>;
}

export type OpenLinkedFileFailureReason =
  | "denied"
  | "outside-workspace"
  | "os-denied"
  | "drive-unavailable"
  | "reveal-failed"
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
  sessionId?: string | null;
  desktop?: OpenLinkedFileDesktopBridge;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export function buildFileMetaUrl(filePath: string, options?: { sessionId?: string | null; systemOpen?: boolean }): string {
  return getFileApiUrl(filePath, "meta", options?.sessionId, { systemOpen: options?.systemOpen ? 1 : undefined });
}

export const failureMessage = {
  denied: "fileReference.denied",
  "outside-workspace": "fileReference.outsideWorkspace",
  "os-denied": "fileReference.osDenied",
  "drive-unavailable": "fileReference.driveUnavailable",
  missing: "fileReference.missing",
  executable: "files.executableRevealOnly",
  "desktop-only": "files.desktopOpenOnly",
  "open-failed": "files.openWithDefaultAppFailed",
  "reveal-failed": "chatContext.revealFailed",
  "meta-error": "fileReference.unavailable",
} as const satisfies Record<OpenLinkedFileFailureReason, string>;

export function fileFailure(status: number, code?: unknown) {
  if (code === "FILE_OUTSIDE_WORKSPACE") return "outside-workspace";
  if (code === "FILE_ACCESS_DENIED") return "os-denied";
  if (code === "FILE_DRIVE_UNAVAILABLE") return "drive-unavailable";
  if (status === 404) return "missing";
  return status === 403 ? "denied" : "meta-error";
}

export function previewFailure(status: number, code?: unknown) {
  if (status === 413) return "files.previewTooLarge";
  if (code === "PREVIEW_CORRUPT") return "files.invalidWorkbook";
  if (code === "PREVIEW_UNSUPPORTED") return "files.unsupportedPreview";
  if (code === "INVALID_SHEET") return "files.invalidSheet";
  return failureMessage[fileFailure(status, code)];
}

export async function openLinkedFile(options: OpenFileOptions): Promise<OpenLinkedFileOutcome> {
  if (getFileViewerKind(options.filePath) !== "unsupported" || !canOpenWithSystemDefaultApp(options.filePath)) {
    return { kind: "built-in" };
  }
  return openFileWithSystemDefaultApp(options);
}

/** Open the actual file approved by the metadata route. */
export function openFileWithSystemDefaultApp(options: OpenFileOptions) {
  return nativeAction(options, "openPath");
}

export function revealFile(options: OpenFileOptions) {
  return nativeAction(options, "revealPath");
}

async function nativeAction({ filePath, sessionId, desktop, fetchImpl = fetch, signal }: OpenFileOptions, action: "openPath" | "revealPath"): Promise<Exclude<OpenLinkedFileOutcome, { kind: "built-in" }>> {
  const reveal = action === "revealPath";
  const failed = reveal ? "reveal-failed" : "open-failed";
  if (!reveal && !canOpenWithSystemDefaultApp(filePath)) return { kind: "external-failed", filePath, reason: "executable" };

  let response: Response;
  try {
    response = await fetchImpl(reveal ? getFileApiUrl(filePath, "meta", sessionId, { reveal: 1 }) : buildFileMetaUrl(filePath, { systemOpen: true }), {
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
    const payload = await response.json().catch(() => null) as { error?: unknown; code?: unknown } | null;
    const errorMessage = typeof payload?.error === "string" && payload.error.trim()
      ? payload.error
      : `HTTP ${response.status}`;
    const reason = fileFailure(response.status, payload?.code);
    return { kind: "external-failed", filePath, reason, status: response.status, errorMessage };
  }

  const payload = await response.json().catch(() => null) as { systemOpenPath?: unknown; revealPath?: unknown } | null;
  const approvedPath = reveal ? payload?.revealPath : payload?.systemOpenPath;
  if (!reveal && (approvedPath === null || typeof approvedPath === "string" && !canOpenWithSystemDefaultApp(approvedPath))) {
    return { kind: "external-failed", filePath, reason: "executable" };
  }
  if (typeof approvedPath !== "string" || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(approvedPath) || signal?.aborted) {
    return { kind: "external-failed", filePath, reason: "meta-error" };
  }
  if (!desktop?.[action]) {
    return { kind: "external-failed", filePath, reason: "desktop-only" };
  }

  try {
    const opened = await desktop[action](approvedPath);
    if (!opened) {
      return { kind: "external-failed", filePath, reason: failed };
    }
    return { kind: "opened-external", filePath };
  } catch (error) {
    return {
      kind: "external-failed",
      filePath,
      reason: failed,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}
