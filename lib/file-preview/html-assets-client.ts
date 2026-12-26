import { getFileApiUrl } from "../file-paths";
import { getImageMime } from "../file-types";

const assetRoot = "https://preview.invalid/local/";

/** Resolve URL syntax without exposing a local absolute path inside the frame. */
export function relativeHtmlAsset(reference: string, base = assetRoot): string | null {
  const value = reference.trim();
  if (!value || /^(?:[\\/#?]|[a-z][a-z\d+.-]*:)/i.test(value)) return null;
  try {
    const url = new URL(value.replaceAll("\\", "/"), base);
    if (!url.href.startsWith(assetRoot)) return null;
    const path = decodeURIComponent(url.pathname.slice("/local/".length));
    if (path.includes("\0") || /[:\\]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return null;
    return path;
  } catch { return null; }
}

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// An opaque sandbox cannot make authenticated file requests or read its parent's
// blob URLs. Resolve only static image and stylesheet references in the parent.
export async function prepareHtmlPreview(html: string, filePath: string, signal: AbortSignal): Promise<string> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const declaredBase = doc.querySelector("base[href]")?.getAttribute("href");
  const base = declaredBase ? new URL(declaredBase, assetRoot).href : assetRoot;
  if (!base.startsWith(assetRoot)) return html;
  const cache = new Map<string, Promise<Blob | null>>();
  let remaining = 24 * 1024 * 1024;
  let changed = false;
  const load = async (path: string): Promise<Blob | null> => {
    if (!remaining || signal.aborted) return null;
    let asset = cache.get(path);
    if (!asset) {
      if (cache.size >= 128) return null;
      asset = fetch(getFileApiUrl(filePath, "read", null, { htmlAsset: path }), { signal, cache: "no-store" })
        .then(response => response.ok ? response.blob() : null).catch(() => null);
      cache.set(path, asset);
    }
    const blob = await asset;
    if (!blob || signal.aborted) return null;
    if (blob.size > remaining) {
      remaining = 0;
      return null;
    }
    remaining -= blob.size;
    return blob;
  };
  const imageCache = new Map<string, Promise<string>>();
  const image = async (url: string, baseUrl: string) => {
    const path = relativeHtmlAsset(url, baseUrl);
    const type = path && getImageMime(path);
    if (!path || !type) return null;
    const blob = await load(path);
    if (!blob) return null;
    if (!imageCache.has(path)) imageCache.set(path, asDataUrl(blob.slice(0, blob.size, type)));
    return imageCache.get(path);
  };
  const cssUrls = async (source: string, baseUrl: string) => {
    const pattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*))\s*\)/gi;
    let result = "", end = 0;
    for (const match of source.matchAll(pattern)) {
      if (signal.aborted) break;
      const data = await image(match[1] ?? match[2] ?? match[3], baseUrl);
      if (!data) continue;
      result += source.slice(end, match.index) + 'url("' + data + '")';
      end = match.index + match[0].length;
    }
    return result + source.slice(end);
  };

  const elements = doc.querySelectorAll("img[src],link[rel~=stylesheet i][href],style,[style]");
  let next = 0;
  async function resolveElements() {
    while (next < elements.length && !signal.aborted) {
      const element = elements[next++];
      if (element.matches("img[src]")) {
        const data = await image(element.getAttribute("src")!, base);
        if (data) { element.setAttribute("src", data); changed = true; }
      } else if (element.matches("link[rel~=stylesheet i][href]")) {
        const href = element.getAttribute("href")!;
        const path = relativeHtmlAsset(href, base);
        if (path && /\.css$/i.test(path)) {
          const blob = await load(path);
          if (blob) {
            const css = await cssUrls(await blob.text(), new URL(href, base).href);
            element.setAttribute("href", await asDataUrl(new Blob([css], { type: "text/css;charset=utf-8" })));
            changed = true;
          }
        }
      } else if (element.matches("style")) {
        const css = await cssUrls(element.textContent ?? "", base);
        if (css !== element.textContent) { element.textContent = css; changed = true; }
      }
      const inline = element.getAttribute("style");
      if (inline) {
        const css = await cssUrls(inline, base);
        if (css !== inline) { element.setAttribute("style", css); changed = true; }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, elements.length) }, resolveElements));
  if (!changed) return html;
  return (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : "") + doc.documentElement.outerHTML;
}
