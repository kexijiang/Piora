import { posix } from "node:path";
import type JSZip from "jszip";

/**
 * Lightweight, zero-dependency XML tree parser for OOXML documents.
 * Accepts only built-in entities and rejects declarations that can define others.
 */

export interface XmlNode {
  /** Full tag name including namespace prefix, e.g. `p:sp`. */
  name: string;
  /** Local tag name without namespace prefix, e.g. `sp`. */
  localName: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Concatenated direct text segments. */
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
};

const MAX_XML_DEPTH = 64;
const MAX_XML_NODES = 100_000;

function decodeXmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const hex = entity.startsWith("#x");
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      const valid = isWhitespace(code) || (code >= 32 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
      return valid ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED_ENTITIES, entity) ? NAMED_ENTITIES[entity] : match;
  });
}

function getLocalName(name: string): string {
  const colon = name.indexOf(":");
  return colon >= 0 ? name.slice(colon + 1) : name;
}

function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 58 || // :
    code === 95 || // _
    code === 45 || // -
    code === 46    // .
  );
}

export class XmlLimitError extends Error {}

export function parseXml(source: string, reportLimit = false): XmlNode | null {
  const len = source.length;
  let pos = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const root: XmlNode = { name: "#root", localName: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  let nodeCount = 0;
  let attributeCount = 0;

  while (pos < len) {
    const lt = source.indexOf("<", pos);
    if (lt < 0) {
      root.text += source.slice(pos);
      break;
    }

    if (lt > pos) {
      const text = decodeXmlEntities(source.slice(pos, lt));
      stack[stack.length - 1].text += text;
    }

    pos = lt;
    // Comment <!-- ... -->
    if (source.startsWith("<!--", pos)) {
      const end = source.indexOf("-->", pos + 4);
      if (end < 0) return null;
      pos = end + 3;
      continue;
    }
    // CDATA <![CDATA[ ... ]]>
    if (source.startsWith("<![CDATA[", pos)) {
      const end = source.indexOf("]]>", pos + 9);
      if (end < 0 || stack.length === 1) return null;
      stack[stack.length - 1].text += source.slice(pos + 9, end);
      pos = end + 3;
      continue;
    }
    // Processing instruction <? ... ?>
    if (source.startsWith("<?", pos)) {
      const end = source.indexOf("?>", pos + 2);
      if (end < 0) return null;
      pos = end + 2;
      continue;
    }
    if (source.startsWith("<!", pos)) return null;
    // Closing tag </name>
    if (source.charCodeAt(pos + 1) === 47) {
      const gt = source.indexOf(">", pos + 2);
      if (gt < 0 || stack.length === 1) return null;
      const closeName = source.slice(pos + 2, gt).trim();
      if (stack.at(-1)?.name !== closeName) return null;
      stack.pop();
      pos = gt + 1;
      continue;
    }

    // Opening tag <name attr="val" ...>
    pos++;
    const nameStart = pos;
    while (pos < len && isNameChar(source.charCodeAt(pos))) pos++;
    const name = source.slice(nameStart, pos);
    if (!name) return null;
    if (stack.length > MAX_XML_DEPTH || ++nodeCount > MAX_XML_NODES) {
      if (reportLimit) throw new XmlLimitError("XML exceeds the preview complexity limit");
      return null;
    }
    if (stack.length === 1 && root.children.length > 0) return null;

    const attrs: Record<string, string> = Object.create(null);
    let selfClosing = false;

    for (;;) {
      const whitespaceStart = pos;
      while (pos < len && isWhitespace(source.charCodeAt(pos))) pos++;
      const ch = source.charCodeAt(pos);
      if (ch === 62) { // >
        pos++;
        break;
      }
      if (ch === 47 && source.charCodeAt(pos + 1) === 62) { // />
        selfClosing = true;
        pos += 2;
        break;
      }
      if (pos >= len || pos === whitespaceStart) return null;

      const attrStart = pos;
      while (pos < len && isNameChar(source.charCodeAt(pos))) pos++;
      const attrName = source.slice(attrStart, pos);
      if (!attrName || Object.hasOwn(attrs, attrName)) return null;
      if (++attributeCount > 4 * MAX_XML_NODES) {
        if (reportLimit) throw new XmlLimitError("XML exceeds the preview attribute limit");
        return null;
      }
      while (pos < len && isWhitespace(source.charCodeAt(pos))) pos++;
      if (source.charCodeAt(pos++) !== 61) return null; // =
      while (pos < len && isWhitespace(source.charCodeAt(pos))) pos++;
      const quote = source.charCodeAt(pos++);
      if (quote !== 34 && quote !== 39) return null;
      const endQuote = source.indexOf(String.fromCharCode(quote), pos);
      if (endQuote < 0) return null;
      const value = source.slice(pos, endQuote);
      if (value.includes("<")) return null;
      attrs[attrName] = decodeXmlEntities(value);
      pos = endQuote + 1;
    }

    const node: XmlNode = {
      name,
      localName: getLocalName(name),
      attrs,
      children: [],
      text: "",
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return stack.length === 1 && !root.text.trim() ? root.children[0] ?? null : null;
}

export function child(node: XmlNode | null | undefined, localName: string): XmlNode | null {
  if (!node) return null;
  for (const c of node.children) {
    if (c.localName === localName) return c;
  }
  return null;
}

export function children(node: XmlNode | null | undefined, localName?: string): XmlNode[] {
  if (!node) return [];
  if (!localName) return node.children;
  return node.children.filter((c) => c.localName === localName);
}

export function descendants(node: XmlNode | null | undefined, localName: string): XmlNode[] {
  if (!node) return [];
  const results: XmlNode[] = [];
  const visit = (current: XmlNode) => {
    for (const c of current.children) {
      if (c.localName === localName) results.push(c);
      visit(c);
    }
  };
  visit(node);
  return results;
}

export function attr(node: XmlNode | null | undefined, name: string): string | undefined {
  if (!node) return undefined;
  if (Object.hasOwn(node.attrs, name)) return node.attrs[name];
  // Allow matching attributes by local name (e.g. `id` matches `r:id` or `r:embed`).
  const suffix = `:${name}`;
  for (const [key, value] of Object.entries(node.attrs)) {
    if (key.endsWith(suffix)) return value;
  }
  return undefined;
}

export function textContent(node: XmlNode | null | undefined): string {
  if (!node) return "";
  if (node.children.length === 0) return node.text;
  let out = node.text;
  for (const c of node.children) out += textContent(c);
  return out;
}

const MAX_XML_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 40 * 1024 * 1024;
const MAX_TOTAL_MEDIA_BYTES = 40 * 1024 * 1024;
const MAX_SINGLE_MEDIA_BYTES = 8 * 1024 * 1024;

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

interface PackagePart {
  type: string;
  path: string;
}

export interface PartRelationships {
  byId: Map<string, PackagePart>;
  byType: Map<string, string>;
  links: Map<string, string>;
}

function normalizeZipPath(target: string): string {
  if (target.includes("\0") || /[\\:?#]/.test(target) || target.startsWith("//")) return "";
  const parts: string[] = [];
  for (const part of target.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return "";
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function resolveRelTarget(partPath: string, target: string): string {
  return normalizeZipPath(target.startsWith("/") ? target : `${posix.dirname(partPath)}/${target}`);
}

function readBoundedEntry(entry: JSZip.JSZipObject, limit: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream("nodebuffer");
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks, size)));
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        // Pause JSZip's decompressor before discarding the stream.
        stream.pause();
        (stream as import("node:stream").Readable).destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
  });
}

export class OoxmlArchive {
  private remainingXmlBytes = MAX_TOTAL_XML_BYTES;

  constructor(private readonly zip: JSZip, private readonly signal?: AbortSignal) {}

  protected entry(partPath: string): JSZip.JSZipObject | null {
    this.signal?.throwIfAborted();
    const entry = this.zip.file(partPath);
    // JSZip rewrites dot segments in names. Only read entries with a canonical name.
    return entry?.unsafeOriginalName === partPath ? entry : null;
  }

  async readXml(partPath: string, rootName: string): Promise<XmlNode | null> {
    const entry = this.entry(partPath);
    if (!entry) return null;
    const buf = await readBoundedEntry(entry, Math.min(MAX_XML_BYTES, this.remainingXmlBytes));
    this.signal?.throwIfAborted();
    if (!buf) throw new XmlLimitError("Document XML exceeds the preview size limit");
    this.remainingXmlBytes -= buf.length;
    const encoding = buf[0] === 0xff && buf[1] === 0xfe ? "utf-16le"
      : buf[0] === 0xfe && buf[1] === 0xff ? "utf-16be" : "utf-8";
    const root = parseXml(new TextDecoder(encoding, { fatal: true }).decode(buf), true);
    if (root?.localName !== rootName) throw new Error("Invalid document XML part");
    return root;
  }

  async readRels(partPath: string): Promise<PartRelationships> {
    const rels: PartRelationships = { byId: new Map(), byType: new Map(), links: new Map() };
    const relsPath = posix.join(posix.dirname(partPath), "_rels", `${posix.basename(partPath)}.rels`);
    const root = await this.readXml(relsPath, "Relationships");
    for (const rel of children(root, "Relationship")) {
      const id = attr(rel, "Id");
      const target = attr(rel, "Target");
      const type = attr(rel, "Type")?.split("/").at(-1);
      const mode = attr(rel, "TargetMode") ?? "Internal";
      if (!id || !type || !target) continue;
      if (mode === "External" && type === "hyperlink") rels.links.set(id, target);
      if (mode !== "Internal") continue;
      const part = resolveRelTarget(partPath, target);
      if (!part) continue;
      rels.byId.set(id, { type, path: part });
      if (!rels.byType.has(type)) rels.byType.set(type, part);
    }
    return rels;
  }
}

export class PresentationArchive extends OoxmlArchive {
  readonly warnings = new Set<string>();
  readonly media: Record<string, string> = Object.create(null);
  private readonly mediaIds = new Map<string, string | null>();
  private remainingMediaBytes = MAX_TOTAL_MEDIA_BYTES;

  async readImages(rels: PartRelationships): Promise<Map<string, string>> {
    const images = new Map<string, string>();
    for (const [id, part] of rels.byId) {
      if (part.type !== "image") continue;
      const mediaId = await this.loadImage(part.path);
      if (mediaId) images.set(id, mediaId);
    }
    return images;
  }

  private async loadImage(partPath: string): Promise<string | null> {
    if (this.mediaIds.has(partPath)) return this.mediaIds.get(partPath) ?? null;
    this.mediaIds.set(partPath, null);
    const ext = posix.extname(partPath).slice(1).toLowerCase();
    if (!Object.hasOwn(IMAGE_MIME, ext)) {
      if (ext === "emf" || ext === "wmf") this.warnings.add("unsupportedVectorMedia");
      return null;
    }
    const entry = this.entry(partPath);
    if (!entry) return null;
    const limit = Math.min(MAX_SINGLE_MEDIA_BYTES, this.remainingMediaBytes);
    const bytes = limit > 0 ? await readBoundedEntry(entry, limit) : null;
    // Count the work spent on rejected parts against the same budget.
    this.remainingMediaBytes -= bytes?.length ?? limit;
    if (!bytes) {
      this.warnings.add("mediaBudgetExceeded");
      return null;
    }
    const mediaId = String(this.mediaIds.size);
    this.media[mediaId] = `data:${IMAGE_MIME[ext]};base64,${bytes.toString("base64")}`;
    this.mediaIds.set(partPath, mediaId);
    return mediaId;
  }
}
