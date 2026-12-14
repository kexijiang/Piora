import sax, { type Tag } from "sax";
import { amountText, decimalValue } from "./decimal.ts";
import { MAX_TEXT } from "./library.ts";
import { parts } from "./office.ts";
import { MAX_COLUMNS, MAX_ROWS, type SheetResult } from "./tabular.ts";
import { integer, requireThat, str, StudioError } from "./validation.ts";

type Attributes = Tag["attributes"];
type Sheet = { title: string; xml: string };
type Workbook = { sheets: Sheet[]; hidden: boolean; strings: string[]; styles: string[]; macDates: boolean };

const local = (name: string) => name.slice(name.lastIndexOf(":") + 1);
const yes = (text?: string) => text === "1" || text === "true";

function xml(text: string, enter: (tag: string, attr: Attributes) => void,
  exit?: (tag: string) => void, value?: (text: string) => void) {
  const reader = sax.parser(true);
  reader.onopentag = tag => enter(local(tag.name), tag.attributes as Attributes);
  if (exit) reader.onclosetag = tag => exit(local(tag));
  if (value) reader.ontext = reader.oncdata = value;
  reader.write(text).close();
}

function sharedStrings(text?: string) {
  const strings: string[] = [];
  if (!text) return strings;
  let value = "", writing = false, phonetic = false;
  xml(text, tag => {
    if (tag === "si") value = "";
    if (tag === "rPh") phonetic = true;
    writing = tag === "t" && !phonetic;
  }, tag => {
    writing = false;
    if (tag === "rPh") phonetic = false;
    if (tag === "si") {
      requireThat(strings.length < 250_000,"Too many shared values");
      strings.push(value);
    }
  }, part => { if (writing) value += part; });
  return strings;
}

function formats(text?:string) {
  const styles:string[] = [];
  if (!text) return styles;
  const custom = new Map<string,string>();
  let inCellStyles = false;
  xml(text, (tag,a) => {
    if (tag === "numFmt" && a.formatCode) custom.set(a.numFmtId,a.formatCode);
    if (tag === "cellXfs") inCellStyles = true;
    if (inCellStyles && tag === "xf") {
      const raw = custom.get(a.numFmtId) ?? "";
      const code = raw.replace(/"[^"]*"|\\.|_\S|\[[^\]]*\]/g,"").split(";")[0];
      const id = Number(a.numFmtId);
      const date = (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58) ||
        /[yd]/i.test(code);
      styles.push(date ? "date" : /^0{2,32}$/.test(raw) ? raw : "");
    }
  }, tag => { if (tag === "cellXfs") inCellStyles = false; });
  return styles;
}

/** Only internal worksheet members already selected from the ZIP can supply
 * a sheet. Do not resolve links, calculate formulas or open external files. */
async function workbook(bytes:Buffer): Promise<Workbook> {
  const files = await parts(bytes,/^xl\/(?:sharedStrings|styles|workbook|worksheets\/sheet\d+)\.xml$|^xl\/_rels\/workbook\.xml\.rels$/);
  const meta = files.get("xl/workbook.xml");
  const links = files.get("xl/_rels/workbook.xml.rels");
  const sheets:Sheet[] = [];
  let hidden = false, macDates = false;
  if (meta) {
    const targets = new Map<string,string>();
    if (links) xml(links, (tag,a) => {
      if (tag !== "Relationship" || a.TargetMode === "External") return;
      const match = /^(?:\/?xl\/)?(worksheets\/sheet\d+\.xml)$/.exec(a.Target);
      if (match) targets.set(a.Id,"xl/"+match[1]);
    });
    const seen = new Set<string>();
    xml(meta,(tag,a) => {
      if (tag === "workbookPr") macDates = yes(a.date1904);
      if (tag !== "sheet") return;
      if (a.state && a.state !== "visible") { hidden = true; return; }
      const path = targets.get(a["r:id"] ?? a.id);
      if (!path || !files.has(path) || seen.has(path)) return;
      seen.add(path);
      sheets.push({title:str(a.name,160), xml:files.get(path)!});
    });
  } else {
    // Minimal exports from simple writers can omit workbook.xml.
    for (const [name, text] of files) {
      if (name.startsWith("xl/worksheets/")) sheets.push({title:name.slice(14,-4),xml:text});
    }
  }
  requireThat(sheets.length, "No visible worksheets");
  return { sheets, hidden, macDates, strings:sharedStrings(files.get("xl/sharedStrings.xml")), styles:formats(files.get("xl/styles.xml")) };
}

function numberText(raw:string, style:string | undefined, macDates:boolean) {
  // Spreadsheets can serialize small numeric cells as e.g. 1E-7. Expand
  // the decimal without a binary float so form validation can reuse it.
  // Shared and inline strings never enter this numeric reader.
  if (/[eE]/.test(raw)) {
    const value = decimalValue(raw);
    if (value) {
      const expanded = amountText(value);
      if (expanded.length <= 500) raw = expanded;
    }
  }
  if (!style || !/^\d+(?:\.\d+)?$/.test(raw)) return raw;
  if (style !== "date") return /^\d+$/.test(raw) ? raw.padStart(style.length,"0") : raw;
  const serial = Number(raw);
  if (serial > 2_957_003 || (!macDates && Math.floor(serial) === 60)) return raw;
  // Excel has a fictitious 1900-02-29. Do not map it to a real calendar day.
  const base = macDates ? Date.UTC(1904,0,1) : Date.UTC(1899,11,serial < 60 ? 31 : 30);
  const iso = new Date(base + Math.round(serial * 86_400_000)).toISOString();
  return Number.isInteger(serial) ? iso.slice(0,10) : iso.slice(0,-1).replace(/\.000$/,"").replace("T"," ");
}

function column(ref:string) {
  const match = /^([A-Z]{1,3})[1-9]\d*$/.exec(ref);
  requireThat(match,"Invalid spreadsheet cell");
  let value = 0;
  for (const letter of match[1]) value = 26 * value + letter.charCodeAt(0) - 64;
  return integer(value,1,16_384) - 1;
}

function scan(book:Workbook, sheet:Sheet, row: (cells:Map<number,string>) => void) {
  const hiddenColumns = new Uint8Array(16_384);
  const stats = {cached:0,missing:0,hidden:book.hidden};
  let col = -1, hidden = false, cell:Attributes|undefined, text = "", writing = false, sum = 0;
  let formula = false, phonetic = false;
  const cells = new Map<number,string>();
  xml(sheet.xml,(tag,a) => {
    if (tag === "col" && yes(a.hidden)) {
      const first = integer(Number(a.min),1,16_384);
      hiddenColumns.fill(1,first-1,integer(Number(a.max),first,16_384));
      stats.hidden = true;
    }
    if (tag === "row") {
      col = -1; hidden = yes(a.hidden);
      if (hidden) stats.hidden = true;
    }
    if (tag === "c") {
      col = a.r ? column(a.r) : col+1;
      requireThat(col < 16_384,"Invalid spreadsheet cell");
      cell = !hidden && !hiddenColumns[col] ? a : undefined;
      text = ""; formula = false;
    }
    if (tag === "rPh") phonetic = true;
    if (tag === "f") formula = true;
    writing = !!cell && (tag === "v" || (tag === "t" && !phonetic));
  },tag => {
    writing = false;
    if (tag === "rPh") phonetic = false;
    if (tag === "c" && cell) {
      if (formula) {
        if (text) stats.cached++;
        else stats.missing++;
      }
      if (text && cell.t === "s") {
        const index = integer(Number(text),0,book.strings.length-1);
        text = book.strings[index];
      } else if (text && cell.t === "b") text = yes(text) ? "TRUE" : "FALSE";
      else if (text && (!cell.t || cell.t === "n")) text = numberText(text,book.styles[Number(cell.s ?? 0)],book.macDates);
      if (text && cell.t && ["s","str","inlineStr"].includes(cell.t)) {
        // A single pass preserves literal sequences escaped as _x005F_x0041_.
        text = text.replace(/_x([\da-f]{4})_/gi,(_,value) => String.fromCharCode(parseInt(value,16)));
      }
      sum += text.length + 1;
      requireThat(sum <= MAX_TEXT, "Worksheet exceeds the text limit");
      requireThat(!cells.has(col),"Invalid spreadsheet cell");
      if (text) cells.set(col,text);
      cell = undefined;
    }
    if (tag === "row") {
      if (cells.size) row(cells);
      cells.clear();
    }
  },part => { if (writing) text += part; });
  return stats;
}

export async function excelText(file:Buffer) {
  const book = await workbook(file);
  const lines:string[] = [];
  let size = 0;
  for (const sheet of book.sheets) {
    const content:string[] = [];
    scan(book,sheet,cells => {
      const line = [...cells.values()].join("\t");
      size += line.length + 1;
      requireThat(size <= MAX_TEXT, "Workbook exceeds the text limit");
      content.push(line);
    });
    if (content.length) lines.push("["+sheet.title+"]\n"+content.join("\n"));
  }
  return lines.join("\n\n");
}

export async function worksheet(file:Buffer, selected=0):Promise<SheetResult> {
  const book = await workbook(file);
  const sheet = book.sheets[integer(selected,0,book.sheets.length-1)];
  const sheets = book.sheets.map(item => item.title);
  const rows:Map<number,string>[] = [];
  const columns = new Set<number>();
  try {
    const stats = scan(book,sheet,cells => {
      requireThat(rows.length <= MAX_ROWS,"Select between 1 and 2,000 entries");
      for (const key of cells.keys()) columns.add(key);
      requireThat(columns.size <= MAX_COLUMNS,"Too many columns");
      rows.push(new Map(cells));
    });
    requireThat(rows.length > 1,"Select between 1 and 2,000 entries");
    const ordered = [...columns].sort((a,b)=>a-b);
    const [first,...data] = rows.map(cells => ordered.map(key=>cells.get(key) ?? ""));
    const headers = first.map(cell=>str(cell,250,false).trim());
    return {sheets,selected,table:{headers,rows:data},...stats};
  } catch (error) {
    // An empty cover sheet must not prevent selecting another worksheet.
    if (!(error instanceof StudioError)) throw error;
    return {sheets,selected,error:error.message,cached:0,missing:0,hidden:book.hidden};
  }
}
