import type { HtmlSvgExportWarning, LiveSvgSnapshot } from "./html-svg-export";

// This function is sent to Chromium's isolated world. Keep its dependencies
// inside the function so scripts in the rendered page cannot replace them.
export function extractLiveSvgSnapshot({ width, maxHeight }: { width: number; maxHeight: number }): LiveSvgSnapshot {
  const svgNS = "http://www.w3.org/2000/svg";
  const htmlNS = "http://www.w3.org/1999/xhtml";
  const xmlNS = "http://www.w3.org/XML/1998/namespace";
  const output = document.implementation.createDocument(svgNS, "svg");
  const svg = output.documentElement as unknown as SVGSVGElement;
  const warnings = new Set<HtmlSvgExportWarning>();
  const ignoredTags = new Set(["script", "noscript", "style", "link", "meta", "title", "head", "base", "iframe",
    "frame", "frameset", "object", "embed", "portal", "fencedframe", "template", "audio", "video", "source", "track"]);
  const urlAttributes = new Set(["href", "src", "srcset", "poster", "data", "action", "formaction", "ping", "background",
    "cite", "longdesc", "usemap", "manifest", "profile", "codebase", "archive", "imagesrcset", "attributionsrc"]);
  const animatedAttributes = new Set(["transform", "opacity", "fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width",
    "stroke-dashoffset", "stroke-dasharray", "color", "stop-color", "stop-opacity", "offset", "d", "points", "x", "y", "x1", "y1",
    "x2", "y2", "dx", "dy", "cx", "cy", "r", "rx", "ry", "width", "height", "viewBox", "font-size", "visibility",
    "filter", "flood-color", "flood-opacity", "stdDeviation", "rotate", "pathLength", "startOffset"]);
  const rasterUrl = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i;
  const fragmentUrl = /^#[^\s"'()<>]+$/;
  let canvasPixels = 0;
  let nodes = 0;
  let chars = 0;

  const cleanXml = (value: string) => value.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "\ufffd");
  const countText = (value: string) => {
    chars += value.length;
    if (chars > 16 * 1024 * 1024) throw new Error("SVG snapshot exceeds the size limit");
    return cleanXml(value);
  };

  const safeCssValue = (value: string) => {
    // Normalize escapes before checking URL-bearing CSS syntax, including
    // custom properties (whose values CSSOM does not otherwise normalize).
    const canonical = value.replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\\(?:([\da-f]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\s\S]))/gi, (_match, hex, single) => {
        if (!hex) return /[\r\n\f]/.test(single) ? "" : single;
        const code = Number.parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
      });
    if (/javascript\s*:/i.test(canonical) || /(?:image(?:-set)?|src|paint)\s*\(/i.test(canonical)) return false;
    for (const match of canonical.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
      const url = (match[1] ?? match[2] ?? match[3]).trim();
      if (!fragmentUrl.test(url) && !rasterUrl.test(url)) return false;
    }
    return true;
  };

  const serializeDeclarations = (style: CSSStyleDeclaration | undefined): string => {
    if (!style) return "";
    if (safeCssValue(style.cssText)) return style.cssText;
    // CSSOM cannot reconstruct a shorthand with unresolved custom properties
    // from its longhands. Keep the original declarations when they are safe.
    const declarations: string[] = [];
    for (const name of Array.from(style)) {
      const value = style.getPropertyValue(name);
      if (!safeCssValue(value)) {
        warnings.add("svg-assets-omitted");
        continue;
      }
      declarations.push(CSS.escape(name) + ":" + value + (style.getPropertyPriority(name) ? " !important;" : ";"));
    }
    return declarations.join("");
  };

  const rewriteRoot = (selector: string) => selector.replace(
    /\\[\s\S]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|:root(?![\w-])/gi,
    (token) => token.toLowerCase() === ":root" ? "html" : token,
  );

  const collectStyles = (foreignObject: boolean) => {
    const chunks: string[] = [];
    const serializeRules = (rules: CSSRuleList, depth: number): string => {
      if (depth > 24) throw new Error("Stylesheet nesting exceeds the SVG export limit");
      return Array.from(rules, (rule) => {
        if (rule instanceof CSSImportRule) {
          // Imports can use URLs at viewing time. Snapshot accessible rules only.
          if (!rule.styleSheet || rule.media.length || rule.layerName !== null || rule.supportsText !== null) {
            warnings.add("svg-assets-omitted");
            return "";
          }
          return readSheet(rule.styleSheet, depth + 1);
        }
        if (rule instanceof CSSStyleRule) {
          const selector = foreignObject ? rewriteRoot(rule.selectorText) : rule.selectorText;
          return selector + "{" + serializeDeclarations(rule.style) + serializeRules(rule.cssRules, depth + 1) + "}";
        }
        if (rule instanceof CSSKeyframesRule) return "@keyframes " + CSS.escape(rule.name) + "{" + serializeRules(rule.cssRules, depth + 1) + "}";
        if (rule instanceof CSSMediaRule) return "@media " + rule.conditionText + "{" + serializeRules(rule.cssRules, depth + 1) + "}";
        if (rule instanceof CSSSupportsRule) return "@supports " + rule.conditionText + "{" + serializeRules(rule.cssRules, depth + 1) + "}";
        if (rule instanceof CSSContainerRule) return "@container " + rule.conditionText + "{" + serializeRules(rule.cssRules, depth + 1) + "}";
        if (rule instanceof CSSLayerBlockRule) return "@layer " + rule.name + "{" + serializeRules(rule.cssRules, depth + 1) + "}";
        if (rule instanceof CSSKeyframeRule) return rule.keyText + "{" + serializeDeclarations(rule.style) + "}";
        if (rule instanceof CSSFontFaceRule) return "@font-face{" + serializeDeclarations(rule.style) + "}";
        if (rule instanceof CSSPropertyRule && safeCssValue(rule.initialValue ?? "")) return rule.cssText;
        return "";
      }).join("\n");
    };
    const readSheet = (sheet: CSSStyleSheet, depth: number): string => {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        warnings.add("svg-assets-omitted");
        return "";
      }
      return sheet.disabled ? "" : serializeRules(rules, depth);
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      const css = readSheet(sheet, 0);
      if (css) chunks.push(sheet.media.length ? "@media " + sheet.media.mediaText + "{" + css + "}" : css);
    }
    return chunks.length ? countText(chunks.join("\n")) : "";
  };

  const setStylesheet = (parent: Element, ns: string, css: string) => {
    if (!css) return;
    const style = output.createElementNS(ns, "style");
    const sections = css.split("]]>");
    for (const [index, part] of sections.entries()) {
      style.append(output.createCDATASection((index > 0 ? ">" : "") + part + (index < sections.length - 1 ? "]]" : "")));
    }
    parent.prepend(style);
  };

  const copyAttributes = (source: Element, target: Element) => {
    for (const attr of source.attributes) {
      const name = attr.localName.toLowerCase();
      const isHref = attr.namespaceURI === "http://www.w3.org/1999/xlink" && name === "href";
      if (attr.namespaceURI === xmlNS && (name === "lang" || name === "space")) {
        target.setAttributeNS(xmlNS, "xml:" + name, countText(attr.value));
        continue;
      }
      if ((!isHref && attr.namespaceURI) || (isHref && source.hasAttribute("href"))
          || name.startsWith("on") || !/^[a-z_][a-z0-9_.-]*$/i.test(name)) continue;
      if (["is", "style", "srcdoc", "autofocus", "autoplay", "form", "target", "download"].includes(name)) continue;

      if (urlAttributes.has(name)) {
        const url = attr.value.trim();
        const raster = (name === "src" && target.localName === "img")
          || (name === "href" && ["image", "feImage"].includes(target.localName));
        if (raster && rasterUrl.test(url)) target.setAttribute(name, countText(url));
        else if (name === "href" && fragmentUrl.test(url)) target.setAttribute("href", countText(url));
        else if (raster || name === "srcset") warnings.add("svg-assets-omitted");
        continue;
      }
      if (safeCssValue(attr.value)) target.setAttribute(attr.localName, countText(attr.value));
      else warnings.add("svg-assets-omitted");
    }
    const style = "style" in source ? serializeDeclarations((source as HTMLElement | SVGElement).style) : "";
    if (style) target.setAttribute("style", countText(style));
  };

  const copyElement = (source: Element, depth: number): Element | null => {
    if (++nodes > 30_000 || depth > 120) throw new Error("DOM exceeds the SVG snapshot limit");
    const { namespaceURI: ns, localName: tag } = source;
    if ((ns !== htmlNS && ns !== svgNS) || ignoredTags.has(tag.toLowerCase()) || !/^[a-z][a-z0-9_-]*$/i.test(tag)) return null;
    if (ns === svgNS && ["animate", "animateTransform", "animateColor", "set"].includes(tag)
        && !animatedAttributes.has(source.getAttribute("attributeName") ?? "")) return null;

    if (source instanceof HTMLCanvasElement) {
      try {
        canvasPixels += source.width * source.height;
        if (canvasPixels > 4_000_000) throw new Error("Canvas exceeds raster budget");
        const data = source.toDataURL("image/png");
        if (!rasterUrl.test(data)) throw new Error("Canvas has no image");
        const target = output.createElementNS(htmlNS, "img");
        copyAttributes(source, target);
        const style = getComputedStyle(source);
        target.setAttribute("style", (target.getAttribute("style") ?? "") + "width:" + style.width
          + ";height:" + style.height + ";display:" + style.display + ";");
        target.setAttribute("src", countText(data));
        target.setAttribute("alt", "");
        warnings.add("canvas-rasterized");
        return target;
      } catch {
        warnings.add("canvas-omitted");
        return null;
      }
    }

    const target = output.createElementNS(ns, tag);
    copyAttributes(source, target);
    if (source instanceof HTMLImageElement && rasterUrl.test(source.currentSrc)) {
      target.setAttribute("src", countText(source.currentSrc));
    }
    if (source instanceof HTMLInputElement) {
      target.removeAttribute("checked");
      if (source.checked) target.setAttribute("checked", "checked");
      if (source.type !== "file" && source.type !== "password") target.setAttribute("value", countText(source.value));
      else target.removeAttribute("value");
    }
    if (source instanceof HTMLOptionElement) {
      target.removeAttribute("selected");
      if (source.selected) target.setAttribute("selected", "selected");
    }
    if (source instanceof HTMLTextAreaElement) target.textContent = countText(source.value);
    else copyChildren(source, target, depth);
    return target;
  };

  const copyChildren = (source: Element, target: Element, depth: number) => {
    for (const child of source.childNodes) {
      if (child instanceof Element) {
        const copy = copyElement(child, depth + 1);
        if (copy) target.append(copy);
      } else if (child.nodeType === Node.TEXT_NODE) {
        target.append(output.createTextNode(countText(child.textContent ?? "")));
      }
    }
  };

  const findPrimarySvg = (): SVGSVGElement | null => {
    let container: Element = document.body;
    for (let depth = 0; container && depth < 6; depth++) {
      const children = [...container.childNodes].filter((child) => (
        child instanceof Element ? !ignoredTags.has(child.localName.toLowerCase()) : child.nodeType === Node.TEXT_NODE && child.textContent?.trim()
      ));
      if (children.length !== 1) break;
      const [sole] = children;
      if (sole instanceof SVGSVGElement) return sole;
      if (!(sole instanceof HTMLElement) || !["div", "main", "section", "article", "center", "figure"].includes(sole.localName)) break;
      container = sole;
    }
    return null;
  };

  const primary = findPrimarySvg();
  const kind = primary ? "native-svg" : "foreign-object";
  if (!primary) warnings.add("foreign-object");
  if (document.scripts.length || document.querySelector("svg script")) warnings.add("js-animation-omitted");
  const css = collectStyles(!primary);
  let height: number;
  if (primary) {
    const rect = primary.getBoundingClientRect();
    width = Math.max(1, Math.min(width, Math.ceil(rect.width || width)));
    height = Math.max(1, Math.min(maxHeight, Math.ceil(rect.height || 600)));
    copyAttributes(primary, svg);
    copyChildren(primary, svg, 0);
    // Keep inherited CSS variables when the SVG is removed from its HTML wrappers.
    const computed = getComputedStyle(primary);
    for (const name of Array.from(computed)) {
      if (!name.startsWith("--") || svg.style.getPropertyValue(name)) continue;
      const value = computed.getPropertyValue(name);
      if (safeCssValue(value)) svg.style.setProperty(name, countText(value));
    }
    svg.style.setProperty("width", width + "px", "important");
    svg.style.setProperty("height", height + "px", "important");
    setStylesheet(svg, svgNS, css);
  } else {
    const root = document.documentElement;
    height = Math.max(120, Math.min(maxHeight, Math.ceil(Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0))));
    const foreignObject = output.createElementNS(svgNS, "foreignObject");
    foreignObject.setAttribute("width", String(width));
    foreignObject.setAttribute("height", String(height));
    const html = output.createElementNS(htmlNS, "html");
    copyAttributes(root, html);
    html.setAttribute("inert", "");
    const head = output.createElementNS(htmlNS, "head");
    setStylesheet(head, htmlNS, css);
    html.append(head, document.body ? copyElement(document.body, 0)! : output.createElementNS(htmlNS, "body"));
    foreignObject.append(html);
    svg.append(foreignObject);
  }

  const background = [document.body, document.documentElement].filter((element) => element !== null)
    .map((element) => getComputedStyle(element).backgroundColor)
    .find((color) => color !== "transparent" && color !== "rgba(0, 0, 0, 0)");
  if (!svg.style.background) svg.style.backgroundColor = background ?? "#ffffff";
  if (!svg.hasAttribute("viewBox")) svg.setAttribute("viewBox", "0 0 " + width + " " + height);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  return { kind, width, height, warnings: [...warnings], svg: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" + new XMLSerializer().serializeToString(svg) };
}
