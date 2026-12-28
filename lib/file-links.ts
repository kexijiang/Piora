function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeFilePathSlashes(filePath: string): string {
  // Markdown destinations may spell a Windows drive as /C:/... (as in a file URL).
  if (/^\/[a-z]:[\\/]/i.test(filePath)) filePath = filePath.slice(1);
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith("\\\\")) {
    return filePath.replace(/\\/g, "/");
  }
  return filePath;
}

function stripLineSuffix(filePath: string): string {
  return filePath.replace(/:\d+(?::\d+)?$/, "");
}

function normalizeLocalPath(filePath: string): string {
  const normalized = normalizeFilePathSlashes(filePath);
  const isWindowsDrive = /^[a-zA-Z]:\//.test(normalized);
  const isUnc = normalized.startsWith("//");
  const leadingSlash = normalized.startsWith("/") && !isWindowsDrive && !isUnc;
  // A parent component cannot consume the drive letter or a UNC share.
  const rootDepth = isWindowsDrive ? 1 : isUnc ? 2 : 0;
  const parts: string[] = [];

  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > rootDepth && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!leadingSlash && !isWindowsDrive && !isUnc) {
        parts.push(part);
      }
      continue;
    }
    parts.push(part);
  }

  const joined = parts.join("/");
  if (isWindowsDrive) return parts.length === 1 ? joined + "/" : joined;
  if (isUnc) return `//${joined}`;
  return leadingSlash ? `/${joined}` : joined;
}

/** Windows path spellings share one card and one candidate. Keep the original case for display. */
export function fileReferenceKey(path: string): string {
  const normalized = normalizeLocalPath(path);
  return /^(?:[a-z]:\/|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function isPathInside(candidate: string, root: string): boolean {
  const filePath = fileReferenceKey(candidate).replace(/\/+$/, "");
  const rootPath = fileReferenceKey(root).replace(/\/+$/, "");
  return filePath === rootPath || filePath.startsWith(`${rootPath}/`);
}

/** A path from a POSIX host is not a drive-rooted path on Windows. */
export function isForeignPosixPath(value: string, cwd?: string): boolean {
  if (!cwd || !/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(cwd)) return false;
  const path = /^file:\/\//i.test(value) ? fileUrlToPath(value) : value;
  return !!path && /^\/(?!\/|[a-z]:[\\/])/i.test(path);
}

export function resolveWorkspaceFilePath(
  filePath: string,
  workspaceDirectory?: string,
): string | null {
  const trimmedPath = filePath.trim();
  if (!trimmedPath || isForeignPosixPath(trimmedPath, workspaceDirectory)) return null;
  const usesWindowsPaths = /^[a-zA-Z]:[\\/]/.test(trimmedPath)
    || trimmedPath.startsWith("\\\\")
    || Boolean(workspaceDirectory && (/^[a-zA-Z]:[\\/]/.test(workspaceDirectory) || workspaceDirectory.startsWith("\\\\")));
  const normalizedPath = normalizeFilePathSlashes(usesWindowsPaths
    ? trimmedPath.replace(/\\/g, "/")
    : trimmedPath);
  const isAbsolute = /^[a-zA-Z]:\//.test(normalizedPath)
    || normalizedPath.startsWith("/")
    || normalizedPath.startsWith("//");
  if (isAbsolute) return normalizeLocalPath(normalizedPath);
  if (!workspaceDirectory) return normalizedPath;

  const normalizedWorkspace = normalizeLocalPath(workspaceDirectory).replace(/\/+$/, "");
  const resolvedPath = normalizeLocalPath(`${normalizedWorkspace}/${normalizedPath}`);
  return isPathInside(resolvedPath, workspaceDirectory) ? resolvedPath : null;
}

function looksLikeRelativeFileHref(href: string): boolean {
  if (href.startsWith("#") || href.startsWith("?")) return false;
  if (href.startsWith("./") || href.startsWith("../")) return true;
  if (href.includes("/")) return true;
  return /(^|\/)\.?[^/]+\.[^/.]+$/.test(href);
}

function fileUrlToPath(href: string): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== "file:") return null;
    const pathname = safeDecode(url.pathname);
    if (url.hostname) {
      return `//${url.hostname}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    }
    if (/^\/[a-zA-Z]:\//.test(pathname)) return pathname.slice(1);
    return pathname;
  } catch {
    return null;
  }
}

export function resolveLocalFileHref(
  href: string | undefined,
  baseDir?: string,
  relativeRoot = baseDir,
): string | null {
  if (!href) return null;

  const cleanHref = href.split("#", 1)[0].split("?", 1)[0].trim();
  if (!cleanHref) return null;

  let candidate: string | null = null;
  let candidateKind: "absolute" | "relative" | null = null;
  // URL.pathname is decoded by fileUrlToPath. Decoding it here too would
  // turn an escaped # into a fragment and change literal percent escapes.
  const decodedHref = /^file:\/\//i.test(cleanHref) ? cleanHref : safeDecode(cleanHref);
  const isBackslashUncPath = decodedHref.startsWith("\\\\");
  const normalizedHref = normalizeFilePathSlashes(decodedHref);
  const lowerHref = normalizedHref.toLowerCase();

  if (lowerHref.startsWith("/api/") || lowerHref.startsWith("/_next/")) return null;
  if (!isBackslashUncPath && normalizedHref.startsWith("//")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(normalizedHref) && !lowerHref.startsWith("file:") && !/^[a-zA-Z]:\//.test(normalizedHref)) {
    return null;
  }

  if (lowerHref.startsWith("file:")) {
    candidate = fileUrlToPath(normalizedHref);
    candidateKind = candidate ? "absolute" : null;
  } else if (/^[a-zA-Z]:\//.test(normalizedHref)) {
    candidate = normalizedHref;
    candidateKind = "absolute";
  } else if (normalizedHref.startsWith("/")) {
    candidate = normalizedHref;
    candidateKind = "absolute";
  } else if (baseDir && looksLikeRelativeFileHref(normalizedHref)) {
    candidate = `${normalizeFilePathSlashes(baseDir).replace(/\/+$/, "")}/${normalizedHref}`;
    candidateKind = "relative";
  }

  if (!candidate || isForeignPosixPath(candidate, baseDir)) return null;

  const filePath = stripLineSuffix(normalizeLocalPath(candidate));
  if (candidateKind === "relative" && relativeRoot && !isPathInside(filePath, relativeRoot)) return null;
  return filePath;
}
