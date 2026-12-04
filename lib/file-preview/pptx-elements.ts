import { attr, child, children, descendants, textContent, type XmlNode } from "./xml";
import {
  readPercentage,
  resolveColorNode,
  resolveFill,
  resolveFontFamily,
  resolveStroke,
  type PptTheme,
} from "./pptx-colors";
import type {
  PptBounds,
  PptChartElement,
  PptChartSeries,
  PptFill,
  PptParagraph,
  PptTableCell,
  PptTableElement,
  PptTextBody,
  PptTextRun,
} from "./pptx-types";

export const EMU_PER_PX = 9525; // 914400 EMU / 96 CSS px

export function emuToPx(raw: string | undefined): number {
  if (!raw) return 0;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? Math.round((parsed / EMU_PER_PX) * 100) / 100 : 0;
}

export function hundredthPtToPx(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 400_000) return undefined;
  // 1 pt = 4/3 CSS px @ 96dpi; OOXML `sz` is in hundredths of a point.
  return Math.round(((parsed / 100) * (4 / 3)) * 10) / 10;
}

export function readBoundsFromXfrm(xfrm: XmlNode | null | undefined): PptBounds | null {
  if (!xfrm) return null;
  const off = child(xfrm, "off");
  const ext = child(xfrm, "ext");
  if (!off || !ext) return null;
  const rotRaw = Number.parseInt(attr(xfrm, "rot") ?? "", 10);
  const rotation = Number.isFinite(rotRaw) && rotRaw !== 0 ? Math.round((rotRaw / 60000) * 10) / 10 : undefined;
  const flipH = attr(xfrm, "flipH") === "1" || attr(xfrm, "flipH") === "true" || undefined;
  const flipV = attr(xfrm, "flipV") === "1" || attr(xfrm, "flipV") === "true" || undefined;
  return {
    x: emuToPx(attr(off, "x")),
    y: emuToPx(attr(off, "y")),
    width: emuToPx(attr(ext, "cx")),
    height: emuToPx(attr(ext, "cy")),
    ...(rotation !== undefined ? { rotation } : {}),
    ...(flipH ? { flipH } : {}),
    ...(flipV ? { flipV } : {}),
  };
}

export interface TextStyleDefaults {
  fontSize?: number;
  fontFamily?: string[];
  bold?: boolean;
  italic?: boolean;
  color?: string;
  align?: PptParagraph["align"];
  bullet?: string;
}

export interface TextParseContext {
  theme: PptTheme;
  colorMap: Record<string, string>;
  links: Map<string, string>;
  slideNumber: number;
  levelDefaults?: Record<number, TextStyleDefaults>;
  fallbackColor?: string;
  defaultFontSize?: number;
  isTitle?: boolean;
  inheritedBodyPr?: Array<XmlNode | null | undefined>;
}

function mapAlign(raw: string | undefined): PptParagraph["align"] | undefined {
  switch (raw) {
    case "ctr": return "center";
    case "r": return "right";
    case "just":
    case "dist": return "justify";
    case "l": return "left";
    default: return undefined;
  }
}

function fontFamilies(node: XmlNode | null, theme: PptTheme): string[] | undefined {
  const fonts = ["latin", "ea"]
    .map((name) => resolveFontFamily(attr(child(node, name), "typeface"), theme))
    .filter((name): name is string => Boolean(name));
  return fonts.length ? fonts : undefined;
}

function parseParagraphDefaults(
  pPr: XmlNode | null,
  theme: PptTheme,
  colorMap: Record<string, string>,
): TextStyleDefaults {
  if (!pPr) return {};
  const defRPr = child(pPr, "defRPr");
  const fontSize = hundredthPtToPx(attr(defRPr, "sz"));
  const bold = attr(defRPr, "b");
  const italic = attr(defRPr, "i");
  const fontFamily = fontFamilies(defRPr, theme);
  const color = resolveColorNode(child(defRPr, "solidFill"), theme, colorMap);
  const bullet = child(pPr, "buNone") ? "" : attr(child(pPr, "buChar"), "char");
  const align = mapAlign(attr(pPr, "algn"));
  return {
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(bold !== undefined ? { bold: bold === "1" || bold === "true" } : {}),
    ...(italic !== undefined ? { italic: italic === "1" || italic === "true" } : {}),
    ...(color ? { color } : {}),
    ...(align ? { align } : {}),
    ...(bullet !== undefined ? { bullet } : {}),
  };
}

export function parseLevelStyleMap(
  lstStyle: XmlNode | null | undefined,
  theme: PptTheme,
  colorMap: Record<string, string>,
): Record<number, TextStyleDefaults> {
  const result: Record<number, TextStyleDefaults> = {};
  if (!lstStyle) return result;
  for (let lvl = 0; lvl < 9; lvl++) {
    const pPr = child(lstStyle, `lvl${lvl + 1}pPr`) ?? (lvl === 0 ? child(lstStyle, "defPPr") : null);
    if (pPr) result[lvl] = parseParagraphDefaults(pPr, theme, colorMap);
  }
  return result;
}

export function mergeLevelDefaults(
  ...maps: Array<Record<number, TextStyleDefaults> | undefined>
): Record<number, TextStyleDefaults> {
  const merged: Record<number, TextStyleDefaults> = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [k, v] of Object.entries(map)) {
      const lvl = Number(k);
      merged[lvl] = { ...(merged[lvl] ?? {}), ...v };
    }
  }
  return merged;
}

function formatAutoNum(type: string | undefined, num: number): string {
  switch (type) {
    case "alphaLcPeriod": return `${String.fromCharCode(96 + ((num - 1) % 26) + 1)}.`;
    case "alphaUcPeriod": return `${String.fromCharCode(64 + ((num - 1) % 26) + 1)}.`;
    case "alphaLcParenR": return `${String.fromCharCode(96 + ((num - 1) % 26) + 1)})`;
    case "alphaUcParenR": return `${String.fromCharCode(64 + ((num - 1) % 26) + 1)})`;
    case "arabicParenR": return `${num})`;
    case "arabicParenBoth": return `(${num})`;
    default: return `${num}.`;
  }
}

function parseSpacingPx(node: XmlNode | null | undefined): number | undefined {
  if (!node) return undefined;
  const pts = child(node, "spcPts");
  if (pts) return hundredthPtToPx(attr(pts, "val"));
  return undefined;
}

function parseLineHeight(node: XmlNode | null | undefined): number | undefined {
  if (!node) return undefined;
  const pct = child(node, "spcPct");
  if (pct) {
    const val = readPercentage(attr(pct, "val"));
    if (val && val > 0 && val <= 4) return val;
  }
  return undefined;
}

export function sanitizeHref(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (trimmed.length > 4096 || !/^(?:https?:\/\/|mailto:)/i.test(trimmed)) return undefined;
  return URL.canParse(trimmed) ? trimmed : undefined;
}

export function parseTextBody(
  txBody: XmlNode | null | undefined,
  ctx: TextParseContext,
): PptTextBody | null {
  if (!txBody) return null;
  const bodyPr = child(txBody, "bodyPr");
  const lstStyle = parseLevelStyleMap(child(txBody, "lstStyle"), ctx.theme, ctx.colorMap);
  const combinedDefaults = mergeLevelDefaults(ctx.levelDefaults, lstStyle);

  const bodyAttr = (key: string) => attr(bodyPr, key) ??
    ctx.inheritedBodyPr?.map((node) => attr(node, key)).find((value) => value !== undefined);
  const anchor = bodyAttr("anchor");
  const verticalAlign: PptTextBody["verticalAlign"] =
    anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top";
  const inset = (key: string, fallback: number) => {
    const value = bodyAttr(key);
    return value === undefined ? fallback : Math.max(0, emuToPx(value));
  };
  const paddingLeft = inset("lIns", 9.6);
  const paddingRight = inset("rIns", 9.6);
  const paddingTop = inset("tIns", 4.8);
  const paddingBottom = inset("bIns", 4.8);
  const wrap = bodyAttr("wrap") !== "none";

  const paragraphs: PptParagraph[] = [];
  const autoNumCounters = new Map<number, number>();

  for (const pNode of children(txBody, "p")) {
    const pPr = child(pNode, "pPr");
    const lvlRaw = Number.parseInt(attr(pPr, "lvl") ?? "0", 10);
    const level = Number.isFinite(lvlRaw) && lvlRaw >= 0 && lvlRaw < 9 ? lvlRaw : 0;
    const def = { ...combinedDefaults[0], ...combinedDefaults[level], ...parseParagraphDefaults(pPr, ctx.theme, ctx.colorMap) };

    const align = mapAlign(attr(pPr, "algn")) ?? def.align;
    const marginLeft = attr(pPr, "marL") !== undefined ? emuToPx(attr(pPr, "marL")) : level > 0 ? level * 24 : undefined;
    const indent = attr(pPr, "indent") !== undefined ? emuToPx(attr(pPr, "indent")) : undefined;
    const spaceBefore = parseSpacingPx(child(pPr, "spcBef"));
    const spaceAfter = parseSpacingPx(child(pPr, "spcAft"));
    const lineHeight = parseLineHeight(child(pPr, "lnSpc"));

    const buNone = child(pPr, "buNone");
    const buChar = child(pPr, "buChar");
    const buAutoNum = child(pPr, "buAutoNum");
    let bullet: string | undefined;
    if (buNone) {
      bullet = undefined;
      autoNumCounters.delete(level);
    } else if (buAutoNum) {
      const startAt = Number.parseInt(attr(buAutoNum, "startAt") ?? "1", 10);
      const next = (autoNumCounters.get(level) ?? (Number.isFinite(startAt) ? startAt - 1 : 0)) + 1;
      autoNumCounters.set(level, next);
      bullet = formatAutoNum(attr(buAutoNum, "type"), next);
    } else if (buChar) {
      bullet = attr(buChar, "char") || "•";
      autoNumCounters.delete(level);
    } else if (def.bullet) {
      bullet = def.bullet;
    }

    const runs: PptTextRun[] = [];
    for (const node of pNode.children) {
      if (node.localName === "br") {
        runs.push({ text: "\n" });
        continue;
      }
      if (node.localName !== "r" && node.localName !== "fld") continue;
      const rPr = child(node, "rPr");
      const rawText = textContent(child(node, "t"));
      const text = node.localName === "fld" && attr(node, "type") === "slidenum"
        ? String(ctx.slideNumber)
        : rawText;
      if (!text) continue;

      const fontSize =
        hundredthPtToPx(attr(rPr, "sz")) ??
        def.fontSize ??
        ctx.defaultFontSize ??
        (ctx.isTitle ? 40 : 21);

      const boldAttr = attr(rPr, "b");
      const bold = boldAttr !== undefined ? boldAttr === "1" || boldAttr === "true" : def.bold;
      const italicAttr = attr(rPr, "i");
      const italic = italicAttr !== undefined ? italicAttr === "1" || italicAttr === "true" : def.italic;
      const uAttr = attr(rPr, "u");
      const underline = uAttr !== undefined && uAttr !== "none" ? true : undefined;
      const strikeAttr = attr(rPr, "strike");
      const strikethrough = strikeAttr !== undefined && strikeAttr !== "noStrike" ? true : undefined;

      const fontFamily = fontFamilies(rPr, ctx.theme) ?? def.fontFamily;

      const solid = child(rPr, "solidFill");
      const color = resolveColorNode(solid, ctx.theme, ctx.colorMap) ?? def.color ?? ctx.fallbackColor;
      const highlight = resolveColorNode(child(rPr, "highlight"), ctx.theme, ctx.colorMap) ?? undefined;

      const hlink = child(rPr, "hlinkClick");
      const hlinkId = attr(hlink, "r:id") ?? attr(hlink, "id");
      const link = hlinkId ? sanitizeHref(ctx.links.get(hlinkId)) : undefined;

      runs.push({
        text,
        fontSize,
        ...(fontFamily ? { fontFamily } : {}),
        ...(bold ? { bold } : {}),
        ...(italic ? { italic } : {}),
        ...(underline ? { underline } : {}),
        ...(strikethrough ? { strikethrough } : {}),
        ...(color ? { color } : {}),
        ...(highlight ? { highlight } : {}),
        ...(link ? { link } : {}),
      });
    }

    // Only keep bullets on non-empty paragraphs.
    const hasVisibleText = runs.some((r) => r.text.trim().length > 0);
    paragraphs.push({
      runs,
      ...(align ? { align } : {}),
      ...(level > 0 ? { level } : {}),
      ...(hasVisibleText && bullet ? { bullet } : {}),
      ...(marginLeft !== undefined ? { marginLeft } : {}),
      ...(indent !== undefined ? { indent } : {}),
      ...(spaceBefore !== undefined ? { spaceBefore } : {}),
      ...(spaceAfter !== undefined ? { spaceAfter } : {}),
      ...(lineHeight !== undefined ? { lineHeight } : {}),
    });
  }

  const hasAnyText = paragraphs.some((p) => p.runs.some((r) => r.text.trim().length > 0));
  if (!hasAnyText) return null;

  return {
    paragraphs,
    verticalAlign,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    wrap,
  };
}

export function parseTableElement(
  tbl: XmlNode,
  bounds: PptBounds,
  ctx: TextParseContext,
): PptTableElement | null {
  const tblPr = child(tbl, "tblPr");
  const firstRow = attr(tblPr, "firstRow") === "1" || attr(tblPr, "firstRow") === "true";
  const bandRow = attr(tblPr, "bandRow") === "1" || attr(tblPr, "bandRow") === "true";

  const tblGrid = child(tbl, "tblGrid");
  const colWidths = children(tblGrid, "gridCol").map((col) => emuToPx(attr(col, "w")));
  const rowNodes = children(tbl, "tr");
  const rowCells = rowNodes.map((row) => children(row, "tc"));
  if (!rowCells.some((cells) => cells.length > 0)) return null;
  const colCount = colWidths.length || rowCells.reduce((max, cells) => Math.max(max, cells.length), 0);
  const rowHeights = rowNodes.map((tr) => Math.max(1, emuToPx(attr(tr, "h")) || bounds.height / rowNodes.length));

  const accentHex = ctx.theme.colors[ctx.colorMap.accent1 ?? "accent1"] ?? "4F81BD";
  const headerFill: PptFill = { kind: "solid", color: `#${accentHex}` };
  const bandFill: PptFill = { kind: "solid", color: "rgba(15, 23, 42, 0.045)" };

  const rows: PptTableCell[][] = rowCells.map((cells, rowIdx) =>
    cells.slice(0, colCount).map((tc, colIdx) => {
      const gridSpan = Math.min(colCount - colIdx, Math.max(1, Number.parseInt(attr(tc, "gridSpan") ?? "1", 10) || 1));
      const rowSpan = Math.min(rowNodes.length - rowIdx, Math.max(1, Number.parseInt(attr(tc, "rowSpan") ?? "1", 10) || 1));
      const hMerge = attr(tc, "hMerge") === "1" || attr(tc, "hMerge") === "true";
      const vMerge = attr(tc, "vMerge") === "1" || attr(tc, "vMerge") === "true";
      const tcPr = child(tc, "tcPr");

      const explicitFill = resolveFill(tcPr, ctx.theme, ctx.colorMap);
      const fill: PptFill | null =
        explicitFill ??
        (firstRow && rowIdx === 0 ? headerFill : bandRow && rowIdx % 2 === 1 ? bandFill : null);

      const borderTop = resolveStroke(child(tcPr, "lnT"), ctx.theme, ctx.colorMap);
      const borderRight = resolveStroke(child(tcPr, "lnR"), ctx.theme, ctx.colorMap);
      const borderBottom = resolveStroke(child(tcPr, "lnB"), ctx.theme, ctx.colorMap);
      const borderLeft = resolveStroke(child(tcPr, "lnL"), ctx.theme, ctx.colorMap);

      const fallbackColor = firstRow && rowIdx === 0 && !explicitFill ? "#ffffff" : "#1f2937";
      const textBody = parseTextBody(child(tc, "txBody"), {
        ...ctx,
        defaultFontSize: 16,
        fallbackColor,
      });

      return {
        colSpan: gridSpan,
        rowSpan,
        ...(hMerge || vMerge ? { hidden: true } : {}),
        fill,
        ...(borderTop ? { borderTop } : {}),
        ...(borderRight ? { borderRight } : {}),
        ...(borderBottom ? { borderBottom } : {}),
        ...(borderLeft ? { borderLeft } : {}),
        textBody,
      };
    }),
  );

  return {
    kind: "table",
    ...bounds,
    colWidths,
    rowHeights,
    rows,
  };
}

const CHART_PALETTE = ["#2563eb", "#f97316", "#10b981", "#8b5cf6", "#06b6d4", "#eab308", "#ec4899"];
const MAX_CHART_POINTS = 512;
const MAX_CHART_SERIES = 32;

function chartPoints(node: XmlNode | null): Array<string | undefined> {
  const values: Array<string | undefined> = [];
  descendants(node, "pt").forEach((point, position) => {
    const index = Number(attr(point, "idx") ?? position);
    if (Number.isSafeInteger(index) && index >= 0 && index < MAX_CHART_POINTS) {
      values[index] = textContent(child(point, "v")).trim();
    }
  });
  return values;
}

export function parseChartElement(
  chartXml: XmlNode,
  bounds: PptBounds,
  theme: PptTheme,
  colorMap: Record<string, string>,
): PptChartElement | null {
  const chart = child(chartXml, "chart");
  const plotArea = child(chart, "plotArea");
  if (!plotArea) return null;

  const titleNode = child(chart, "title");
  const titleText = descendants(titleNode, "t").map((t) => textContent(t)).join("").trim() || undefined;

  let chartType: PptChartElement["chartType"] = "column";
  let chartNode: XmlNode | null = null;
  for (const node of plotArea.children) {
    const name = node.localName;
    if (name === "barChart" || name === "bar3DChart") {
      chartNode = node;
      const barDir = attr(child(node, "barDir"), "val");
      chartType = barDir === "bar" ? "bar" : "column";
      break;
    }
    if (name === "lineChart" || name === "line3DChart" || name === "scatterChart") {
      chartNode = node;
      chartType = "line";
      break;
    }
    if (name === "areaChart" || name === "area3DChart") {
      chartNode = node;
      chartType = "area";
      break;
    }
    if (name === "pieChart" || name === "pie3DChart" || name === "doughnutChart") {
      chartNode = node;
      chartType = "pie";
      break;
    }
  }
  if (!chartNode) return null;

  let categories: Array<string | undefined> = [];
  const series: PptChartSeries[] = [];
  const accentKeys = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"];

  children(chartNode, "ser").slice(0, MAX_CHART_SERIES).forEach((ser, idx) => {
    const tx = child(ser, "tx");
    const serName =
      textContent(child(tx, "v")).trim() ||
      descendants(tx, "v").map((v) => textContent(v)).join("").trim() ||
      `Series ${idx + 1}`;

    if (categories.length === 0) {
      const cat = child(ser, "cat") ?? child(ser, "xVal");
      categories = chartPoints(cat);
    }

    const valNode = child(ser, "val") ?? child(ser, "yVal");
    const points = chartPoints(valNode);
    const values = Array.from(points, (value) => {
      const parsed = value ? Number(value) : Number.NaN;
      return Number.isFinite(parsed) ? parsed : null;
    });

    const spPr = child(ser, "spPr");
    const explicitColor = resolveColorNode(child(spPr, "solidFill"), theme, colorMap);
    const themeHex = theme.colors[accentKeys[idx % accentKeys.length]];
    const color = explicitColor ?? (themeHex ? `#${themeHex}` : CHART_PALETTE[idx % CHART_PALETTE.length]);

    if (values.some((value) => value !== null)) {
      series.push({ name: serName, color, values });
    }
  });

  if (series.length === 0) return null;

  const maxLen = Math.max(categories.length, ...series.map((s) => s.values.length));

  return {
    kind: "chart",
    ...bounds,
    chartType,
    ...(titleText ? { title: titleText } : {}),
    categories: Array.from({ length: maxLen }, (_, idx) => categories[idx] || String(idx + 1)),
    series,
  };
}
