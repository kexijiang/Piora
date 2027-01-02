import { resolveLocalFileHref, resolveWorkspaceFilePath } from "./file-links";
import { AUDIO_EXT_TO_MIME, VIDEO_EXT_TO_MIME, DOCUMENT_EXT_TO_MIME, IMAGE_EXT_TO_MIME, isImagePath } from "./file-types";

export interface FileReference { path: string; line?: number; column?: number }
export type OpenFileReference = (filePath: string, options?: { sourceSessionId?: string | null; preferBuiltIn?: boolean; modeHint?: "diff" | "preview" }) => void;
export const FILE_REFERENCE_HREF = "#piora-file=";
export const FILE_REFERENCE_INSTRUCTIONS = "When linking local files in replies, put the full workspace-relative path (or absolute path for files outside the workspace) and optional :line:column in the Markdown link target, and keep the visible link label concise (for example `[name.ts](path/to/name.ts:12)`).";

function isPathTemplate(value: string): boolean {
  return /[<>{}*?]|%(?:3c|3e|7b|7d|2a|3f)/i.test(value);
}

function isTemplateDestination(url: string) {
  if (/^(?:\/\/|\/(?:api|_next)\/|#|\?)/.test(url)) return false;
  if (/^[a-z][\w+.-]*:/i.test(url) && !/^(?:file:\/\/|[a-z]:[\\/])/i.test(url)) return false;
  return isPathTemplate(url) && /\.[a-z0-9]+(?::\d+)*$/i.test(url);
}

/** Location suffixes are metadata; a Windows drive colon belongs to the path. */
export function parseFileReference(value: string): FileReference | null {
  if (isPathTemplate(value)) return null;
  if (/[\x00-\x1f]/.test(value)) return null;
  let path = value.trim();
  if (!path || /[\x00-\x1f]/.test(path)) return null;
  if (/^\/(?:api|_next)\//.test(path)) return null;
  const suffix = /(?::([1-9]\d*)(?::([1-9]\d*))?|#L([1-9]\d*)(?:C([1-9]\d*))?)$/.exec(path);
  const line = suffix ? Number(suffix[1] ?? suffix[3]) : undefined;
  const column = suffix?.[2] || suffix?.[4] ? Number(suffix[2] ?? suffix[4]) : undefined;
  if (line !== undefined && (!Number.isSafeInteger(line) || line > 2147483647) || column !== undefined && (!Number.isSafeInteger(column) || column > 2147483647)) return null;
  if (suffix) path = path.slice(0, suffix.index);
  if ((/^[a-z][\w+.-]*:/i.test(path) || path.includes("://")) && !/^[a-z]:[\\/]/i.test(path) && !/^file:\/\//i.test(path)) return null;
  if (/[?#]/.test(path) || path.startsWith("//") || path.includes("@") && !/[\\/]/.test(path)) return null;
  const filename = path.replaceAll("\\", "/").split("/").pop() ?? "";
  if (!/\.(?:[a-z][\w+-]{0,12}|7z)$/i.test(filename) && !/^(?:Dockerfile|Makefile|CMakeLists\.txt|\.gitignore|\.env)$/i.test(filename)) return null;
  return { path, ...(line ? { line } : {}), ...(column ? { column } : {}) };
}

export function formatFileReference({ path, line, column }: FileReference): string {
  return `${path}${line ? `:${line}${column ? `:${column}` : ""}` : ""}`;
}

export function resolveFileReferenceTarget(value: string, cwd?: string): { filePath: string; line?: number; column?: number } | null {
  if (isPathTemplate(value)) return null;
  const reference = parseFileReference(value)
    ?? (value.startsWith("//") ? parseFileReference("\\\\" + value.slice(2).replaceAll("/", "\\")) : null)
    ?? { path: value };
  if (!cwd && !/^(?:[a-z]:[\\/]|[\\/]|file:\/\/)/i.test(reference.path)) return null;
  if (/^[a-z][\w+.-]*:/i.test(reference.path) && !/^[a-z]:[\\/]/i.test(reference.path) && !/^file:\/\//i.test(reference.path)) return null;
  const filePath = /^file:\/\//i.test(reference.path) ? resolveLocalFileHref(reference.path, cwd) : resolveWorkspaceFilePath(reference.path, cwd);
  return filePath ? { filePath, ...(reference.line ? { line: reference.line } : {}), ...(reference.column ? { column: reference.column } : {}) } : null;
}

const deliverableExtensions = new Set([
  ...Object.keys(DOCUMENT_EXT_TO_MIME), ...Object.keys(IMAGE_EXT_TO_MIME), ...Object.keys(AUDIO_EXT_TO_MIME), ...Object.keys(VIDEO_EXT_TO_MIME),
  "md", "mdx", "markdown", "htm", "html", "txt", "rtf", "csv", "tsv", "epub",
  "doc", "xls", "xlsm", "xlsb", "odt", "ods", "odp", "pages", "numbers", "key",
  "psd", "ai", "mov", "mkv", "avi", "wmv", "flv",
  "zip", "7z", "rar", "tar", "gz", "bz2", "xz",
]);

/** Classify a local path without a line/column suffix, independently of preview support. */
export function isDeliverableFilePath(filePath: string): boolean {
  const name = filePath.slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && !isPathTemplate(filePath) && !name.includes(":") && deliverableExtensions.has(name.slice(dot + 1).toLowerCase());
}

const processDirSegments = new Set([
  ".verification",
  "tmp",
  "temp",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".next",
  ".cache",
  "node_modules",
]);

const processFilePatterns = [
  /\.tmp$/i,
  /\.temp$/i,
  /\.bak$/i,
  /\.part$/i,
  /\.partial$/i,
  /\.crdownload$/i,
  /\.swp$/i,
  /\.log$/i,
];

/** Identify intermediate/process files that should stay as inline links rather than artifact cards. */
export function isProcessFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const name = segments.pop() ?? "";
  if (!name) return false;
  if (segments.some(segment => processDirSegments.has(segment))) return true;
  if (/\/appdata\/local\/temp(?:\/|$)/.test(normalized)) return true;
  return processFilePatterns.some(pattern => pattern.test(name));
}

const bareSourceFile = /\.(?:[cm]?[jt]sx?|ets|vue|svelte|rs|go|py|java|kt|swift|[ch](?:pp|xx)?|cs|jsonc?|ya?ml|toml|sql|xml|sh|ps1|gradle|proto|properties)$/i;
export function looksLikeFileReference(value: string): boolean {
  const reference = parseFileReference(value);
  if (!reference || /^www\./i.test(reference.path)) return false;
  return Boolean(reference.line || /[\\/]/.test(reference.path) || bareSourceFile.test(reference.path) || isDeliverableFilePath(reference.path));
}

type Node = { type: string; value?: string; url?: string; title?: string; alt?: string; lang?: string | null; children?: Node[]; data?: { hProperties: Record<string, string> } };
// Windows absolute paths can contain spaces. Keep a parenthesized filename
// suffix such as " (2)" but leave punctuation around a whole reference out.
// A dot followed by another filename segment is not sentence punctuation.
const token = /(?:[a-z]:[\\/][^\r\n<>\[\]{}()"'`，。！？；：、“”‘’（）【】《》「」]+?|[^\s<>\[\]{}()"'`，。！？；：、“”‘’（）【】《》「」,;]+?)(?:\([^()\r\n]+\)|（[^（）\r\n]+）)?\.(?:[a-z][\w+-]{0,12}|7z)(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*(?:C[1-9]\d*)?)?(?!\.[\w+-])(?=$|[\s<>\[\]{}()"'`，。！？；：、“”‘’（）【】《》「」,.!;])/gi;
const link = (value: string, child: Node): Node => ({
  type: "link", url: FILE_REFERENCE_HREF + encodeURIComponent(value), title: value, children: [child],
  data: { hProperties: { dataPioraMention: "true" } },
});

/** Link prose and inline-code references, preserving code examples and existing links. */
export function remarkFileReferences() {
  return (tree: Node) => {
    const walk = (parent: Node) => {
      if (!parent.children || ["link", "linkReference", "image", "definition", "html"].includes(parent.type)) return;
      parent.children = parent.children.flatMap((node): Node[] => {
        const value = node.value ?? "";
        // A rejected explicit Markdown link must not fall through to generic
        // local navigation or issue an image request for a placeholder.
        if (node.url && isTemplateDestination(node.url)) {
          if (node.type === "definition") return [];
          if (node.type === "link") return node.children ?? [];
          if (node.type === "image") return [{ type: "text", value: node.alt || node.url }];
        }
        if ((node.type === "link" || node.type === "image") && node.url) {
          let target = node.url;
          try {
            // Keep URL delimiters and literal percent escapes intact until the
            // href resolver has separated the filename from any fragment.
            const decoded = decodeURIComponent(target);
            if (!/^file:\/\//i.test(target) && !/[%?#]/.test(decoded)) target = decoded;
          } catch { /* Keep malformed escapes literal. */ }
          if (parseFileReference(target) && (node.type === "link" || isImagePath(target))) {
            node.url = FILE_REFERENCE_HREF + encodeURIComponent(target);
            node.title ??= target;
          }
          return [node];
        }
        if (node.type === "inlineCode" && looksLikeFileReference(value)) return [link(value, node)];
        if (node.type === "code" && (!node.lang || /^(?:text|plaintext)$/.test(node.lang))) {
          const lines = value.split(/\r?\n/);
          if (lines.length && lines.every(line => looksLikeFileReference(line))) return [{ type: "paragraph", children: lines.flatMap((line, index) => [...(index ? [{ type: "break" }] : []), link(line, { type: "inlineCode", value: line })]) }];
        }
        if (node.type !== "text") { walk(node); return [node]; }
        if (!value.includes(".")) return [node];
        const result: Node[] = []; let at = 0;
        for (const match of value.matchAll(token)) {
          // Do not link just the suffix following a template placeholder.
          if (match.index && /[>}]/.test(value[match.index - 1])) continue;
          // A bare .ai name in prose is often a domain. Explicit links and paths are unambiguous.
          if (/^[^\\/]+\.ai$/i.test(match[0])) continue;
          if (!looksLikeFileReference(match[0])) continue;
          if (match.index > at) result.push({ type: "text", value: value.slice(at, match.index) });
          result.push(link(match[0], { type: "text", value: match[0] })); at = match.index + match[0].length;
        }
        if (!result.length) return [node];
        if (at < value.length) result.push({ type: "text", value: value.slice(at) });
        return result;
      });
    };
    walk(tree);
  };
}
