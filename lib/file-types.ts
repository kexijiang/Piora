export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
export const IMAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const DOCX_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const PPT_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
export const XLSX_PREVIEW_MAX_BYTES = 16 * 1024 * 1024;

export type DocumentPreviewKind = "xlsx" | "pdf" | "docx" | "pptx" | "ppt";
export type FileViewerKind = "text" | "image" | "audio" | "video" | "document" | "unsupported";

export const IMAGE_EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

export const AUDIO_EXT_TO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
};

export const VIDEO_EXT_TO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
};

export const DOCUMENT_EXT_TO_MIME: Record<DocumentPreviewKind, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ppt: "application/vnd.ms-powerpoint",
};

function getBaseName(filePath: string): string {
  return filePath.replace(/\\/g, "/").split("/").pop() ?? "";
}

export function getFileExt(filePath: string): string {
  return getBaseName(filePath).toLowerCase().split(".").pop() ?? "";
}

function lookupMime(types: Record<string, string>, filePath: string): string | null {
  const ext = getFileExt(filePath);
  return Object.hasOwn(types, ext) ? types[ext] : null;
}

export function getVideoMime(filePath: string): string | null {
  return lookupMime(VIDEO_EXT_TO_MIME, filePath);
}

export function getImageMime(filePath: string): string | null {
  return lookupMime(IMAGE_EXT_TO_MIME, filePath);
}

export function getAudioMime(filePath: string): string | null {
  return lookupMime(AUDIO_EXT_TO_MIME, filePath);
}

export function getDocumentMime(filePath: string): string | null {
  return lookupMime(DOCUMENT_EXT_TO_MIME, filePath);
}

export function documentPreviewKind(filePath: string): DocumentPreviewKind | null {
  const ext = getFileExt(filePath);
  return Object.hasOwn(DOCUMENT_EXT_TO_MIME, ext) ? ext as DocumentPreviewKind : null;
}

export function isImagePath(filePath: string): boolean {
  return getImageMime(filePath) !== null;
}

export function isMarkdownPath(filePath: string): boolean {
  const ext = getFileExt(filePath);
  return ext === "md" || ext === "mdx";
}

export function isHtmlPath(filePath: string): boolean {
  const ext = getFileExt(filePath);
  return ext === "html" || ext === "htm";
}

export function isAudioPath(filePath: string): boolean {
  return getAudioMime(filePath) !== null;
}

export function isDocumentPreviewPath(filePath: string): boolean {
  return documentPreviewKind(filePath) !== null;
}

const EXECUTABLE_FILE_EXT_RE = /^(?:exe|dll|msi|msp|msu|bat|cmd|com|scr|pif|vbe|jse|wsf|wsh|hta|cpl|reg|lnk|url|website|scf|shs|sct|msc|inf|xll|application|appref-ms|appx(?:bundle)?|msix(?:bundle)?|gadget|bin|app|command|pkg|dmg|deb|rpm|appimage|jar|desktop|apk|hap)$/i;
const SCRIPT_FILE_EXT_RE = /^(?:ps1|ps1xml|psm1|psd1|vbs|js|mjs|cjs|py|pyw|rb|pl|sh|bash|zsh|fish)$/i;
const UNSUPPORTED_FILE_EXT_RE = /^(?:xls|xlsm|xlsb|doc|odt|ods|odp|key|pages|numbers|epub|zip|7z|rar|tar|gz|bz2|xz|mov|mkv|avi|wmv|flv|psd|ai|iso)$/i;

function getLaunchFileExt(filePath: string): string {
  // Check the base file even when Windows strips trailing dots/spaces or a stream name is present.
  return getFileExt(getBaseName(filePath).split(":", 1)[0].replace(/[. ]+$/, ""));
}

/**
 * Executable or OS-script formats must never be launched automatically via the
 * system shell; callers should reveal them in the file manager instead.
 */
export function isExecutableFilePath(filePath: string): boolean {
  const extension = getLaunchFileExt(filePath);
  return EXECUTABLE_FILE_EXT_RE.test(extension) || SCRIPT_FILE_EXT_RE.test(extension);
}

/**
 * Whether a file may be handed off to the OS default application
 * (equivalent to double-clicking a non-executable document or archive).
 */
export function canOpenWithSystemDefaultApp(filePath: string): boolean {
  return !getBaseName(filePath).includes(":") && !isExecutableFilePath(filePath);
}

/**
 * Select the UI used to open a file. The text viewer still validates the
 * actual bytes as UTF-8 and enforces the 1 MiB limit before it enables the
 * editor; this extension-level routing does not weaken those server checks.
 */
export function getFileViewerKind(filePath: string): FileViewerKind {
  if (isImagePath(filePath)) return "image";
  if (getVideoMime(filePath)) return "video";
  if (isAudioPath(filePath)) return "audio";
  if (isDocumentPreviewPath(filePath)) return "document";
  if (EXECUTABLE_FILE_EXT_RE.test(getLaunchFileExt(filePath)) || UNSUPPORTED_FILE_EXT_RE.test(getFileExt(filePath))) return "unsupported";
  return "text";
}

export type FileAccess = "workspace" | "reference" | "denied";

export function delimitedFormat(filePath: string) {
  const ext = getFileExt(filePath);
  return ext === "csv" || ext === "tsv" ? ext : null;
}

/** UI hints only. Each read and each native action must still authorize the current real path. */
export function fileCapabilities(filePath: string, access: FileAccess = "workspace") {
  const viewer = getFileViewerKind(filePath);
  const table = delimitedFormat(filePath);
  const media = getVideoMime(filePath) ?? getAudioMime(filePath);
  const mime = media ?? getImageMime(filePath) ?? getDocumentMime(filePath)
    ?? (table === "csv" ? "text/csv" : table === "tsv" ? "text/tab-separated-values" : null);
  const previewKind = documentPreviewKind(filePath) ?? table
    ?? (viewer === "unsupported" || viewer === "text" ? null : viewer);
  const safe = canOpenWithSystemDefaultApp(filePath);
  const readable = access !== "denied";
  return {
    viewer, previewKind, mime,
    canPreview: readable && viewer !== "unsupported",
    canSystemOpen: access === "workspace" && safe,
    canReveal: access === "workspace",
    canDownload: readable && (safe || viewer !== "unsupported"),
  };
}
