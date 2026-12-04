import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { PPT_PREVIEW_MAX_BYTES } from "../file-types";
import { attr, child, children, descendants, PresentationArchive, textContent, type PartRelationships, type XmlNode } from "./xml";
import {
  DEFAULT_COLOR_MAP,
  parseColorMap,
  parseThemeXml,
  readPercentage,
  resolveColorNode,
  resolveFillReference,
  resolveFill,
  resolveStroke,
  type PptTheme,
} from "./pptx-colors";
import {
  emuToPx,
  mergeLevelDefaults,
  parseChartElement,
  parseLevelStyleMap,
  parseTableElement,
  parseTextBody,
  readBoundsFromXfrm,
  type TextParseContext,
} from "./pptx-elements";
import { isOle2Buffer, isZipBuffer, parseLegacyPptBuffer } from "./ppt-legacy-parser";
import { PREVIEW_SLIDE_LIMIT } from "./pptx-types";
import type {
  PptBounds,
  PptConnectorElement,
  PptFill,
  PptImageElement,
  PptPresentationPreview,
  PptShapeElement,
  PptSlide,
  PptSlideElement,
} from "./pptx-types";

const MAX_ARCHIVE_ENTRIES = 16_384;
const MAX_SLIDE_DIMENSION = 8192;
const MAX_SLIDE_DATA_BYTES = 24 * 1024 * 1024;

export class PresentationTooLargeError extends Error {}

interface PlaceholderSpec {
  bounds: PptBounds | null;
  type: string;
  bodyPr: XmlNode | null;
  listStyle: XmlNode | null;
  properties: XmlNode | null;
  style: XmlNode | null;
  geometry?: string;
}

interface ParsedMasterOrLayout {
  xml: XmlNode;
  rels: PartRelationships;
  images: Map<string, string>;
  theme: PptTheme;
  placeholdersByKey: Map<string, PlaceholderSpec>;
  decorativeNodes: XmlNode[];
  showMasterSp: boolean;
}

function placeholderKeys(ph: XmlNode | null): string[] {
  if (!ph) return [];
  const type = attr(ph, "type") ?? "obj";
  const idx = attr(ph, "idx") ?? "0";
  return [`${type}:${idx}`, `idx:${idx}`, `type:${type}`];
}

function isDisabled(value: string | undefined): boolean {
  return value === "0" || value === "false";
}

function resolveColorMap(
  xml: XmlNode | undefined,
  master: Record<string, string>,
  inherited = master,
): Record<string, string> {
  const override = child(xml, "clrMapOvr");
  if (child(override, "masterClrMapping")) return master;
  return parseColorMap(child(override, "overrideClrMapping"), inherited);
}

function getPlaceholderNode(node: XmlNode): XmlNode | null {
  const nv =
    child(node, "nvSpPr") ??
    child(node, "nvPicPr") ??
    child(node, "nvGraphicFramePr") ??
    child(node, "nvCxnSpPr");
  return child(child(nv, "nvPr"), "ph");
}

function collectPlaceholders(root: XmlNode): { placeholders: Map<string, PlaceholderSpec>; decorative: XmlNode[] } {
  const placeholders = new Map<string, PlaceholderSpec>();
  const decorative: XmlNode[] = [];
  const spTree = child(child(root, "cSld"), "spTree");
  if (!spTree) return { placeholders, decorative };

  for (const node of spTree.children) {
    if (node.localName === "nvGrpSpPr" || node.localName === "grpSpPr") continue;
    const ph = getPlaceholderNode(node);
    if (ph) {
      const spPr = child(node, "spPr");
      const xfrm = child(spPr, "xfrm") ?? child(node, "xfrm");
      const bounds = readBoundsFromXfrm(xfrm);
      const geometry = attr(child(spPr, "prstGeom"), "prst");
      const txBody = child(node, "txBody");
      const spec: PlaceholderSpec = {
        bounds, geometry, type: attr(ph, "type") ?? "obj",
        bodyPr: child(txBody, "bodyPr"), listStyle: child(txBody, "lstStyle"),
        properties: spPr, style: child(node, "style"),
      };
      for (const key of placeholderKeys(ph)) {
        if (!placeholders.has(key)) placeholders.set(key, spec);
      }
    } else {
      decorative.push(node);
    }
  }
  return { placeholders, decorative };
}

function resolveBackground(
  root: XmlNode,
  theme: PptTheme,
  colorMap: Record<string, string>,
  resolveImage: (rId: string) => string | null,
): PptFill | null {
  const bg = child(child(root, "cSld"), "bg");
  if (!bg) return null;
  const bgPr = child(bg, "bgPr");
  if (bgPr) {
    const fill = resolveFill(bgPr, theme, colorMap, resolveImage);
    if (fill) return fill;
  }
  const bgRef = child(bg, "bgRef");
  return resolveFillReference(bgRef, theme, colorMap);
}

function parseCustomGeomPath(custGeom: XmlNode | null | undefined): PptShapeElement["customPath"] | undefined {
  if (!custGeom) return undefined;
  const pathLst = child(custGeom, "pathLst");
  const firstPath = child(pathLst, "path");
  if (!firstPath) return undefined;
  const viewWidth = Number.parseInt(attr(firstPath, "w") ?? "0", 10);
  const viewHeight = Number.parseInt(attr(firstPath, "h") ?? "0", 10);
  if (viewWidth <= 0 || viewHeight <= 0) return undefined;

  const commands: string[] = [];
  for (const cmd of firstPath.children) {
    if (cmd.localName === "moveTo") {
      const pt = child(cmd, "pt");
      if (pt) commands.push(`M ${attr(pt, "x") ?? 0} ${attr(pt, "y") ?? 0}`);
    } else if (cmd.localName === "lnTo") {
      const pt = child(cmd, "pt");
      if (pt) commands.push(`L ${attr(pt, "x") ?? 0} ${attr(pt, "y") ?? 0}`);
    } else if (cmd.localName === "cubicBezTo") {
      const pts = children(cmd, "pt");
      if (pts.length === 3) {
        commands.push(
          `C ${attr(pts[0], "x") ?? 0} ${attr(pts[0], "y") ?? 0}, ${attr(pts[1], "x") ?? 0} ${attr(pts[1], "y") ?? 0}, ${attr(pts[2], "x") ?? 0} ${attr(pts[2], "y") ?? 0}`,
        );
      }
    } else if (cmd.localName === "quadBezTo") {
      const pts = children(cmd, "pt");
      if (pts.length === 2) {
        commands.push(
          `Q ${attr(pts[0], "x") ?? 0} ${attr(pts[0], "y") ?? 0}, ${attr(pts[1], "x") ?? 0} ${attr(pts[1], "y") ?? 0}`,
        );
      }
    } else if (cmd.localName === "close") {
      commands.push("Z");
    }
  }
  if (commands.length === 0) return undefined;
  return { viewWidth, viewHeight, d: commands.join(" ") };
}

function getBorderRadius(spPr: XmlNode | null, geometry: string, bounds: PptBounds): number | undefined {
  if (geometry === "ellipse" || geometry === "oval") return 9999;
  if (geometry !== "roundRect") return undefined;
  const avLst = child(child(spPr, "prstGeom"), "avLst");
  const gd = child(avLst, "gd");
  const fmla = attr(gd, "fmla");
  const match = /^val\s+(\d+)$/.exec(fmla ?? "");
  const adj = match ? Number.parseInt(match[1], 10) / 100000 : 0.16667;
  const minSide = Math.min(bounds.width, bounds.height);
  return Math.round(Math.max(0, Math.min(minSide / 2, minSide * adj)) * 10) / 10;
}

function resolveStyleFillAndStroke(
  style: XmlNode | null,
  theme: PptTheme,
  colorMap: Record<string, string>,
): { styleFill: PptFill | null; styleStroke: PptStrokeOrNull; fontColor?: string } {
  if (!style) return { styleFill: null, styleStroke: null };

  const styleFill = resolveFillReference(child(style, "fillRef"), theme, colorMap);

  const lnRef = child(style, "lnRef");
  const lnIdx = Number.parseInt(attr(lnRef, "idx") ?? "0", 10);
  const lnColor = lnIdx > 0 ? resolveColorNode(lnRef, theme, colorMap) : null;
  const styleStroke: PptStrokeOrNull = lnColor ? { color: lnColor, width: 1.25, dash: "solid" } : null;

  const fontRef = child(style, "fontRef");
  const fontColor = resolveColorNode(fontRef, theme, colorMap) ?? undefined;
  return { styleFill, styleStroke, fontColor };
}

type PptStrokeOrNull = PptShapeElement["stroke"];

export async function parsePptxBuffer(buf: Buffer, fileName: string): Promise<PptPresentationPreview> {
  if (buf.length > PPT_PREVIEW_MAX_BYTES) {
    throw new PresentationTooLargeError("Presentation too large for preview (>50MB)");
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch {
    throw new Error("Invalid or encrypted PPTX archive");
  }

  const entries = Object.keys(zip.files);
  if (entries.length > MAX_ARCHIVE_ENTRIES) throw new Error("Too many entries in the presentation archive");
  const archive = new PresentationArchive(zip);
  const mainPart = "ppt/presentation.xml";
  const presXml = await archive.readXml(mainPart, "presentation");
  if (!presXml) throw new Error("Missing ppt/presentation.xml in presentation archive");

  const sldSz = child(presXml, "sldSz");
  const slideWidth = emuToPx(attr(sldSz, "cx")) || 1280;
  const slideHeight = emuToPx(attr(sldSz, "cy")) || 720;
  if (Math.min(slideWidth, slideHeight) < 1 || Math.max(slideWidth, slideHeight) > MAX_SLIDE_DIMENSION) {
    throw new Error("Invalid presentation slide dimensions");
  }

  const presRels = await archive.readRels(mainPart);
  const sldIdLst = child(presXml, "sldIdLst");
  const slidesToRead = sldIdLst
    ? children(sldIdLst, "sldId").map((id) => {
        const part = presRels.byId.get(attr(id, "r:id") ?? attr(id, "id") ?? "");
        return part?.type === "slide" ? part.path : undefined;
      })
    : entries
        .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

  const truncated = slidesToRead.length > PREVIEW_SLIDE_LIMIT;
  const targetSlides = slidesToRead.slice(0, PREVIEW_SLIDE_LIMIT);
  const { warnings, media } = archive;
  const defaultTheme = parseThemeXml(await archive.readXml("ppt/theme/theme1.xml", "theme"));
  const themeCache = new Map<string, PptTheme>([["ppt/theme/theme1.xml", defaultTheme]]);
  const masterCache = new Map<string, ParsedMasterOrLayout | null>();
  const layoutCache = new Map<string, {
    layout: ParsedMasterOrLayout | null;
    master: ParsedMasterOrLayout | null;
  }>();

  const loadTemplate = async (part: string, root: "sldMaster" | "sldLayout") => {
    const xml = await archive.readXml(part, root);
    if (!xml) return null;
    const rels = await archive.readRels(part);
    const images = await archive.readImages(rels);
    const { placeholders, decorative } = collectPlaceholders(xml);
    return {
      xml,
      rels,
      images,
      placeholdersByKey: placeholders,
      decorativeNodes: decorative,
      showMasterSp: !isDisabled(attr(xml, "showMasterSp")),
    };
  };

  const loadMaster = async (part: string): Promise<ParsedMasterOrLayout | null> => {
    if (masterCache.has(part)) return masterCache.get(part) ?? null;
    const template = await loadTemplate(part, "sldMaster");
    let parsed = null;
    if (template) {
      const themePart = template.rels.byType.get("theme");
      let theme = defaultTheme;
      if (themePart) {
        theme = themeCache.get(themePart) ?? parseThemeXml(await archive.readXml(themePart, "theme"));
        themeCache.set(themePart, theme);
      }
      parsed = { ...template, theme };
    }
    masterCache.set(part, parsed);
    return parsed;
  };

  const loadLayout = async (part: string): Promise<{ layout: ParsedMasterOrLayout | null; master: ParsedMasterOrLayout | null }> => {
    const cached = layoutCache.get(part);
    if (cached) return cached;
    const template = await loadTemplate(part, "sldLayout");
    const masterPart = template?.rels.byType.get("slideMaster");
    const master = masterPart ? await loadMaster(masterPart) : null;
    const layout = template ? { ...template, theme: master?.theme ?? defaultTheme } : null;
    const pair = { layout, master };
    layoutCache.set(part, pair);
    return pair;
  };

  const parseNodeTree = async (
    nodes: XmlNode[],
    options: {
      theme: PptTheme;
      colorMap: Record<string, string>;
      rels: PartRelationships;
      images: Map<string, string>;
      slideNumber: number;
      layout: ParsedMasterOrLayout | null;
      master: ParsedMasterOrLayout | null;
    },
  ): Promise<PptSlideElement[]> => {
    const out: PptSlideElement[] = [];
    const { theme, colorMap, rels, images, slideNumber, layout, master } = options;

    const resolvePlaceholder = (ph: XmlNode | null): { spec: PlaceholderSpec | null; masterSpec: PlaceholderSpec | null } => {
      if (!ph) return { spec: null, masterSpec: null };
      const [typeAndIndex, index, typeKey] = placeholderKeys(ph);
      const placeholders = layout?.placeholdersByKey;
      const spec = placeholders?.get(typeAndIndex) ?? placeholders?.get(index) ?? placeholders?.get(typeKey) ?? null;
      const type = spec?.type ?? attr(ph, "type") ?? "obj";
      const masterType = type === "ctrTitle" ? "title" : ["obj", "subTitle"].includes(type) ? "body" : type;
      return {
        spec,
        masterSpec: master?.placeholdersByKey.get(`type:${masterType}`) ?? null,
      };
    };

    for (const node of nodes) {
      // Unwrap mc:AlternateContent cleanly (prefer Fallback for universal shapes, else Choice).
      if (node.localName === "AlternateContent") {
        const chosen = child(node, "Fallback") ?? child(node, "Choice");
        if (chosen && chosen.children.length > 0) {
          const nested = await parseNodeTree(chosen.children, options);
          out.push(...nested);
        }
        continue;
      }

      if (node.localName === "grpSp") {
        const grpSpPr = child(node, "grpSpPr");
        const xfrm = child(grpSpPr, "xfrm");
        const grpBounds = readBoundsFromXfrm(xfrm);
        const chOff = child(xfrm, "chOff");
        const chExt = child(xfrm, "chExt");
        const childWidth = emuToPx(attr(chExt, "cx"));
        const childHeight = emuToPx(attr(chExt, "cy"));
        const elements = await parseNodeTree(node.children, options);
        if (grpBounds && childWidth > 0 && childHeight > 0 && elements.length > 0) {
          out.push({
            kind: "group", ...grpBounds, elements, childWidth, childHeight,
            childX: emuToPx(attr(chOff, "x")), childY: emuToPx(attr(chOff, "y")),
          });
        } else {
          out.push(...elements);
        }
        continue;
      }

      if (node.localName === "sp") {
        const spPr = child(node, "spPr");
        const ph = getPlaceholderNode(node);
        const { spec: layoutPh, masterSpec: masterPh } = resolvePlaceholder(ph);
        const phType = attr(ph, "type") ?? layoutPh?.type ?? (ph ? "obj" : undefined);
        const bounds = readBoundsFromXfrm(child(spPr, "xfrm")) ?? layoutPh?.bounds ?? masterPh?.bounds;
        if (!bounds || (bounds.width <= 0 && bounds.height <= 0)) continue;

        const geometry = attr(child(spPr, "prstGeom"), "prst") ?? layoutPh?.geometry ?? masterPh?.geometry ?? "rect";
        const customPath = parseCustomGeomPath(child(spPr, "custGeom"));
        const style = child(node, "style") ?? layoutPh?.style ?? masterPh?.style ?? null;
        const { styleFill, styleStroke, fontColor } = resolveStyleFillAndStroke(style, theme, colorMap);

        const fill = resolveFill(spPr, theme, colorMap, (id) => images.get(id) ?? null) ??
          resolveFill(layoutPh?.properties, theme, colorMap, (id) => layout?.images.get(id) ?? null) ??
          resolveFill(masterPh?.properties, theme, colorMap, (id) => master?.images.get(id) ?? null) ??
          styleFill;
        const ln = child(spPr, "ln") ?? child(layoutPh?.properties, "ln") ?? child(masterPh?.properties, "ln");
        const stroke = ln ? resolveStroke(ln, theme, colorMap, styleStroke?.color) : styleStroke;
        const borderRadius = getBorderRadius(spPr, geometry, bounds);
        const shadow = Boolean(child(child(spPr, "effectLst"), "outerShdw"));

        const isTitle = phType === "title" || phType === "ctrTitle";
        const isBody = phType === "body" || phType === "subTitle" || phType === "obj";
        const txStyles = child(master?.xml, "txStyles");
        const masterTextStyle = child(txStyles, isTitle ? "titleStyle" : isBody ? "bodyStyle" : "otherStyle");
        const levelDefaults = mergeLevelDefaults(
          parseLevelStyleMap(masterTextStyle, theme, colorMap),
          parseLevelStyleMap(masterPh?.listStyle, theme, colorMap),
          parseLevelStyleMap(layoutPh?.listStyle, theme, colorMap),
        );

        const textCtx: TextParseContext = {
          theme,
          colorMap,
          links: rels.links,
          slideNumber,
          levelDefaults,
          inheritedBodyPr: [layoutPh?.bodyPr, masterPh?.bodyPr],
          fallbackColor: fontColor ?? `#${theme.colors[colorMap.tx1 ?? "dk1"] ?? "111827"}`,
          isTitle,
        };
        const textBody = parseTextBody(child(node, "txBody"), textCtx);

        // Skip empty invisible placeholder frames.
        const hasVisualFill = fill !== null && fill.kind !== "none";
        if (!textBody && !hasVisualFill && !stroke) continue;

        const shapeEl: PptShapeElement = {
          kind: "shape",
          ...bounds,
          geometry,
          ...(customPath ? { customPath } : {}),
          fill,
          stroke,
          ...(borderRadius !== undefined ? { borderRadius } : {}),
          ...(shadow ? { shadow } : {}),
          textBody,
        };
        out.push(shapeEl);
        continue;
      }

      if (node.localName === "pic") {
        const spPr = child(node, "spPr");
        const ph = getPlaceholderNode(node);
        const { spec: layoutPh, masterSpec: masterPh } = resolvePlaceholder(ph);
        const bounds = readBoundsFromXfrm(child(spPr, "xfrm")) ?? layoutPh?.bounds ?? masterPh?.bounds;
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;

        const blipFill = child(node, "blipFill");
        const blip = child(blipFill, "blip");
        const rId = attr(blip, "r:embed") ?? attr(blip, "embed");
        const mediaId = rId ? images.get(rId) : undefined;
        if (!mediaId) continue;

        const cNvPr = child(child(node, "nvPicPr"), "cNvPr");
        const alt = attr(cNvPr, "descr") || attr(cNvPr, "name") || undefined;
        const geometry = attr(child(spPr, "prstGeom"), "prst");
        const stroke = resolveStroke(child(spPr, "ln"), theme, colorMap);

        const alphaModFix = child(blip, "alphaModFix");
        const amtRaw = Number.parseInt(attr(alphaModFix, "amt") ?? "", 10);
        const opacity = Number.isFinite(amtRaw) && amtRaw < 100000 ? Math.max(0, Math.min(1, amtRaw / 100000)) : undefined;

        const srcRect = child(blipFill, "srcRect");
        const inset = (side: string) => Math.max(-1, Math.min(1, readPercentage(attr(srcRect, side)) ?? 0));
        const crop = { top: inset("t"), right: inset("r"), bottom: inset("b"), left: inset("l") };
        const hasCrop = Object.values(crop).some((value) => value !== 0) &&
          crop.top + crop.bottom < 1 && crop.left + crop.right < 1;

        const imgEl: PptImageElement = {
          kind: "image",
          ...bounds,
          mediaId,
          ...(alt ? { alt } : {}),
          ...(geometry ? { geometry } : {}),
          ...(stroke ? { stroke } : {}),
          ...(opacity !== undefined ? { opacity } : {}),
          ...(hasCrop ? { crop } : {}),
        };
        out.push(imgEl);
        continue;
      }

      if (node.localName === "cxnSp") {
        const spPr = child(node, "spPr");
        const bounds = readBoundsFromXfrm(child(spPr, "xfrm"));
        if (!bounds) continue;
        const ln = child(spPr, "ln");
        const { styleStroke } = resolveStyleFillAndStroke(child(node, "style"), theme, colorMap);
        const stroke = ln
          ? resolveStroke(ln, theme, colorMap, styleStroke?.color ?? `#${theme.colors.accent1 ?? "64748b"}`)
          : styleStroke ?? { color: `#${theme.colors.accent1 ?? "64748b"}`, width: 1.25 };
        if (!stroke) continue;
        const headEnd = attr(child(ln, "headEnd"), "type");
        const tailEnd = attr(child(ln, "tailEnd"), "type");
        const cxnEl: PptConnectorElement = {
          kind: "connector",
          ...bounds,
          stroke,
          ...(headEnd && headEnd !== "none" ? { startArrow: true } : {}),
          ...(tailEnd && tailEnd !== "none" ? { endArrow: true } : {}),
        };
        out.push(cxnEl);
        continue;
      }

      if (node.localName === "graphicFrame") {
        const ph = getPlaceholderNode(node);
        const { spec: layoutPh, masterSpec: masterPh } = resolvePlaceholder(ph);
        const bounds = readBoundsFromXfrm(child(node, "xfrm")) ?? layoutPh?.bounds ?? masterPh?.bounds;
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;

        const graphicData = child(child(node, "graphic"), "graphicData");
        const tbl = child(graphicData, "tbl");
        if (tbl) {
          const table = parseTableElement(tbl, bounds, { theme, colorMap, links: rels.links, slideNumber });
          if (table) out.push(table);
          continue;
        }

        const chartRef = child(graphicData, "chart");
        if (chartRef) {
          const chartRelId = attr(chartRef, "r:id") ?? attr(chartRef, "id");
          const chartPart = chartRelId ? rels.byId.get(chartRelId) : undefined;
          if (chartPart?.type === "chart") {
            const chartXml = await archive.readXml(chartPart.path, "chartSpace");
            if (chartXml) {
              const chartEl = parseChartElement(chartXml, bounds, theme, colorMap);
              if (chartEl) {
                out.push(chartEl);
                continue;
              }
            }
          }
        }

        // Extract SmartArt labels from the diagram data part.
        const relIds = child(graphicData, "relIds");
        if (relIds) {
          const dmId = attr(relIds, "dm");
          const dataPart = dmId ? rels.byId.get(dmId) : undefined;
          if (dataPart?.type === "diagramData") {
            const dataXml = await archive.readXml(dataPart.path, "dataModel");
            const items = descendants(dataXml, "pt")
              .map((pt) => descendants(child(pt, "t"), "t").map((t) => textContent(t)).join("").trim())
              .filter(Boolean);
            if (items.length > 0) {
              out.push({
                kind: "shape",
                ...bounds,
                geometry: "roundRect",
                borderRadius: 10,
                fill: { kind: "solid", color: "rgba(15, 23, 42, 0.04)" },
                stroke: { color: "rgba(15, 23, 42, 0.14)", width: 1 },
                textBody: {
                  verticalAlign: "middle",
                  paddingTop: 14,
                  paddingRight: 18,
                  paddingBottom: 14,
                  paddingLeft: 18,
                  paragraphs: items.map((item) => ({
                    bullet: "•",
                    spaceAfter: 6,
                    runs: [{ text: item, fontSize: 18, color: "#1f2937" }],
                  })),
                },
              });
            }
          }
        }
      }
    }

    return out;
  };

  const slides: PptSlide[] = [];
  let remainingSlideData = MAX_SLIDE_DATA_BYTES;

  for (let i = 0; i < targetSlides.length; i++) {
    const slidePath = targetSlides[i];
    const slideNumber = i + 1;
    const slideXml = slidePath ? await archive.readXml(slidePath, "sld") : null;
    if (!slideXml || !slidePath) throw new Error(`Missing presentation slide ${slideNumber}`);

    const slideRels = await archive.readRels(slidePath);
    const layoutTarget = slideRels.byType.get("slideLayout");
    const { layout, master } = layoutTarget ? await loadLayout(layoutTarget) : { layout: null, master: null };

    const theme = layout?.theme ?? master?.theme ?? defaultTheme;
    const masterMap = parseColorMap(child(master?.xml, "clrMap"), DEFAULT_COLOR_MAP);
    const layoutMap = resolveColorMap(layout?.xml, masterMap);
    const colorMap = resolveColorMap(slideXml, masterMap, layoutMap);
    const slideImages = await archive.readImages(slideRels);

    const background =
      resolveBackground(slideXml, theme, colorMap, (rId) => slideImages.get(rId) ?? null) ??
      (layout && resolveBackground(layout.xml, theme, colorMap, (id) => layout.images.get(id) ?? null)) ??
      (master && resolveBackground(master.xml, theme, colorMap, (id) => master.images.get(id) ?? null)) ??
      { kind: "solid", color: "#ffffff" };

    const elements: PptSlideElement[] = [];
    const showMasterSp = !isDisabled(attr(slideXml, "showMasterSp")) && (layout?.showMasterSp ?? true);
    const templateLayers = [showMasterSp ? master : null, layout];

    // Paint order: master decorative shapes -> layout decorative shapes -> slide shapes.
    for (const layer of templateLayers) {
      if (!layer) continue;
      elements.push(
        ...(await parseNodeTree(layer.decorativeNodes, {
          theme,
          colorMap,
          rels: layer.rels,
          images: layer.images,
          slideNumber,
          layout,
          master,
        })),
      );
    }

    const spTree = child(child(slideXml, "cSld"), "spTree");
    const slideNodes = (spTree?.children ?? []).filter(
      (n) => n.localName !== "nvGrpSpPr" && n.localName !== "grpSpPr",
    );
    elements.push(
      ...(await parseNodeTree(slideNodes, {
        theme,
        colorMap,
        rels: slideRels,
        images: slideImages,
        slideNumber,
        layout,
        master,
      })),
    );

    // Speaker notes
    let notes = "";
    const notesTarget = slideRels.byType.get("notesSlide");
    if (notesTarget) {
      const notesXml = await archive.readXml(notesTarget, "notes");
      if (notesXml) {
        const noteShapes = descendants(child(child(notesXml, "cSld"), "spTree"), "sp");
        const noteLines: string[] = [];
        for (const sp of noteShapes) {
          const ph = getPlaceholderNode(sp);
          const phType = attr(ph, "type");
          if (phType === "sldImg" || phType === "sldNum" || phType === "hdr" || phType === "ftr" || phType === "dt") continue;
          const body = child(sp, "txBody");
          for (const p of children(body, "p")) {
            const line = descendants(p, "t").map((t) => textContent(t)).join("").trim();
            if (line) noteLines.push(line);
          }
        }
        notes = noteLines.join("\n");
      }
    }

    const slide: PptSlide = {
      index: slideNumber,
      ...(isDisabled(attr(slideXml, "show")) ? { hidden: true } : {}),
      background,
      elements,
      notes,
    };
    remainingSlideData -= Buffer.byteLength(JSON.stringify(slide));
    if (remainingSlideData < 0) throw new Error("Presentation slide data exceeds the preview size limit");
    slides.push(slide);
  }

  if (truncated) warnings.add(`truncatedSlides:${PREVIEW_SLIDE_LIMIT}`);
  if (slides.length === 0) warnings.add("emptyPresentation");

  return {
    format: "pptx",
    fileName,
    slideWidth,
    slideHeight,
    slides,
    media,
    warnings: [...warnings],
    ...(truncated ? { truncated: true } : {}),
  };
}

export async function parsePresentationPreview(filePath: string): Promise<PptPresentationPreview> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of fs.createReadStream(filePath, { start: 0, end: PPT_PREVIEW_MAX_BYTES })) {
    size += chunk.length;
    if (size > PPT_PREVIEW_MAX_BYTES) {
      throw new PresentationTooLargeError("Presentation too large for preview (>50MB)");
    }
    chunks.push(chunk);
  }
  const buf = Buffer.concat(chunks, size);
  const fileName = path.basename(filePath);
  const ext = fileName.toLowerCase().split(".").pop() ?? "";

  // Auto-detect format by magic bytes so misnamed .ppt/.pptx files still work.
  if (isZipBuffer(buf)) {
    return parsePptxBuffer(buf, fileName);
  }
  if (isOle2Buffer(buf)) {
    return parseLegacyPptBuffer(buf, fileName);
  }
  if (ext === "pptx") {
    throw new Error("File is not a valid PPTX presentation archive");
  }
  throw new Error("File is not a valid PowerPoint presentation");
}
