import type { Field, IncomingEntry } from "./types.ts";
import { object, requireThat, str } from "./validation.ts";

export interface TableFile { headers: string[]; rows: string[][]; dates?: (number | undefined)[] }
export interface SheetResult {
  sheets: string[];
  selected: number;
  table?: TableFile;
  error?: string;
  cached: number;
  missing: number;
  hidden: boolean;
}
export const MAX_ROWS = 2000;
export const MAX_COLUMNS = 96;
export const MAX_TABLE_BYTES = 2 * 1024 * 1024;
export function decodeTable(bytes:Uint8Array) {
  requireThat(bytes.length <= MAX_TABLE_BYTES,"Import data is too large");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
  catch { return new TextDecoder("gb18030",{fatal:true}).decode(bytes); }
}
/** RFC-style quoting, including embedded newlines and doubled quotes. A broken
 * record fails the whole parse instead of shifting cells into a different field. */
export function parseCSV(text:string, separator:","|"\t" = ","): string[][] {
  const result:string[][] = [];
  let row:string[] = [], value = "", quotes = false, quoted = false;
  const cell = () => {
    requireThat(row.length < MAX_COLUMNS,"Too many columns");
    row.push(value);
    quoted = false;
    value = "";
  };
  function line() {
    cell();
    if (row.length > 1 || row[0].trim()) result.push(row);
    requireThat(result.length <= MAX_ROWS+1,"Select between 1 and 2,000 entries");
    row = [];
  }
  const body = text.replace(/^\uFEFF/,"");
  for (let i=0;i<body.length;i++) {
    const ch = body[i];
    if (quotes) {
      if (ch !== '"') value += ch;
      else if (body[i+1] === '"') { value += '"'; i++; }
      else { quotes = false; quoted = true; }
    } else if (ch === separator) cell();
    else if (ch === "\n" || ch === "\r") {
      line();
      if (ch === "\r" && body[i+1] === "\n") i++;
    } else if (ch === '"' && !value && !quoted) quotes = true;
    else {
      requireThat(ch !== '"' && !quoted,"Invalid CSV quotes");
      value += ch;
    }
    requireThat(value.length <= 48000,"Imported cell is too long");
  }
  requireThat(!quotes,"Invalid CSV quotes");
  if (value || row.length || quoted) line();
  return result;
}

function scalar(value:unknown) {
  if (value == null) return "";
  requireThat(["string","number","boolean"].includes(typeof value),"Select a flat table of text and numbers");
  return str(String(value),48000,false);
}
function parseJSON(text:string): TableFile {
  let raw:unknown;
  try { raw = JSON.parse(text); } catch { throw new Error("Invalid JSON table"); }
  requireThat(Array.isArray(raw) && raw.length && raw.length <= MAX_ROWS,"Select between 1 and 2,000 entries");
  const data = raw.map(object);
  const exported = data.every(r => r.values && typeof r.values === "object" && !Array.isArray(r.values));
  const records = exported ? data.map(r=>object(r.values)) : data;
  const columns = new Set<string>();
  for (const row of records) {
    for (const field of Object.keys(row)) {
      columns.add(str(field,250));
      requireThat(columns.size <= MAX_COLUMNS-1,"Too many columns");
    }
  }
  const headers = [...columns];
  const rows = records.map((row,i) => [
    ...headers.map(h=>Object.hasOwn(row,h) ? scalar(row[h]) : ""),
    ...(exported ? [scalar(data[i].note)] : []),
  ]);
  return exported ? {
    headers:[...headers,"@note"],rows,dates:data.map(r=>typeof r.created === "number" ? r.created : undefined),
  } : {headers,rows};
}

export function parseTable(text:string, name:string):TableFile {
  requireThat(text.length <= MAX_TABLE_BYTES && !text.includes("\0"),"Invalid import file");
  if (/\.json$/i.test(name)) return parseJSON(text.replace(/^\uFEFF/,""));
  requireThat(/\.csv$/i.test(name),"Select CSV or JSON");
  const [first,...rows] = parseCSV(text);
  requireThat(first && rows.length,"Select between 1 and 2,000 entries");
  const headers = first.map(cell=>str(cell,250,false).trim());
  requireThat(rows.every(row=>row.length === headers.length),"CSV columns do not match the header");
  const exported = ["创建时间","Created"].includes(headers[0]) && ["更新时间","Updated"].includes(headers.at(-1) ?? "");
  const dates = exported ? rows.map(row => {
    const date = Date.parse(row[0]);
    return Number.isFinite(date) && new Date(date).toISOString() === row[0] ? date : undefined;
  }) : undefined;
  return {headers,rows,dates};
}

/** Columns are mapped by index to handle files with duplicate headings. A
 * missing field is omitted, letting input validation apply the app default. */
export interface TableTrace {
  runId:string;
  revision:number;
  table:number;
  selected:number[];
}
export interface TablePreset {
  title:string;
  data:TableFile;
  selected:number[];
  trace?:TableTrace;
  destination?:{appId:string;revision:number};
}
export function suggestMapping(file:TableFile, fields:Field[]) {
  const columns = fields.map(f => file.headers.indexOf(f.name));
  const note = file.headers.findLastIndex((name,i) => ["@note","记录备注","Entry note"].includes(name) && !columns.includes(i));
  return [...columns,note];
}
export function mapRows(file:TableFile, fields:Field[], mapping:number[], keepDates=true): IncomingEntry[] {
  let length = 0;
  return file.rows.map((row,i) => {
    const values = Object.fromEntries(fields.flatMap((field,j) => mapping[j] >= 0 ? [[field.name,row[mapping[j]]]] : []));
    const entry = {values,note:row[mapping[fields.length]] ?? "",created:keepDates ? file.dates?.[i] : undefined};
    length += new TextEncoder().encode(JSON.stringify(entry)).length;
    requireThat(length < 2000000,"Import data is too large");
    return entry;
  });
}
