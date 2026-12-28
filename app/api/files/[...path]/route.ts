import { NextRequest, NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import {
  getAllowedFileRoots,
  isExistingFilePathAllowed,
  isFilePathAllowed,
  isWindowsAbsolutePath,
  normalizeSlashes,
} from "@/lib/file-access";
import { directoryForReaddir } from "@/lib/read-runtime/directory-path.mjs";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  PPT_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  fileCapabilities,
  getFileExt,
} from "@/lib/file-types";
import { previewWorkbook, WorkbookError } from "@/lib/file-preview/xlsx-parser";
import { readHtmlAsset } from "@/lib/file-preview/html-asset";
import { parsePresentationPreview, PresentationTooLargeError } from "@/lib/file-preview/pptx-parser";
import { canOpenResolvedFileWithSystemApp } from "@/lib/file-preview/system-open-file";
import { resolveDirentIsDirectory } from "@/lib/file-dirent";
import { isFilePathReferencedBySession } from "@/lib/session-file-references";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  inspectUploadTargets,
  parseUploadConflictStrategy,
  validateUploadFileNames,
} from "@/lib/file-upload";
import { parseFormDataWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import {
  InvalidJsonBodyError,
  JsonBodyTooLargeError,
  parseJsonWithinLimit,
} from "@/lib/bounded-json";
import {
  TEXT_EDIT_MAX_REQUEST_BYTES,
  TextFileEditError,
  readTextFileSnapshot,
  resolveWritableTextFilePath,
  saveTextFileAtomic,
} from "@/lib/file-editor";

const IGNORED_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store", ".git",
]);

const IGNORED_SUFFIXES = [".pyc"];

const FILE_REQUEST_TYPES = ["list", "read", "download", "meta", "preview", "watch"] as const;
type FileRequestType = typeof FILE_REQUEST_TYPES[number];
const FILE_REQUEST_TYPE_SET = new Set<string>(FILE_REQUEST_TYPES);
const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
// Multipart boundaries and headers are not file bytes, but must be bounded too.
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 1024 * 1024;

const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript", tsx: "typescript", ets: "arkts", js: "javascript", jsx: "javascript",
  mjs: "javascript", cjs: "javascript", py: "python", rb: "ruby",
  go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
  c: "c", cpp: "cpp", h: "c", hpp: "cpp", cs: "csharp",
  html: "html", htm: "html", css: "css", scss: "css", less: "css",
  json: "json", json5: "json5", jsonl: "json", yaml: "yaml", yml: "yaml",
  toml: "toml", xml: "xml", hml: "hml", md: "markdown", mdx: "markdown",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  sql: "sql", graphql: "graphql", gql: "graphql",
  dockerfile: "dockerfile", tf: "hcl", hcl: "hcl",
  env: "bash", gitignore: "bash", txt: "text",
  xlsx: "spreadsheet", csv: "csv", tsv: "tsv",
  pdf: "pdf", docx: "word", ppt: "powerpoint", pptx: "powerpoint",
};

function getLanguage(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  // Special full-name matches
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  const ext = base.split(".").pop() ?? "";
  return EXT_TO_LANGUAGE[ext] ?? "text";
}

function filePathFromSegments(segments: string[]): string {
  const joined = segments.join("/");
  // The API encoder drops empty segments, including the trailing slash in T:/.
  if (process.platform === "win32" && /^[a-z]:$/i.test(joined)) return joined + "/";
  const slashJoined = normalizeSlashes(joined);
  if (isWindowsAbsolutePath(slashJoined)) return slashJoined;
  return "/" + joined.replace(/^\/+/, "");
}

function parseFileRequestType(value: string): FileRequestType | null {
  return FILE_REQUEST_TYPE_SET.has(value) ? (value as FileRequestType) : null;
}

async function getUploadDirectory(segments: string[]): Promise<
  { directory: string } | { response: NextResponse }
> {
  const directory = filePathFromSegments(segments);
  const allowedRoots = await getAllowedFileRoots();
  if (!isFilePathAllowed(directory, allowedRoots)) {
    return { response: NextResponse.json({ error: "Access denied" }, { status: 403 }) };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(directory);
  } catch {
    return { response: NextResponse.json({ error: "Upload directory not found" }, { status: 404 }) };
  }
  if (!stat.isDirectory()) {
    return { response: NextResponse.json({ error: "Upload target is not a directory" }, { status: 400 }) };
  }

  // A browsable directory can be a symlink. Resolve both sides before writes
  // so a symlink inside an allowed root cannot redirect uploads outside it.
  const realDirectory = fs.realpathSync(directory);
  const realRoots = new Set<string>();
  for (const root of allowedRoots) {
    try {
      realRoots.add(fs.realpathSync(root));
    } catch {
      // Ignore stale session roots that no longer exist.
    }
  }
  if (!isFilePathAllowed(realDirectory, realRoots)) {
    return { response: NextResponse.json({ error: "Access denied" }, { status: 403 }) };
  }

  return { directory: realDirectory };
}

function parseUploadFileNames(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value;
}

function fileEditErrorResponse(error: TextFileEditError): NextResponse {
  return NextResponse.json(
    { error: error.message, code: error.code },
    { status: error.status },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  try {
    const { path: segments } = await params;
    const uploadDirectory = await getUploadDirectory(segments);
    if ("response" in uploadDirectory) return uploadDirectory.response;
    const { directory } = uploadDirectory;
    const type = request.nextUrl.searchParams.get("type") ?? "upload";

    if (type === "upload-check") {
      const body = await request.json().catch(() => null) as { fileNames?: unknown } | null;
      const fileNames = parseUploadFileNames(body?.fileNames);
      if (!fileNames) {
        return NextResponse.json({ error: "fileNames must be an array of strings" }, { status: 400 });
      }
      const validationError = validateUploadFileNames(fileNames);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
      return NextResponse.json(inspectUploadTargets(directory, fileNames));
    }

    if (type !== "upload") {
      return NextResponse.json({ error: "Invalid upload request type" }, { status: 400 });
    }

    const strategy = parseUploadConflictStrategy(request.nextUrl.searchParams.get("conflict"));
    if (!strategy) {
      return NextResponse.json({ error: "Invalid conflict strategy" }, { status: 400 });
    }

    let formData: FormData;
    try {
      formData = await parseFormDataWithinLimit(request, MAX_UPLOAD_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
      }
      throw error;
    }
    const files = formData.getAll("files").filter((entry): entry is File => typeof entry !== "string");
    if (files.some((file) => file.size > MAX_UPLOAD_FILE_BYTES)) {
      return NextResponse.json({ error: "Each upload must be 25MB or smaller" }, { status: 413 });
    }
    if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) {
      return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
    }
    const fileNames = files.map((file) => file.name);
    const validationError = validateUploadFileNames(fileNames);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const inspection = inspectUploadTargets(directory, fileNames);
    if (strategy === "error" && inspection.conflicts.length > 0) {
      return NextResponse.json({
        error: "One or more files already exist",
        conflicts: inspection.conflicts,
        nonReplaceable: inspection.nonReplaceable,
      }, { status: 409 });
    }

    const conflictSet = new Set(inspection.conflicts);
    const nonReplaceableSet = new Set(inspection.nonReplaceable);
    const uploaded: string[] = [];
    const skipped: string[] = [];
    const errors: Array<{ name: string; error: string }> = [];

    for (const file of files) {
      const destination = path.join(directory, file.name);
      if (conflictSet.has(file.name) && strategy === "skip") {
        skipped.push(file.name);
        continue;
      }
      if (conflictSet.has(file.name) && nonReplaceableSet.has(file.name)) {
        errors.push({ name: file.name, error: "Cannot replace a directory or symbolic link" });
        continue;
      }

      let bytes: Buffer;
      try {
        bytes = Buffer.from(await file.arrayBuffer());
      } catch (error) {
        errors.push({ name: file.name, error: error instanceof Error ? error.message : String(error) });
        continue;
      }

      if (conflictSet.has(file.name)) {
        try {
          fs.unlinkSync(destination);
        } catch (error) {
          errors.push({ name: file.name, error: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }

      try {
        fs.writeFileSync(destination, bytes, { flag: "wx" });
        uploaded.push(file.name);
      } catch (error) {
        errors.push({ name: file.name, error: error instanceof Error ? error.message : String(error) });
      }
    }

    return NextResponse.json(
      { uploaded, skipped, errors },
      { status: errors.length > 0 ? 207 : 200 },
    );
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await parseJsonWithinLimit(request, TEXT_EDIT_MAX_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof JsonBodyTooLargeError) {
      return NextResponse.json(
        { error: "Edit request is too large", code: "FILE_TOO_LARGE" },
        { status: 413 },
      );
    }
    if (error instanceof InvalidJsonBodyError) {
      return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
    }
    throw error;
  }

  if (!isRecord(body) || typeof body.content !== "string") {
    return NextResponse.json({ error: "content must be a string" }, { status: 400 });
  }
  if (typeof body.expectedVersion !== "string" || !/^[a-f0-9]{64}$/i.test(body.expectedVersion)) {
    return NextResponse.json(
      { error: "expectedVersion must be a SHA-256 version" },
      { status: 400 },
    );
  }
  if (body.force !== undefined && typeof body.force !== "boolean") {
    return NextResponse.json({ error: "force must be a boolean" }, { status: 400 });
  }

  try {
    const { path: segments } = await params;
    const requestedPath = filePathFromSegments(segments);
    const allowedRoots = await getAllowedFileRoots();
    // Deliberately do not consult session file references here: they are a
    // viewer-only exception and must never grant filesystem write access.
    const filePath = resolveWritableTextFilePath(requestedPath, allowedRoots);
    const result = await saveTextFileAtomic(
      filePath,
      body.content,
      body.expectedVersion,
      body.force ?? false,
    );

    if (result.status === "conflict") {
      return NextResponse.json({
        error: "File changed on disk",
        code: "FILE_CONFLICT",
        currentVersion: result.current.version,
        mtime: result.current.mtime,
        size: result.current.size,
      }, { status: 409 });
    }

    return NextResponse.json({
      ...result.snapshot,
      access: "workspace",
      language: getLanguage(filePath),
    }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof TextFileEditError) return fileEditErrorResponse(error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}

function createFileBodyStream(filePath: string, signal: AbortSignal, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const fileStream = fs.createReadStream(filePath, { ...range, signal });
  let closed = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      fileStream.on("data", (chunk: Buffer) => {
        if (closed) return;
        try {
          controller.enqueue(new Uint8Array(chunk));
          if ((controller.desiredSize ?? 0) <= 0) fileStream.pause();
        } catch {
          closed = true;
          fileStream.destroy();
        }
      });
      fileStream.once("end", () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // The browser may cancel media probes before the file stream ends.
        }
      });
      fileStream.once("error", (error) => {
        if (closed) return;
        closed = true;
        try {
          controller.error(error);
        } catch {
          // The response was already abandoned by the client.
        }
      });
    },
    pull() {
      if (!closed) fileStream.resume();
    },
    cancel() {
      closed = true;
      fileStream.destroy();
    },
  });
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function getContentDisposition(filePath: string, asDownload = false): string {
  const disposition = asDownload ? "attachment" : "inline";
  const fileName = path.basename(filePath);
  const fallback = fileName.replace(/[^\x20-\x7E]|["\\;\r\n]/g, "_") || "download";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

function streamFile(filePath: string, stat: fs.Stats, contentType: string, request: NextRequest, asDownload = false): Response {
  const rangeHeader = request.headers.get("range");
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Content-Disposition": getContentDisposition(filePath, asDownload),
  };

  if (!rangeHeader) {
    return new Response(createFileBodyStream(filePath, request.signal), {
      headers: {
        ...headers,
        "Content-Length": String(stat.size),
      },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match || (!match[1] && !match[2])) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : stat.size - 1;
  if (!match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(stat.size - suffixLength, 0);
    end = stat.size - 1;
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= stat.size) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  end = Math.min(end, stat.size - 1);
  const chunkSize = end - start + 1;
  return new Response(createFileBodyStream(filePath, request.signal, { start, end }), {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(chunkSize),
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapDocxPreviewHtml(bodyHtml: string, fileName: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; }
  html, body { margin: 0; min-height: 100%; background: #eef1f5; color: #171717; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 28px; }
  main {
    box-sizing: border-box;
    max-width: 840px;
    min-height: calc(100vh - 56px);
    margin: 0 auto;
    padding: 56px 64px;
    background: #fff;
    box-shadow: 0 8px 28px rgba(15, 23, 42, 0.14);
  }
  .file-title {
    margin: 0 0 28px;
    padding-bottom: 10px;
    border-bottom: 1px solid #e5e7eb;
    color: #6b7280;
    font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    word-break: break-word;
  }
  h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 0.45em; color: #111827; }
  p { margin: 0.65em 0; line-height: 1.7; }
  table { border-collapse: collapse; max-width: 100%; margin: 1em 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 9px; vertical-align: top; }
  img { max-width: 100%; height: auto; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: #2563eb; }
  @media (max-width: 720px) {
    body { padding: 0; background: #fff; }
    main { min-height: 100vh; padding: 28px 22px; box-shadow: none; }
  }
</style>
</head>
<body>
<main>
<div class="file-title">${escapeHtml(fileName)}</div>
${bodyHtml}
</main>
</body>
</html>`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: segments } = await params;
    const filePath = filePathFromSegments(segments);
    const rawType = request.nextUrl.searchParams.get("type") ?? "list";
    const type = parseFileRequestType(rawType);
    if (!type) {
      return NextResponse.json({ error: "Invalid file request type" }, { status: 400 });
    }
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    const forReveal = type === "meta" && request.nextUrl.searchParams.get("reveal") === "1";
    const forSystemOpen = type === "meta" && request.nextUrl.searchParams.get("systemOpen") === "1";
    const forDesktop = forReveal || forSystemOpen;
    const workspaceDenied = () => NextResponse.json({ error: "Access denied", code: "FILE_OUTSIDE_WORKSPACE" }, { status: 403 });

    const allowedRoots = await getAllowedFileRoots();
    const allowedByRoot = isFilePathAllowed(filePath, allowedRoots);
    const allowedBySessionReference =
      !allowedByRoot &&
      type !== "list" &&
      !forSystemOpen &&
      await isFilePathReferencedBySession(filePath, sessionId);
    if (!allowedByRoot && !allowedBySessionReference) return workspaceDenied();

    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Check a local drive only after authorization. An absent mount must
      // not trigger recovery to an unrelated file on another volume.
      if (code === "ENODEV" || code === "ENXIO" ||
        (process.platform === "win32" && /^[a-z]:[\\/]/i.test(filePath) && (code === "ENOENT" || code === "UNKNOWN") &&
          !fs.existsSync(path.win32.parse(filePath).root))) {
        return NextResponse.json({ error: "Drive unavailable", code: "FILE_DRIVE_UNAVAILABLE" }, { status: 503 });
      }
      if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json({ error: "File not found", code: "FILE_NOT_FOUND" }, { status: 404 });
      if (code === "EACCES" || code === "EPERM") return NextResponse.json({ error: "File access denied", code: "FILE_ACCESS_DENIED" }, { status: 403 });
      return NextResponse.json({ error: "Unable to inspect file", code: "FILE_STAT_FAILED" }, { status: 500 });
    }

    if (!forDesktop && !allowedBySessionReference && !isExistingFilePathAllowed(filePath, allowedRoots)) {
      return workspaceDenied();
    }
    const access = allowedBySessionReference ? "reference" : "workspace";
    const { viewer, previewKind, mime } = fileCapabilities(filePath, access);

    if (type === "read") {
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const asset = request.nextUrl.searchParams.get("htmlAsset");
      if (asset !== null) {
        // A session reference grants access to a single file, never its siblings.
        if (!allowedByRoot || !isExistingFilePathAllowed(path.dirname(filePath), allowedRoots)) return workspaceDenied();
        return readHtmlAsset(filePath, asset);
      }
      if (viewer === "image" && stat.size > IMAGE_PREVIEW_MAX_BYTES) {
        return NextResponse.json({ error: "Image too large (>10MB)", code: "PREVIEW_TOO_LARGE" }, { status: 413 });
      }
      if (mime && viewer !== "text") {
        return streamFile(filePath, stat, mime, request);
      }
      if (stat.size > TEXT_PREVIEW_MAX_BYTES) {
        return NextResponse.json({ error: "File too large for preview (>1MB)", code: "PREVIEW_TOO_LARGE" }, { status: 413 });
      }
      const snapshot = readTextFileSnapshot(filePath);
      const language = getLanguage(filePath);
      return NextResponse.json({ ...snapshot, language, access }, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    if (type === "download") {
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      return streamFile(filePath, stat, mime ?? "application/octet-stream", request, true);
    }

    if (type === "meta") {
      if (!stat.isFile() && !(forReveal && stat.isDirectory())) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      if (forDesktop) {
        const realPath = fs.realpathSync(filePath);
        if (allowedBySessionReference) {
          // A reference can select this exact file, never open a directory or follow a redirected path.
          if (!forReveal || !stat.isFile() || path.relative(filePath, realPath) !== "") return workspaceDenied();
        } else if (!isExistingFilePathAllowed(realPath, allowedRoots)) {
          return workspaceDenied();
        }
        if (forReveal) {
          return NextResponse.json({ revealPath: normalizeSlashes(realPath) }, { headers: { "Cache-Control": "no-store" } });
        }
        const systemOpenPath = canOpenResolvedFileWithSystemApp(filePath, realPath) ? normalizeSlashes(realPath) : null;
        return NextResponse.json({ systemOpenPath }, { headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json({
        size: stat.size, language: getLanguage(filePath), access, viewer, previewKind,
        mime: mime ?? (viewer === "text" ? "text/plain" : "application/octet-stream"),
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (type === "preview") {
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const ext = getFileExt(filePath);
      if (previewKind === "xlsx") {
        const preview = await previewWorkbook(filePath, request.nextUrl.searchParams.get("sheet"), request.signal);
        return NextResponse.json({ ...preview, access }, {
          headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
        });
      }
      if (ext === "pptx" || ext === "ppt") {
        if (stat.size > PPT_PREVIEW_MAX_BYTES) {
          return NextResponse.json({ error: "Presentation too large for preview (>50MB)" }, { status: 413 });
        }
        try {
          const preview = await parsePresentationPreview(filePath);
          return NextResponse.json(preview, {
            headers: {
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch (error) {
          return NextResponse.json(
            { error: error instanceof Error ? error.message : String(error) },
            { status: error instanceof PresentationTooLargeError ? 413 : 422 },
          );
        }
      }
      if (ext !== "docx") {
        return NextResponse.json({ error: "Preview not available for this file type", code: "PREVIEW_UNSUPPORTED" }, { status: 400 });
      }
      if (stat.size > DOCX_PREVIEW_MAX_BYTES) {
        return NextResponse.json({ error: "DOCX too large for preview (>10MB)" }, { status: 413 });
      }

      const mammoth = await import("mammoth");
      const result = await mammoth.convertToHtml(
        { path: filePath },
        {
          externalFileAccess: false,
          convertImage: mammoth.images.dataUri,
        }
      );
      const html = wrapDocxPreviewHtml(result.value, path.basename(filePath));
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (type === "watch") {
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      let watcher: fs.FSWatcher | null = null;
      let lastMtimeMs = stat.mtimeMs;
      let lastSize = stat.size;
      const stream = new ReadableStream({
        start(controller) {
          const send = (eventName: string, data: Record<string, unknown>) => {
            const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
            try {
              controller.enqueue(new TextEncoder().encode(payload));
            } catch {
              // client disconnected
            }
          };
          // Send initial ping so client knows connection is live
          send("connected", { filePath });
          try {
            watcher = fs.watch(filePath, () => {
              try {
                const s = fs.statSync(filePath);
                // Some platforms emit watch events for file reads/attribute
                // access. Ignore those or the client's refresh read loops.
                if (s.mtimeMs === lastMtimeMs && s.size === lastSize) return;
                lastMtimeMs = s.mtimeMs;
                lastSize = s.size;
                send("change", { mtime: s.mtime.toISOString(), size: s.size });
              } catch {
                send("change", { mtime: new Date().toISOString(), size: 0 });
              }
            });
            watcher.on("error", () => {
              try { controller.close(); } catch { /* ignore */ }
            });
          } catch {
            send("error", { message: "Failed to watch file" });
            controller.close();
          }
        },
        cancel() {
          try { watcher?.close(); } catch { /* ignore */ }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // type === "list"
    if (!stat.isDirectory()) {
      return NextResponse.json({ error: "Not a directory" }, { status: 400 });
    }

    // Avoid per-entry stat calls for normal files and directories. Symlinks and
    // filesystems without directory type information use the stat fallback.
    const dirents = fs.readdirSync(directoryForReaddir(filePath), { withFileTypes: true });
    const entries = dirents
      .filter((d) => !IGNORED_NAMES.has(d.name) && !IGNORED_SUFFIXES.some((s) => d.name.endsWith(s)))
      .flatMap((d) => {
        const isDir = resolveDirentIsDirectory(d, path.join(filePath, d.name));
        return isDir === null
          ? []
          : [{ name: d.name, isDir, size: 0, modified: "" }];
      })
      .sort((a, b) => {
        // Dirs first, then files, both alphabetically
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    return NextResponse.json({ entries, path: filePath });
  } catch (error) {
    if (error instanceof WorkbookError) {
      const status = { PREVIEW_TOO_LARGE: 413, PREVIEW_CORRUPT: 422, PREVIEW_UNSUPPORTED: 415, INVALID_SHEET: 400 };
      return NextResponse.json({ error: error.message, code: error.code }, { status: status[error.code] });
    }
    if (error instanceof TextFileEditError) return fileEditErrorResponse(error);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      return NextResponse.json({ error: "File access denied", code: "FILE_ACCESS_DENIED" }, { status: 403 });
    }
    if (code === "ENOENT" || code === "ENOTDIR") {
      return NextResponse.json({ error: "File not found", code: "FILE_NOT_FOUND" }, { status: 404 });
    }
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return NextResponse.json({ error: "Unable to read file", code: "FILE_READ_FAILED" }, { status: 500 });
  }
}
