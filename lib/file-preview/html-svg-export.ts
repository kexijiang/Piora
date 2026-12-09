export type HtmlExportFormat = "png" | "svg";
export type HtmlSvgExportKind = "native-svg" | "foreign-object";
export type HtmlSvgExportWarning = "foreign-object" | "js-animation-omitted" | "canvas-rasterized"
  | "canvas-omitted" | "svg-assets-omitted";

export const HTML_EXPORT_MAX_BYTES = 1024 * 1024;
// JSON escaping can expand each byte of valid HTML to six bytes ("\uNNNN").
export const HTML_EXPORT_MAX_REQUEST_BYTES = HTML_EXPORT_MAX_BYTES * 6 + 1024;
export const HTML_EXPORT_MIN_WIDTH = 320;
export const HTML_EXPORT_MAX_WIDTH = 1600;
export const HTML_EXPORT_DEFAULT_WIDTH = 1120;
export const HTML_EXPORT_MAX_HEIGHT = 12_000;
export const HTML_EXPORT_RETINA_HEIGHT_LIMIT = 6_000;

export interface LiveSvgSnapshot {
  kind: HtmlSvgExportKind;
  width: number;
  height: number;
  svg: string;
  warnings: HtmlSvgExportWarning[];
}

export function clampHtmlExportWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return HTML_EXPORT_DEFAULT_WIDTH;
  return Math.max(HTML_EXPORT_MIN_WIDTH, Math.min(HTML_EXPORT_MAX_WIDTH, Math.round(value)));
}

export function clampHtmlExportScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 2;
  return value <= 1 ? 1 : 2;
}

export function parseSvgWarningsHeader(raw: string | null): HtmlSvgExportWarning[] {
  const allowed = new Set<HtmlSvgExportWarning>(["foreign-object", "js-animation-omitted", "canvas-rasterized", "canvas-omitted", "svg-assets-omitted"]);
  return (raw ?? "").split(",").map((entry) => entry.trim() as HtmlSvgExportWarning).filter((entry) => allowed.has(entry));
}
