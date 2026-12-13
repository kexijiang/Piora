import { layoutReport, type RenderedReport, type RunText } from "./report.ts";
import { MAX_COLUMNS, MAX_ROWS, MAX_TABLE_BYTES, parseCSV, type TableFile } from "./tabular.ts";
import { requireThat, str } from "./validation.ts";

export interface TextTable {
  title:string;
  data:TableFile;
  uneven?:boolean;
}
export type PasteFormat = "markdown" | "tsv" | "csv";

const plain = (spans:RunText[]) => spans.map(span=>span.text).join("");

/** Derive cells from the same bounded document the user reads. In particular
 * escaped pipes, controls in code fences and inline emphasis are not CSV.
 * No clipboard, browser, HTML or external reference resolution occurs here. */
export function reportTables(report:RenderedReport):TextTable[] {
  const tables:TextTable[]=[];
  let title="";
  for (const block of report.blocks) {
    if (block.type==="heading") title=plain(block.spans).replace(/\s+/gu," ").trim().slice(0,80);
    if (block.type!=="table" || block.rows.length<2) continue;
    const width=Math.max(...block.rows.map(row=>row.length));
    const [headers,...rows]=block.rows.map(row=>Array.from({length:width},(_,i)=>plain(row[i] ?? [])));
    tables.push({title,data:{headers,rows},uneven:block.rows.some(row=>row.length!==width)});
  }
  return tables;
}

export function parsePastedTable(text:string, format:PasteFormat):TextTable[] {
  requireThat(!!text.trim() && !text.includes("\0"),"Invalid import file");
  if (format==="markdown") {
    requireThat(text.length<=24_000,"longMarkdownTable");
    const tables=reportTables(layoutReport(text));
    requireThat(tables.length,"noTextTable");
    return tables;
  }
  requireThat(text.length<=MAX_TABLE_BYTES && new TextEncoder().encode(text).length<=MAX_TABLE_BYTES,"Import data is too large");
  const [first,...rows]=parseCSV(text,format==="tsv" ? "\t" : ",");
  requireThat(first && rows.length && rows.length<=MAX_ROWS,"Select between 1 and 2,000 entries");
  requireThat(first.length>0 && first.length<=MAX_COLUMNS && rows.every(row=>row.length===first.length),"pasteColumns");
  return [{title:"",data:{headers:first.map(s=>str(s,250,false).trim()),rows}}];
}
