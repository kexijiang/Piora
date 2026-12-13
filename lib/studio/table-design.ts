import type { Field, FieldKind } from "./types.ts";
import { mapRows, type TableFile } from "./tabular.ts";
import { requireThat } from "./validation.ts";

export interface ColumnPlan {
  name: string;
  kind: FieldKind | "ignore" | "note";
  example: string;
  options?: string[];
}

/** Conservative inference for local data. Identifiers, leading zeroes and
 * long numbers are preserved as text. All suggested types remain editable. */
function infer(header:string, values:string[], options?:string[]):FieldKind {
  if (values.some(s=>/[\r\n]/.test(s) || s.length>500)) return "multiline";
  if (!values.length) return "text";
  if (values.every(v=>/^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().startsWith(v))) return "date";
  if (/(?:编号|编码|号码|电话|手机|邮编|账号|单号|序号|条码|证件|编号|(?:^|[_\s-])(?:id|tel|phone|zipcode|postal|code|sku|isbn)\b)/i.test(header)) return "text";
  if (values.every(v=>/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) && v.replace(/\D/g,"").length<=14)) return "number";
  if (options && options.length > 1 &&
    (/(?:分类|类型|状态|阶段|进度|优先级|部门|渠道|类别|status|stage|category|priority|type)/i.test(header) ||
      (options.length <= 12 && options.length * 2 <= values.length && options.every(v=>v.length<=28)))) return "choice";
  return "text";
}

export function inferColumns(table:TableFile, zh:boolean):ColumnPlan[] {
  const used = new Set<string>();
  const exported = table.dates && !table.headers.includes("@note") && table.dates.some(d => d != null);
  return table.headers.map((header,index) => {
    let name = header.replace(/[{}\p{Cc}]/gu," ").trim().replace(/^@+/,"").trim().slice(0,40).trim();
    if (!name || name in Object.prototype) name = (zh ? "列 " : "Column ")+(index+1);
    const base = name;
    for (let n=2;used.has(name);n++) name=base.slice(0,36)+" "+n;
    used.add(name);
    const values = table.rows.map(row=>row[index]).filter(v=>!!v.trim());
    const choices = [...new Set(values)];
    const options = choices.length && choices.length<=40 &&
      choices.every(v=>v.length<=120 && v.trim()===v && !/[\r\n]/.test(v)) ? choices : undefined;
    let kind:ColumnPlan["kind"] = infer(name,values,options);
    if (header==="@note" && index===table.headers.length-1 && table.dates ||
      exported && index === table.headers.length-2 && ["Entry note","记录备注"].includes(header)) kind="note";
    else if (exported && (index===0 || index===table.headers.length-1)) kind="ignore";
    return {name,kind,options,example:values[0]?.slice(0,90) ?? ""};
  });
}

export function planRows(table:TableFile, columns:ColumnPlan[]) {
  requireThat(columns.length===table.headers.length,"Column mapping changed");
  const fields:Field[] = [], mapping:number[] = [];
  let note = -1;
  for (const [i,col] of columns.entries()) {
    if (col.kind==="ignore") continue;
    if (col.kind==="note") {
      requireThat(note<0,"Select only one note column");
      note=i;
      continue;
    }
    fields.push({name:col.name.trim(),kind:col.kind,...(col.kind==="choice" && {choices:col.options})});
    mapping.push(i);
  }
  requireThat(fields.length && fields.length<=24,"Select between 1 and 24 fields");
  requireThat(fields.every(f=>f.name) && new Set(fields.map(f=>f.name)).size===fields.length,"Use unique column names");
  mapping.push(note);
  return {fields,rows:mapRows(table,fields,mapping),mapping};
}
