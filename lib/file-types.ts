export const TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
export const IMAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const DOCX_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const PPT_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;

export type DocumentPreviewKind = "pdf" | "docx" | "pptx" | "ppt";
export type FileViewerKind = "text" | "image" | "audio" | "document" | "unsupported";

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
  webm: "audio/webm",
};

export const DOCUMENT_EXT_TO_MIME: Record<DocumentPreviewKind, string> = {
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

export function getImageMime(filePath: string): string | null {
  return IMAGE_EXT_TO_MIME[getFileExt(filePath)] ?? null;
}

export function getAudioMime(filePath: string): string | null {
  return AUDIO_EXT_TO_MIME[getFileExt(filePath)] ?? null;
}

export function getDocumentMime(filePath: string): string | null {
  return DOCUMENT_EXT_TO_MIME[getFileExt(filePath) as DocumentPreviewKind] ?? null;
}

export function documentPreviewKind(filePath: string): DocumentPreviewKind | null {
  const ext = getFileExt(filePath);
  if (ext === "pdf" || ext === "docx" || ext === "pptx" || ext === "ppt") return ext;
  return null;
}

export function isImagePath(filePath: string): boolean {
  return getImageMime(filePath) !== null;
}

export function isMarkdownPath(filePath: string): boolean {
  const ext = getFileExt(filePath);
  return ext === "md" || ext === "mdx";
}

export function isAudioPath(filePath: string): boolean {
  return getAudioMime(filePath) !== null;
}

export function isDocumentPreviewPath(filePath: string): boolean {
  return documentPreviewKind(filePath) !== null;
}

/**
 * Select the UI used to open a file. The text viewer still validates the
 * actual bytes as UTF-8 and enforces the 1 MiB limit before it enables the
 * editor; this extension-level routing does not weaken those server checks.
 */
export function getFileViewerKind(filePath: string): FileViewerKind {
  if (isImagePath(filePath)) return "image";
  if (isAudioPath(filePath)) return "audio";
  if (isDocumentPreviewPath(filePath)) return "document";
  if (/^(?:xlsx?|xlsm|doc|odt|ods|odp|zip|7z|rar|exe|dll|msi|bin)$/i.test(getFileExt(filePath))) return "unsupported";
  return "text";
}
