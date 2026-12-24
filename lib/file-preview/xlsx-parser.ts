import { open } from "node:fs/promises";
import JSZip from "jszip";
import { XLSX_PREVIEW_MAX_BYTES } from "../file-types";
import { attr, child, children, OoxmlArchive, XmlLimitError, type XmlNode } from "./xml";
import { PreviewGrid, TABLE_COLUMNS, TABLE_ROWS, type WorkbookPreview } from "./table";

const MAX_ENTRIES = 4096;
const MAX_UNCOMPRESSED = 64 * 1024 * 1024;
const MAX_SHEETS = 256;
const MAX_CELLS = 50_000;
const MAX_RESPONSE = 1024 * 1024;

export class WorkbookError extends Error {
  constructor(readonly code: "PREVIEW_TOO_LARGE" | "PREVIEW_CORRUPT" | "PREVIEW_UNSUPPORTED" | "INVALID_SHEET") {
    super(code);
  }
}

function invalid(): never { throw new WorkbookError("PREVIEW_CORRUPT"); }
function unsupported(): never { throw new WorkbookError("PREVIEW_UNSUPPORTED"); }
function tooLarge(): never { throw new WorkbookError("PREVIEW_TOO_LARGE"); }

// Check the actual central directory before JSZip creates one object per entry.
// The shared OOXML reader also limits bytes while inflating each requested part.
function checkArchive(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString("hex") === "d0cf11e0a1b11ae1") unsupported(); // Encrypted Office / legacy XLS
  if (bytes.length < 22 || bytes.readUInt32LE() !== 0x04034b50) invalid();
  const end = bytes.lastIndexOf(Buffer.from("504b0506", "hex"));
  if (end < 0 || end + 22 > bytes.length || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) invalid();
  const count = bytes.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) tooLarge();
  let offset = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) || offset + bytes.readUInt32LE(end + 12) !== end) unsupported();
  let total = 0;
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) invalid();
    if ((bytes.readUInt16LE(offset + 8) & 1) || ![0, 8].includes(bytes.readUInt16LE(offset + 10))) unsupported();
    total += bytes.readUInt32LE(offset + 24);
    if (total > MAX_UNCOMPRESSED) tooLarge();
    const length = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString("utf8", offset + 46, offset + 46 + length);
    if (names.has(name) || /(^\/|\\|:|\0|(?:^|\/)\.{1,2}(?:\/|$))/.test(name)) invalid();
    if (/(?:^|\/)vbaProject\.bin$/i.test(name)) unsupported();
    names.add(name);
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  if (offset !== end) invalid();
}

function richText(node: XmlNode | null) {
  // Ignore phonetic annotations, links, embedded objects and formatting.
  return children(node).map(part => part.localName === "t" ? part.text
    : part.localName === "r" ? child(part, "t")?.text ?? "" : "").join("");
}

type DateKind = "date" | "datetime" | "time" | undefined;
function dateStyles(styles: XmlNode | null): DateKind[] {
  const custom = new Map<number, DateKind>();
  for (const format of children(child(styles, "numFmts"), "numFmt")) {
    const source = attr(format, "formatCode") ?? "";
    if (source.length > 1024) tooLarge();
    const code = source.split(";")[0]
      .replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").toLowerCase();
    const time = /[hs]/.test(code);
    const date = /[yd]/.test(code) || !time && code.includes("m");
    custom.set(Number(attr(format, "numFmtId")), date ? time ? "datetime" : "date" : time ? "time" : undefined);
  }
  return children(child(styles, "cellXfs"), "xf").map(xf => {
    const id = Number(attr(xf, "numFmtId"));
    if (custom.has(id)) return custom.get(id);
    if (id === 22) return "datetime";
    if ((id >= 18 && id <= 21) || id === 32 || id === 33 || id === 45 || id === 47) return "time";
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return "date";
    return undefined;
  });
}

function displayDate(raw: string, kind: DateKind, date1904: boolean) {
  const serial = Number(raw);
  if (!kind || !raw || !(serial >= 0 && serial < 2958466)) return raw;
  // Excel's 1900 date system includes the fictitious 29 February 1900.
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
  const iso = new Date(epoch + Math.round(serial * 86400000)).toISOString();
  const date = !date1904 && Math.floor(serial) === 60 ? "1900-02-29" : iso.slice(0, 10);
  const time = iso.slice(11, 19);
  return kind === "time" ? time : kind === "datetime" ? date + " " + time : date;
}

function index(value: string): number {
  if (!/^\d{1,8}$/.test(value)) invalid();
  return Number(value);
}

function readSheet(xml: XmlNode, strings: string[], styles: DateKind[], date1904: boolean) {
  const grid = new PreviewGrid();
  const data = child(xml, "sheetData");
  if (!data) invalid();
  let row = -1, count = 0;
  for (const record of children(data, "row")) {
    const explicitRow = attr(record, "r");
    const firstRef = attr(child(record, "c"), "r");
    const rowRef = explicitRow ?? firstRef?.match(/^[a-z]{1,3}([1-9]\d{0,6})$/i)?.[1];
    const current = rowRef === undefined ? row + 1 : index(rowRef) - 1;
    if (current <= row || current >= 1048576) invalid();
    row = current;
    let column = -1;
    for (const cell of children(record, "c")) {
      if (++count > MAX_CELLS) tooLarge();
      const ref = attr(cell, "r");
      if (ref !== undefined) {
        const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(ref);
        if (!match || Number(match[2]) !== row + 1) invalid();
        let col = 0;
        for (const char of match[1].toUpperCase()) col = col * 26 + char.charCodeAt(0) - 64;
        if (col - 1 <= column) invalid();
        column = col - 1;
      } else column++;
      if (column >= 16384) invalid();
      if (row >= TABLE_ROWS || column >= TABLE_COLUMNS) {
        grid.table.truncated = true;
        continue;
      }
      const type = attr(cell, "t") ?? "n";
      const formula = !!child(cell, "f");
      const raw = child(cell, "v")?.text;
      let value: string | null = raw ?? "";
      if (formula && !raw) value = null;
      else if (type === "inlineStr") value = richText(child(cell, "is"));
      else if (type === "s" && raw !== undefined) value = strings[index(raw)] ?? invalid();
      else if (type === "b" && raw) {
        if (!["0", "1", "true", "false"].includes(raw)) invalid();
        value = raw === "1" || raw === "true" ? "TRUE" : "FALSE";
      } else if (type === "n" && raw) {
        if (!Number.isFinite(Number(raw))) invalid();
        value = displayDate(raw, styles[index(attr(cell, "s") ?? "0")], date1904);
      } else if (!["s", "b", "n", "str", "d", "e"].includes(type)) unsupported();
      grid.add(row, column, value, formula);
    }
  }
  return grid.table;
}

async function parseWorkbook(bytes: Buffer, sheet: number, signal?: AbortSignal): Promise<WorkbookPreview> {
  checkArchive(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const archive = new OoxmlArchive(zip, signal);
  const root = await archive.readRels("");
  const path = root.byType.get("officeDocument") ?? (zip.file("_rels/.rels") ? invalid() : "xl/workbook.xml");
  const types = await archive.readXml("[Content_Types].xml", "Types");
  if (children(types).some(part => /macroEnabled|vbaProject/i.test(attr(part, "ContentType") ?? ""))) unsupported();
  const book = await archive.readXml(path, "workbook");
  if (!book) invalid();
  const rels = await archive.readRels(path);
  const sheets: { name: string; path: string }[] = [];
  const entries = children(child(book, "sheets"), "sheet");
  if (entries.length > MAX_SHEETS) tooLarge();
  for (const item of entries) {
    if ((attr(item, "state") ?? "visible") !== "visible") continue;
    const part = rels.byId.get(attr(item, "id") ?? "");
    const name = attr(item, "name");
    if (!part || !name || name.length > 255 || !zip.file(part.path)) invalid();
    if (part.type === "worksheet") sheets.push({ name, path: part.path });
  }
  if (!entries.length) invalid();
  if (!sheets.length) unsupported();
  if (!sheets[sheet]) throw new WorkbookError("INVALID_SHEET");
  const sharedPath = rels.byType.get("sharedStrings");
  const stylePath = rels.byType.get("styles");
  const strings = sharedPath ? children(await archive.readXml(sharedPath, "sst") ?? invalid(), "si").map(richText) : [];
  const styles = dateStyles(stylePath ? await archive.readXml(stylePath, "styleSheet") ?? invalid() : null);
  const date1904 = ["true", "1"].includes(attr(child(book, "workbookPr"), "date1904") ?? "");
  const xml = await archive.readXml(sheets[sheet].path, "worksheet");
  if (!xml) invalid();
  const result = { sheets: sheets.map(item => item.name), sheet, ...readSheet(xml, strings, styles, date1904) };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESPONSE) tooLarge();
  return result;
}

export async function previewWorkbook(path: string, sheet: string | null, signal?: AbortSignal) {
  if (sheet !== null && !/^(0|[1-9]\d{0,2})$/.test(sheet)) throw new WorkbookError("INVALID_SHEET");
  signal?.throwIfAborted();
  const file = await open(path, "r");
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) invalid();
    if (stat.size > XLSX_PREVIEW_MAX_BYTES) tooLarge();
    bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) invalid();
      offset += bytesRead;
    }
  } finally { await file.close(); }
  try {
    return await parseWorkbook(bytes, Number(sheet), signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof XmlLimitError) tooLarge();
    if (error instanceof WorkbookError) throw error;
    invalid();
  }
}
