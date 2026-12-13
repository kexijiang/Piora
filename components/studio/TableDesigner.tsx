"use client";

import { useState } from "react";
import { inferColumns, planRows, type ColumnPlan } from "@/lib/studio/table-design";
import { fieldTypes, type ImportPreview, type StudioApp } from "@/lib/studio/types";
import type { TableFile, TablePreset } from "@/lib/studio/tabular";
import { localId, post } from "./client";
import { fieldName } from "./labels";
import { useRequest, useStudio } from "./state";
import { TablePicker, TablePreview } from "./TablePicker";
import { Button, Choice, Heading, Notice, Problem, Title, s } from "./UI";
import v from "./table-designer.module.css";

type Preview = ImportPreview & { token:string; requestKey:string };

export function TableDesigner({preset}:{preset?:TablePreset}) {
  const { c, lang, go, toast } = useStudio();
  const [table, setTable] = useState<TableFile | undefined>(preset?.data);
  const [title, rename] = useState(preset?.title ?? "");
  const [columns, setColumns] = useState<ColumnPlan[]>(()=>preset ? inferColumns(preset.data,lang==="zh-CN") : []);
  const [dedup, skipDuplicates] = useState(false);
  const [preview, show] = useState<Preview>();
  const request = useRequest();
  const count = columns.filter(col=>col.kind!=="note" && col.kind!=="ignore").length;
  const choices = columns.filter(col=>col.kind==="choice");
  const valid = !!title.trim() && count>0 && count<=24;
  function invalidate() {
    show(undefined);
    request.setError("");
  }
  function select(value:TableFile|undefined, file:string, sheet?:string) {
    invalidate();
    setTable(value);
    rename((sheet || file.replace(/\.[^.]+$/,"")).trim().slice(0,80));
    setColumns(value ? inferColumns(value,lang==="zh-CN") : []);
    skipDuplicates(false);
  }
  function change(index:number, patch:Partial<ColumnPlan>) {
    invalidate();
    setColumns(old=>old.map((item,i)=>i===index ? {...item,...patch} : item));
  }
  function validate() {
    if (!table || !valid) return;
    void request.execute(async signal=>{
      const data = {...planRows(table,columns),trace:preset?.trace,language:lang,title:title.trim(),includeDuplicates:!dedup};
      return post<Omit<Preview,"requestKey">>("table.preview",data,signal);
    },result=>show({...result,requestKey:localId()}),false);
  }
  function create() {
    if (!table || !preview || !valid || preview.invalid || !preview.count) return;
    void request.execute(async signal=>post<StudioApp>("table.create",{
      ...planRows(table,columns),trace:preset?.trace,language:lang,title:title.trim(),includeDuplicates:!dedup,
      token:preview.token,requestKey:preview.requestKey,
    },signal),app=>{
      toast(c("已创建应用并导入 ","App created · ")+preview.count+c(" 条记录"," entries"));
      go({view:"app",id:app.id,tab:"entries"},true);
    });
  }
  return <div className={s.section}>
    <Title icon="chart" title={c("从表格创建应用","Create from a table")} subtitle={c(
      "把第一行作为表头，生成一个可以继续填写、筛选和汇总的应用。仅在本机读取，确认前不会写入。",
      "Use the first row as headings to create a form with filters and totals. Processing is local. Nothing is saved until confirmation.")} />
    <div className={s.box+" "+s.stack}>
      {preset ? <p className={s.hint}>{preset.data.rows.length}{c(" 条待核对。返回可更换行或调整内容。"," rows selected. Go back to change the selection or values.")}</p> :
        <TablePicker change={select} busy={request.busy} />}
      {table ? <label className={s.field}><span>{c("应用名称","App name")}</span>
        <input value={title} maxLength={80} disabled={request.busy} onChange={e=>{invalidate();rename(e.target.value);}} />
      </label> : <p className={s.hint}>{c("支持 Excel (.xlsx)、CSV 和 JSON 数组，每次选择一张表，最多 2 MiB、2,000 条记录。请先移除不想保留的内容。",
        "Choose an Excel (.xlsx) sheet, CSV or JSON array up to 2 MiB and 2,000 entries. Remove anything you want to keep out of the app.")}</p>}
    </div>
    {table && <>
      <div className={s.short}>
        <Heading actions={<span className={s.meta}>{c("已选字段","Selected fields")} · {count}/24</span>}>
          {c("核对字段","Review fields")}
        </Heading>
        {(count>24 || !count) && <Notice warning>{c("请使用「忽略」调整到 1 至 24 个字段。","Choose 1 to 24 fields. Select Ignore for the rest.")}</Notice>}
        <div className={s.list}>
          {columns.map((col,i)=>{
            const isField = col.kind!=="ignore" && col.kind!=="note";
            const header = table.headers[i] || c("无表头","No heading");
            return <div key={i} className={v.column} data-import-column={i}>
              <div className={s.grow}>
                <strong className={s.cut} title={header}>{i+1} · {header}</strong>
                <span className={s.meta+" "+s.cut} title={col.example}>{col.example || "—"}</span>
              </div>
              <input aria-label={c("字段名 ","Field name ")+(i+1)} value={col.name} maxLength={40} disabled={!isField || request.busy}
                onChange={e=>change(i,{name:e.target.value})} />
              <select aria-label={c("列类型 ","Column type ")+(i+1)} value={col.kind} disabled={request.busy}
                onChange={e=>change(i,{kind:e.target.value as ColumnPlan["kind"]})}>
                {fieldTypes.map(kind=><option key={kind} value={kind} disabled={kind==="choice" && !col.options}>
                  {fieldName(kind,c)}{kind==="choice" && col.options ? " · "+col.options.length : ""}
                </option>)}
                <option value="note">{c("记录备注","Entry note")}</option>
                <option value="ignore">{c("忽略","Ignore")}</option>
              </select>
            </div>;
          })}
        </div>
        {!!choices.length && <details className={s.shade}>
          <summary>{c("单选列可显示为看板，选项将随应用定义一起导出。查看选项","Choice columns enable a board. Review options included with the app definition.")}</summary>
          {choices.map((col,i)=><p className={s.hint} key={i}>{col.name} · {col.options?.join(" / ")}</p>)}
        </details>}
      </div>
      <div className={s.stack}>
        <Choice checked={dedup} disabled={request.busy} onChange={value=>{invalidate();skipDuplicates(value);}}>
          {c("跳过字段和备注完全一样的重复行","Skip rows with identical fields and notes")}
        </Choice>
        {preview && <TablePreview preview={preview} selected={preset?.selected} />}
        <Problem error={request.error} />
        <div className={s.row+" "+s.end}>
          <Button icon="check" disabled={!valid || request.busy} variant={preview ? "normal":"primary"} onClick={validate}>
            {c("核对数据","Validate data")}
          </Button>
          {preview && <Button variant="primary" icon="plus" onClick={create} disabled={!preview.count || !!preview.invalid || request.busy}>
            {c("创建并导入 ","Create and import ")}{preview.count}{c(" 条"," entries")}
          </Button>}
        </div>
      </div>
    </>}
  </div>;
}
