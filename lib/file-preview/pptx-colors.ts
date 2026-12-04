import { attr, child, children, type XmlNode } from "./xml";
import type { PptFill, PptStroke } from "./pptx-types";

export interface PptTheme {
  colors: Record<string, string>;
  majorFontLatin: string;
  majorFontEastAsian: string;
  minorFontLatin: string;
  minorFontEastAsian: string;
  fills: XmlNode[];
  backgroundFills: XmlNode[];
}

export const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "1F497D",
  lt2: "EEECE1",
  accent1: "4F81BD",
  accent2: "C0504D",
  accent3: "9BBB59",
  accent4: "8064A2",
  accent5: "4BACC6",
  accent6: "F79646",
  hlink: "0000FF",
  folHlink: "800080",
};

export const DEFAULT_COLOR_MAP: Record<string, string> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink",
};

export const DEFAULT_THEME: PptTheme = {
  colors: { ...DEFAULT_THEME_COLORS },
  majorFontLatin: "Calibri Light",
  majorFontEastAsian: "Microsoft YaHei",
  minorFontLatin: "Calibri",
  minorFontEastAsian: "Microsoft YaHei",
  fills: [],
  backgroundFills: [],
};

const PRESET_COLORS: Record<string, string> = {
  black: "000000", white: "FFFFFF", red: "FF0000", green: "008000", blue: "0000FF",
  yellow: "FFFF00", cyan: "00FFFF", magenta: "FF00FF", gray: "808080", grey: "808080",
  silver: "C0C0C0", maroon: "800000", olive: "808000", lime: "00FF00", aqua: "00FFFF",
  teal: "008080", navy: "000080", fuchsia: "FF00FF", purple: "800080", orange: "FFA500",
  dkGray: "A9A9A9", ltGray: "D3D3D3", dkBlue: "00008B", dkCyan: "008B8B", dkGreen: "006400",
  dkMagenta: "8B008B", dkRed: "8B0000", dkYellow: "BDB76B", ltBlue: "ADD8E6", ltCyan: "E0FFFF",
  ltGreen: "90EE90", ltYellow: "FFFFE0", gold: "FFD700", coral: "FF7F50", crimson: "DC143C",
  indigo: "4B0082", ivory: "FFFFF0", khaki: "F0E68C", lavender: "E6E6FA", linen: "FAF0E6",
  orchid: "DA70D6", pink: "FFC0CB", plum: "DDA0DD", salmon: "FA8072", sienna: "A0522D",
  skyBlue: "87CEEB", slateBlue: "6A5ACD", slateGray: "708090", snow: "FFFAFA",
  steelBlue: "4682B4", tan: "D2B48C", tomato: "FF6347", turquoise: "40E0D0", violet: "EE82EE",
  wheat: "F5DEB3", medBlue: "0000CD", royalBlue: "4169E1", cornflowerBlue: "6495ED",
  dodgerBlue: "1E90FF", deepSkyBlue: "00BFFF", midnightBlue: "191970",
};

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function hexToRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return [
    Number.parseInt(cleaned.slice(0, 2), 16),
    Number.parseInt(cleaned.slice(2, 4), 16),
    Number.parseInt(cleaned.slice(4, 6), 16),
  ];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, tInput: number) => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, h) * 255),
    clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

export function readPercentage(raw: string | undefined): number | null {
  if (!raw) return null;
  const percent = raw.endsWith("%");
  const value = Number(percent ? raw.slice(0, -1) : raw);
  return Number.isFinite(value) ? value / (percent ? 100 : 100000) : null;
}

function applyColorTransforms(rgb: [number, number, number], colorNode: XmlNode): string {
  let [r, g, b] = rgb;
  let alpha = 1;

  for (const mod of colorNode.children) {
    const pct = readPercentage(attr(mod, "val"));
    if (pct === null && mod.localName !== "inv" && mod.localName !== "comp") continue;
    switch (mod.localName) {
      case "alpha":
        alpha = clamp01(pct!);
        break;
      case "alphaMod":
        alpha = clamp01(alpha * pct!);
        break;
      case "alphaOff":
        alpha = clamp01(alpha + pct!);
        break;
      case "tint": {
        const f = clamp01(pct!);
        r = clampByte(r * f + 255 * (1 - f));
        g = clampByte(g * f + 255 * (1 - f));
        b = clampByte(b * f + 255 * (1 - f));
        break;
      }
      case "shade": {
        const f = clamp01(pct!);
        r = clampByte(r * f);
        g = clampByte(g * f);
        b = clampByte(b * f);
        break;
      }
      case "lumMod": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, s, clamp01(l * pct!));
        break;
      }
      case "lumOff": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, s, clamp01(l + pct!));
        break;
      }
      case "satMod": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, clamp01(s * pct!), l);
        break;
      }
      case "satOff": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb(h, clamp01(s + pct!), l);
        break;
      }
      case "inv":
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
        break;
      case "comp": {
        const [h, s, l] = rgbToHsl(r, g, b);
        [r, g, b] = hslToRgb((h + 0.5) % 1, s, l);
        break;
      }
      default:
        break;
    }
  }

  if (alpha < 0.999) {
    return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
  }
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export function resolveColorNode(
  container: XmlNode | null | undefined,
  theme: PptTheme,
  colorMap: Record<string, string>,
  phColor?: string,
): string | null {
  if (!container) return null;

  const srgb = child(container, "srgbClr");
  if (srgb) {
    const rgb = hexToRgb(attr(srgb, "val") ?? "");
    return rgb ? applyColorTransforms(rgb, srgb) : null;
  }

  const scheme = child(container, "schemeClr");
  if (scheme) {
    const val = attr(scheme, "val") ?? "";
    if (val === "phClr" && phColor) {
      const rgb = hexToRgb(phColor);
      return rgb ? applyColorTransforms(rgb, scheme) : phColor;
    }
    const mapped = Object.hasOwn(colorMap, val) ? colorMap[val] : val;
    const hex = Object.hasOwn(theme.colors, mapped) ? theme.colors[mapped] : undefined;
    const rgb = hex ? hexToRgb(hex) : null;
    return rgb ? applyColorTransforms(rgb, scheme) : null;
  }

  const sys = child(container, "sysClr");
  if (sys) {
    const lastClr = attr(sys, "lastClr") ?? (attr(sys, "val") === "window" ? "FFFFFF" : "000000");
    const rgb = hexToRgb(lastClr);
    return rgb ? applyColorTransforms(rgb, sys) : null;
  }

  const prst = child(container, "prstClr");
  if (prst) {
    const val = attr(prst, "val") ?? "";
    const key = Object.hasOwn(PRESET_COLORS, val) ? val : val.toLowerCase();
    const hex = Object.hasOwn(PRESET_COLORS, key) ? PRESET_COLORS[key] : undefined;
    const rgb = hex ? hexToRgb(hex) : null;
    return rgb ? applyColorTransforms(rgb, prst) : null;
  }

  const scrgb = child(container, "scrgbClr");
  if (scrgb) {
    const r = readPercentage(attr(scrgb, "r")) ?? 0;
    const g = readPercentage(attr(scrgb, "g")) ?? 0;
    const b = readPercentage(attr(scrgb, "b")) ?? 0;
    return applyColorTransforms([clampByte(r * 255), clampByte(g * 255), clampByte(b * 255)], scrgb);
  }

  return null;
}

export function resolveFill(
  container: XmlNode | null | undefined,
  theme: PptTheme,
  colorMap: Record<string, string>,
  resolveImage?: (rId: string) => string | null,
  phColor?: string,
): PptFill | null {
  if (!container) return null;
  const fillNode = (name: string) => container.localName === name ? container : child(container, name);
  if (fillNode("noFill")) return { kind: "none" };

  const solid = fillNode("solidFill");
  if (solid) {
    const color = resolveColorNode(solid, theme, colorMap, phColor);
    return color ? { kind: "solid", color } : null;
  }

  const grad = fillNode("gradFill");
  if (grad) {
    const gsLst = child(grad, "gsLst");
    const stops = children(gsLst, "gs")
      .map((gs) => {
        const position = clamp01(readPercentage(attr(gs, "pos")) ?? 0);
        const color = resolveColorNode(gs, theme, colorMap, phColor);
        return color ? { position, color } : null;
      })
      .filter((stop): stop is { position: number; color: string } => stop !== null)
      .sort((a, b) => a.position - b.position);
    if (stops.length > 0) {
      const lin = child(grad, "lin");
      const angRaw = Number.parseInt(attr(lin, "ang") ?? "0", 10);
      const ooxmlDeg = Number.isFinite(angRaw) ? angRaw / 60000 : 0;
      const radial = Boolean(child(grad, "path") && !lin);
      const scaled = attr(lin, "scaled");
      return {
        kind: "gradient", angle: (ooxmlDeg % 360 + 360) % 360, stops, radial,
        ...(scaled !== undefined ? { scaled: scaled === "1" || scaled === "true" } : {}),
      };
    }
  }

  const blipFill = fillNode("blipFill");
  if (blipFill && resolveImage) {
    const blip = child(blipFill, "blip");
    const rId = attr(blip, "r:embed") ?? attr(blip, "embed");
    if (rId) {
      const mediaId = resolveImage(rId);
      if (mediaId) {
        return { kind: "image", mediaId, stretch: Boolean(child(blipFill, "stretch")) };
      }
    }
  }

  return null;
}

export function resolveFillReference(
  ref: XmlNode | null,
  theme: PptTheme,
  colorMap: Record<string, string>,
): PptFill | null {
  const index = Number(attr(ref, "idx") ?? 0);
  if (!Number.isSafeInteger(index) || index <= 0 || index === 1000) return null;
  const format = index > 1000 ? theme.backgroundFills[index - 1001] : theme.fills[index - 1];
  const color = resolveColorNode(ref, theme, colorMap);
  return resolveFill(format, theme, colorMap, undefined, color ?? undefined) ??
    (color ? { kind: "solid", color } : null);
}

export function resolveStroke(
  lnNode: XmlNode | null | undefined,
  theme: PptTheme,
  colorMap: Record<string, string>,
  fallbackColor?: string,
): PptStroke | null {
  if (!lnNode) return null;
  if (child(lnNode, "noFill")) return null;
  const solid = child(lnNode, "solidFill");
  const color = resolveColorNode(solid, theme, colorMap) ?? fallbackColor;
  if (!color) return null;
  const wRaw = Number.parseInt(attr(lnNode, "w") ?? "", 10);
  // Default PowerPoint outline width is 1pt = 12700 EMU ≈ 1.33px @ 96dpi
  const width = Number.isFinite(wRaw) && wRaw > 0 ? Math.max(0.75, wRaw / 9525) : 1.25;
  const dashVal = attr(child(lnNode, "prstDash"), "val");
  let dash: PptStroke["dash"] = "solid";
  if (dashVal && /dot/i.test(dashVal) && /dash/i.test(dashVal)) dash = "dashDot";
  else if (dashVal && /dot/i.test(dashVal)) dash = "dot";
  else if (dashVal && /dash/i.test(dashVal)) dash = "dash";
  return { color, width: Math.round(width * 100) / 100, dash };
}

export function parseThemeXml(themeRoot: XmlNode | null): PptTheme {
  if (!themeRoot) return DEFAULT_THEME;
  const colors = { ...DEFAULT_THEME_COLORS };
  let majorFontLatin = DEFAULT_THEME.majorFontLatin;
  let majorFontEastAsian = DEFAULT_THEME.majorFontEastAsian;
  let minorFontLatin = DEFAULT_THEME.minorFontLatin;
  let minorFontEastAsian = DEFAULT_THEME.minorFontEastAsian;

  const elements = child(themeRoot, "themeElements");
  const clrScheme = child(elements, "clrScheme");
  if (clrScheme) {
    for (const entry of clrScheme.children) {
      const srgb = child(entry, "srgbClr");
      const sys = child(entry, "sysClr");
      const hex = attr(srgb, "val") ?? attr(sys, "lastClr");
      if (Object.hasOwn(colors, entry.localName) && hex && /^[0-9a-fA-F]{6}$/.test(hex)) {
        colors[entry.localName] = hex.toUpperCase();
      }
    }
  }

  const fontScheme = child(elements, "fontScheme");
  const majorFont = child(fontScheme, "majorFont");
  const minorFont = child(fontScheme, "minorFont");
  const mjLatin = attr(child(majorFont, "latin"), "typeface");
  const mjEa = attr(child(majorFont, "ea"), "typeface");
  const mnLatin = attr(child(minorFont, "latin"), "typeface");
  const mnEa = attr(child(minorFont, "ea"), "typeface");
  if (mjLatin && mjLatin.length <= 128) majorFontLatin = mjLatin;
  if (mjEa && mjEa.length <= 128) majorFontEastAsian = mjEa;
  if (mnLatin && mnLatin.length <= 128) minorFontLatin = mnLatin;
  if (mnEa && mnEa.length <= 128) minorFontEastAsian = mnEa;

  const formats = child(elements, "fmtScheme");
  return {
    colors, majorFontLatin, majorFontEastAsian, minorFontLatin, minorFontEastAsian,
    fills: children(child(formats, "fillStyleLst")),
    backgroundFills: children(child(formats, "bgFillStyleLst")),
  };
}

export function parseColorMap(clrMapNode: XmlNode | null, inherited = DEFAULT_COLOR_MAP): Record<string, string> {
  if (!clrMapNode) return inherited;
  const map = { ...inherited };
  for (const [key, value] of Object.entries(clrMapNode.attrs)) {
    if (Object.hasOwn(map, key) && Object.hasOwn(DEFAULT_THEME_COLORS, value)) map[key] = value;
  }
  return map;
}

export function resolveFontFamily(typeface: string | undefined, theme: PptTheme): string | undefined {
  if (!typeface || typeface.length > 128) return undefined;
  if (typeface === "+mj-lt") return theme.majorFontLatin;
  if (typeface === "+mj-ea") return theme.majorFontEastAsian;
  if (typeface === "+mn-lt") return theme.minorFontLatin;
  if (typeface === "+mn-ea") return theme.minorFontEastAsian;
  return typeface;
}
