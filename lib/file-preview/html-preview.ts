import { isHtmlPath } from "../file-types";

/** Run inline interactions in an opaque origin with the frame's other sandbox restrictions intact. */
export const HTML_PREVIEW_SANDBOX = "allow-scripts";

export const HTML_PREVIEW_MOBILE_WIDTH = 390;

const HTML_CODE_LANG_RE = /^html?$/i;
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const DOCUMENT_MARKER_RE = /^\s*(?:<!doctype\s+html\b|<(?:html|head|body)[\s>])/i;
const STRUCTURE_TAG_RE = /<(?:div|section|main|article|header|footer|nav|aside|table|form|canvas|svg|h[1-6]|p|ul|ol|button|input|select|dialog)\b/i;
const SECTION_TAG_RE = /<(?:section|main|article)\b/i;
const CLOSING_TAG_RE = /<\/[a-z][a-z0-9-]*\s*>/i;
const ENHANCED_TAG_RE = /<(?:style|script)[\s>]/i;
const RAW_TEXT_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const TITLE_TAG_RE = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
const H1_TAG_RE = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i;
const DIRECTION_CONTROLS_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const RESERVED_FILE_NAME_RE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

const BASIC_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
};

function decodeBasicHtmlEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec?: string, hex?: string, named?: string) => {
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (named) {
      return BASIC_HTML_ENTITIES[named.toLowerCase()] ?? match;
    }
    return match;
  });
}

function cleanExtractedText(raw: string, maxLength = 60): string | null {
  const plain = decodeBasicHtmlEntities(raw.replace(/<[^>]*>/g, " "))
    .replace(DIRECTION_CONTROLS_RE, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return null;
  const characters = Array.from(plain);
  return characters.length > maxLength ? `${characters.slice(0, maxLength - 1).join("").trimEnd()}…` : plain;
}

export function isHtmlCodeLanguage(lang: string): boolean {
  return HTML_CODE_LANG_RE.test(lang.trim());
}

/**
 * Distinguishes renderable HTML artifacts (reports, dashboards, prototypes,
 * widgets) from short inline HTML examples inside technical explanations.
 */
export function isStandaloneHtmlArtifact(code: string): boolean {
  const trimmed = code.replace(COMMENT_RE, "").trim();
  if (!trimmed) return false;
  if (DOCUMENT_MARKER_RE.test(trimmed)) return true;
  const markup = trimmed.replace(RAW_TEXT_RE, "");
  if (!STRUCTURE_TAG_RE.test(markup)) return false;
  if (ENHANCED_TAG_RE.test(trimmed)) return true;
  return SECTION_TAG_RE.test(markup) && markup.split("\n").length >= 5 && CLOSING_TAG_RE.test(markup);
}

export function extractHtmlDocumentTitle(code: string): string | null {
  const markup = code.replace(COMMENT_RE, "").replace(RAW_TEXT_RE, "");
  const titleMatch = TITLE_TAG_RE.exec(markup);
  if (titleMatch) {
    const title = cleanExtractedText(titleMatch[1]);
    if (title) return title;
  }
  const headingMatch = H1_TAG_RE.exec(markup);
  if (headingMatch) {
    const heading = cleanExtractedText(headingMatch[1]);
    if (heading) return heading;
  }
  return null;
}

export function buildInlineHtmlTabId(sourceId: string, offset: number): string {
  return `inline-html:${sourceId}:${offset}`;
}

export function buildHtmlExportFileName(title: string, extension: "html" | "png" | "svg"): string {
  const stem = title
    .replace(DIRECTION_CONTROLS_RE, "")
    .trim()
    .replace(/\.(?:html?|png|svg)$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  const bounded = Array.from(stem).slice(0, 60).join("").replace(/[.-]+$/, "");
  return `${RESERVED_FILE_NAME_RE.test(bounded) ? `preview-${bounded}` : bounded || "preview"}.${extension}`;
}

export function buildHtmlDownloadFileName(title: string): string {
  return buildHtmlExportFileName(title, "html");
}

/**
 * Only HTML files opened from chat links/tool cards (without a specific line
 * target) default to rendered preview; file-explorer opens remain in editor.
 */
export function shouldDefaultChatFileToPreview(filePath: string, line?: number): boolean {
  return !line && isHtmlPath(filePath);
}
