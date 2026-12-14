import type { EntryPage, StudioApp } from "../types.ts";
import { requireThat } from "../validation.ts";
import { xml, packageOffice, relationships } from "./package.ts";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const styles = '<styleSheet xmlns="'+main+'">' +
  '<fonts count="2"><font><sz val="11"/><color rgb="FF1B3134"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
  '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  ['FF126E61','FFF1F7F6'].map(color=>'<fill><patternFill patternType="solid"><fgColor rgb="'+color+'"/><bgColor indexed="64"/></patternFill></fill>').join("")+'</fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  // Numeric cells have a small right inset so "35" and a neighboring
  // text cell are still distinct on a printout with grid lines hidden.
  '<cellXfs count="5">'+[0,2,3,0,3].map((fill,i)=>'<xf numFmtId="0" fontId="'+(i===1 ? 1 : 0)+'" fillId="'+fill+
    '" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"'+
    (i>=3 ? ' horizontal="right" indent="1"' : '')+'/></xf>').join("")+
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function column(i: number): string {
  return (i<26 ? "" : column(Math.floor(i/26)-1))+String.fromCharCode(65+i%26);
}
const letters = Array.from({length:128},(_,i)=>column(i));

export function cellValue(raw: string, numeric: boolean): string | number {
  // Preserve codes, precision beyond Excel's 15 significant digits, and
  // text beginning with = + - @. No imported content ever becomes a formula.
  if (numeric && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw) &&
      raw.replace(/[.-]/g,"").length <= 15 && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}
function cell(value: string | number, row:number, col:number) {
  const style = row===1 ? 1 : typeof value==="number" ? (row%2 ? 4 : 3) : (row%2 ? 2 : 0);
  const base = '<c r="'+letters[col]+row+'" s="'+style+'"';
  if (typeof value==="number") return base+' t="n"><v>'+value+'</v></c>';
  requireThat(value.length<=32767,"officeTooLarge",413);
  // In a SpreadsheetML string _xHHHH_ has a special meaning.
  const content = xml(value).replace(/_(?=x[0-9a-f]{4}_)/gi,"_x005F_").replace(/\r/g,"&#13;");
  return base+' t="inlineStr"><is><t xml:space="preserve">'+content+'</t></is></c>';
}

export type Row = (string | number)[];

// Measure the widest line up to the desired column width. Keep a short
// note column when all notes are empty, but leave room for CJK characters,
// the filter arrow and the digits in timestamps. Never shorten the values.
function lineWidth(value: string | number, cap: number) {
  let current = 0, width = 0;
  for (const token of String(value)) {
    if (token === "\n" || token === "\r") current = 0;
    else current += token === "\t" ? 4 : token.codePointAt(0)! > 255 ? 2 : 1;
    if (current >= cap) return cap;
    width = Math.max(width, current);
  }
  return width;
}

function printLayout(header: string[], rows: Row[], preferred: number[], filter: boolean) {
  const widths = preferred.map((limit, i) => {
    const min = Math.min(limit, filter ? 14 : 24);
    let width = Math.max(min, lineWidth(header[i], limit) + (filter ? 5 : 3));
    for (let r = 0; r < rows.length && width < limit; r++) {
      width = Math.max(width, lineWidth(rows[r][i], limit) + 3);
    }
    return Math.min(width, limit);
  });
  // Let long tables grow vertically and only spread exceptionally wide
  // ones across multiple pages, instead of shrinking 100+ columns to A4.
  const pages = Math.max(1, Math.ceil(widths.reduce((sum, n) => sum + n, 0) / 230));
  const lines = Math.max(1, ...header.map((label, i) =>
    Math.ceil(lineWidth(label, 240) / Math.max(1, widths[i] - (filter ? 5 : 3)))));
  return { widths, pages, headerHeight: Math.min(180, 28 + (lines - 1) * 17) };
}

function sheet(header: string[], rows: Row[], preferred: number[], autoFilter: boolean) {
  const { widths, pages, headerHeight } = printLayout(header, rows, preferred, autoFilter);
  const last = rows.length+1, dim = 'A1:'+letters[header.length-1]+last;
  const columns = widths.map((n,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+n+'" customWidth="1"/>');
  let chars = 0;
  const parts = [header,...rows].map((values,index)=>{
    const r = index+1;
    const line = '<row r="'+r+'"'+(r===1 ? ' ht="'+headerHeight+'" customHeight="1"' : '')+'>'+
      values.map((value,i)=>cell(value,r,i)).join("")+'</row>';
    chars += line.length;
    requireThat(chars<=22*1024*1024,"officeTooLarge",413);
    return line;
  });
  return '<worksheet xmlns="'+main+'"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'+
    '<dimension ref="'+dim+'"/><sheetViews><sheetView showGridLines="0" workbookViewId="0">'+
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'+
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'+
    '<sheetFormatPr defaultRowHeight="21"/><cols>'+columns.join("")+'</cols><sheetData>'+parts.join("")+'</sheetData>'+
    (autoFilter ? '<autoFilter ref="'+dim+'"/>' : '')+
    '<pageMargins left="0.35" right="0.35" top="0.6" bottom="0.6" header="0.2" footer="0.2"/>'+
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="'+pages+'" fitToHeight="0"/>'+
    '<headerFooter><oddFooter>&amp;LPIORA  ·  &amp;A&amp;R&amp;P / &amp;N</oddFooter></headerFooter></worksheet>';
}

export function excelFile(app:StudioApp,data:EntryPage,zh:boolean,signal?:AbortSignal) {
  const c = (cn:string,en:string)=>zh ? cn : en;
  const fields = app.spec.fields;
  const computed = app.spec.steps.flatMap(s=>s.column ? [s.column] : []);
  const keys = [...new Set([...fields.map(f=>f.name),...computed,...data.rows.flatMap(row=>Object.keys(row.values))])];
  const numbers = new Set([...computed,...fields.filter(f=>f.kind==="number").map(f=>f.name)]);
  const long = new Set(fields.filter(f=>f.kind==="multiline").map(f=>f.name));
  const meta = (label:string) => keys.includes(label) ? "Piora · "+label : label;
  const header = [meta(c("创建时间","Created")),...keys,meta(c("记录备注","Entry note")),meta(c("更新时间","Updated"))];
  requireThat(data.count>0 && data.count===data.rows.length,"No entries to export",409);
  requireThat(header.length<=letters.length && header.length*data.count<=220000,"officeTooLarge",413);
  const widths = [29,...keys.map(k=>long.has(k) ? 52 : numbers.has(k) ? 18 : 25),45,29];
  const rows: Row[] = data.rows.map(entry=>[
    new Date(entry.created).toISOString(),...keys.map(k=>cellValue(entry.values[k] ?? "",numbers.has(k))),
    entry.note,new Date(entry.updated).toISOString(),
  ]);

  const summary: Row[] = [
    [c("应用","App"),app.spec.title,"v"+app.revision],
    [c("导出记录数","Exported entries"),data.count,""],
    ...data.totals.map(t=>[t.name,t.sum,c("平均 ","Average ")+(typeof t.sum==="number" ? Number((t.sum/t.count).toPrecision(14)) : t.mean)]),
    ...(data.invalidTotals ?? []).map(name=>[name,"",c("非数值不计入汇总","Non-numeric entries excluded")]),
    ...data.groups.map(g=>[g.label,g.count,(g.count/data.count*100).toFixed(1)+"%"]),
  ];
  return workbookFile(zh ? "记录" : "Entries",header,rows,widths,summary,zh,signal);
}

/** Sheet names are fixed by Piora. User content is limited to passive cells. */
export function workbookFile(first:"记录"|"Entries"|"结果"|"Results",header:string[],rows:Row[],widths:number[],summary:Row[],zh:boolean,signal?:AbortSignal) {
  const c=(cn:string,en:string)=>zh ? cn : en;
  requireThat(["记录","Entries","结果","Results"].includes(first),"Invalid worksheet name");
  const second = c("汇总","Summary");
  const titles = [first, second].map((sheet, index) =>
    '<definedName name="_xlnm.Print_Titles" localSheetId="'+index+'">&apos;'+sheet+'&apos;!$1:$1</definedName>').join("");
  const workbook = '<workbook xmlns="'+main+'" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'+
    '<bookViews><workbookView activeTab="0"/></bookViews><sheets>'+
    '<sheet name="'+first+'" sheetId="1" r:id="rId1"/>'+
    '<sheet name="'+second+'" sheetId="2" r:id="rId2"/></sheets>'+
    '<definedNames>'+titles+'</definedNames></workbook>';
  return packageOffice("xl/workbook.xml",{
    "xl/workbook.xml":["spreadsheetml.sheet.main",workbook],
    "xl/worksheets/sheet1.xml":["spreadsheetml.worksheet",sheet(header,rows,widths,true)],
    "xl/worksheets/sheet2.xml":["spreadsheetml.worksheet",sheet([
      c("项目","Item"),c("内容或合计","Value or total"),c("说明","Details")],summary,[32,36,32],false)],
    "xl/styles.xml":["spreadsheetml.styles",styles],
  },relationships([["worksheet","worksheets/sheet1.xml"],["worksheet","worksheets/sheet2.xml"],["styles","styles.xml"]]),signal);
}
