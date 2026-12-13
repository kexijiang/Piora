import { createHash } from "node:crypto";
import { rememberChange, saveApp } from "./changes.ts";
import { transact, write } from "./database.ts";
import { tableOrigins } from "./table-origin.ts";
import { insertEntries, prepareEntries } from "./import-entries.ts";
import { MAX_TABLE_BYTES } from "./tabular.ts";
import { array, id, integer, object, option, parseSpec, requireThat, str } from "./validation.ts";

export async function sheetAction(input:Record<string,unknown>) {
  const bytes = Buffer.from(str(input.content, Math.ceil(MAX_TABLE_BYTES / 3)*4),"base64");
  requireThat(bytes.length && bytes.length<=MAX_TABLE_BYTES,"Import data is too large");
  const { worksheet } = await import("./workbook");
  return worksheet(bytes,integer(input.sheet ?? 0,0,127));
}

/** A data file may define field values only. Assemble the single local record
 * step here and ignore any caller-supplied tools, prompts and project grants. */
export function createTable(input:Record<string,unknown>, commit:boolean) {
  const language = option(input.language,["zh-CN","en"] as const);
  const zh = language === "zh-CN";
  const fields = array(input.fields,24,item=>{
    const {name,kind,choices} = object(item);
    requireThat(str(name,40).trim() === name,"Use unique column names");
    return {name,kind,choices};
  });
  requireThat(fields.length, "Select between 1 and 24 fields");
  const spec = parseSpec({
    title:input.title,fields,icon:"chart",
    description:zh ? "填写表单添加记录，在表格中浏览和汇总。" : "Add entries with the form, then review and summarize the table.",
    steps:[{kind:"record",title:zh ? "保存记录" : "Save entry",text:""}],
  });
  const token = createHash("sha256").update(JSON.stringify([spec,language,input.rows,input.includeDuplicates===true,input.mapping,input.trace])).digest("hex");
  if (!commit) {
    const origins=input.trace===undefined ? undefined : transact(db=>tableOrigins(db,spec,input));
    return {...prepareEntries(spec,input,undefined,origins).result,token};
  }
  requireThat(token===input.token,"Column mapping changed",409);
  const requestKey = id(input.requestKey);
  return write(db=>{
    const previous = db.prepare("SELECT 1 FROM submissions WHERE request=?").get("apps:"+requestKey);
    const app = saveApp(db,{spec,binding:{language},requestKey,token});
    if (!previous) {
      const batch=prepareEntries(spec,input,undefined,tableOrigins(db,spec,input));
      rememberChange(db,app,"import",insertEntries(db,app.id,batch));
    }
    return app;
  });
}
