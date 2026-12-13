"use client";

import { useState } from "react";
import type { ImportPreview, StudioApp } from "@/lib/studio/types";
import { mapRows, suggestMapping, type TableFile, type TablePreset } from "@/lib/studio/tabular";
import { localId, post } from "./client";
import { useRequest, useStudio } from "./state";
import { TablePicker, TablePreview } from "./TablePicker";
import { Action, Button, Choice, Heading, Notice, Problem, s } from "./UI";
import v from "./entries.module.css";

export function EntryImport({ app, close, done, preset }: {app:StudioApp;close:()=>void;done:()=>void;preset?:TablePreset}) {
  const { c,toast } = useStudio();
  const [table,setTable] = useState<TableFile | undefined>(preset?.data);
  const [mapping,setMapping] = useState<number[]>(()=>preset ? suggestMapping(preset.data,app.spec.fields) : []);
  const [preview,setPreview] = useState<ImportPreview & {requestKey:string}>();
  const [includeDuplicates,include] = useState(false);
  const [keepDates,keep] = useState(true);
  const request = useRequest();
  const fields = app.spec.fields;
  const hasDates = table?.dates?.some(value => value !== undefined);
  const unused = table?.headers.flatMap((name,i)=>mapping.includes(i) ? [] : [(i+1)+" · "+(name || "—")]) ?? [];
  function choose(value:TableFile|undefined) {
    setPreview(undefined);
    setTable(value);
    if (value) setMapping(suggestMapping(value,fields));
    include(false); keep(true);
  }
  function send(save:boolean) {
    if (!table || (save && !preview)) return;
    void request.execute(async signal => {
      const rows = mapRows(table,fields,mapping,keepDates);
      return post<ImportPreview>(save ? "entry.import" : "entry.preview",{
        appId:app.id,appRevision:app.revision,rows,mapping,trace:preset?.trace,includeDuplicates,
        ...(save && preview ? {snapshot:preview.snapshot,requestKey:preview.requestKey,token:preview.token} : {}),
      },signal);
    }, result => {
      if (save) {
        done();
        toast(result.recovered ? c("已找到上次导入回执，未重复写入。","Previous import found. No new rows were written.") :
          c("已导入 ","Imported ") + result.count + c(" 条记录"," entries"));
      } else setPreview({...result,requestKey:localId()});
    },save);
  }
  return <section className={s.box+" "+s.stack} data-import-table="">
    <Heading actions={<Action icon="close" label={c("关闭","Close")} disabled={request.busy} onClick={close} />}>
      {c("导入记录","Import entries")}
    </Heading>
    {preset ? <p className={s.hint}>{preset.data.rows.length}{c(" 条待核对。选择各字段对应的列，返回可更换行或改值。"," rows selected. Match each input to a column, or go back to edit rows.")}</p> : <>
    <p className={s.hint}>{c("选择带表头的 Excel、CSV 或 JSON 数组，最多 2 MiB、2,000 条。仅在本机核对，计算列会自动重算。",
      "Choose Excel, CSV with headers or a JSON array, up to 2 MiB and 2,000 entries. Local validation recalculates derived columns.")}</p>
    <TablePicker busy={request.busy} appId={app.id} change={value=>{ request.setError(""); choose(value); }} />
    </>}
    {table && <>
      <details open={!preview} className={s.shade}>
        <summary>{c("对应列","Match columns")}</summary>
        <div className={v.mapping}>
          {[...fields.map(f=>f.name),c("记录备注","Entry note")].map((name,i) =>
            <label key={i} className={s.field}>
              <span>{name}{fields[i]?.required ? " *" : ""}</span>
              <select value={mapping[i]} disabled={request.busy} onChange={e => {
                const column = Number(e.target.value);
                setPreview(undefined);
                setMapping(previous=>previous.map((v,j)=>j === i ? column : v));
              }}>
                <option value={-1}>{c("使用默认值","Use default")}</option>
                {table.headers.map((head,j)=><option key={j} value={j}>{(j+1)+" · "+(head==="@note" ? c("记录备注","Entry note") : head || "—")}</option>)}
              </select>
            </label>)}
        </div>
      </details>
      {unused.length>0 && <Notice>{c("下列源列不会写入","Excluded columns")} · {unused.join("、")}</Notice>}
      {hasDates && <Choice checked={keepDates} disabled={request.busy} onChange={v=>{keep(v);setPreview(undefined);}}>
        {c("保留原创建时间","Keep original creation dates")}
      </Choice>}
      <Choice checked={!includeDuplicates} disabled={request.busy} onChange={v=>{include(!v);setPreview(undefined);}}>
        {c("跳过参数和备注完全相同的记录，包括文件内的重复行","Skip identical inputs and notes, including duplicates in this file")}
      </Choice>
      {preview && <div className={s.short}>
        <TablePreview preview={preview} selected={preset?.selected} />
        <p className={s.meta}>{c("预览最多显示前 4 条。确认后只新增记录，已启用的记录变化规则仍会触发。下一次手动修改前可以撤销。",
          "Preview shows up to four entries. Import only adds rows and can trigger entry rules. Undo is available until your next manual edit.")}</p>
      </div>}
    </>}
    <Problem error={request.error} />
    {table && <div className={s.row}>
      <Button disabled={request.busy || !mapping.some(n=>n>=0)} variant={preview?"normal":"primary"} onClick={()=>send(false)}>
        {c("核对数据","Validate data")}
      </Button>
      {preview && <Button variant="primary" icon="import" disabled={!preview.count || !!preview.invalid || request.busy} onClick={()=>send(true)}>
        {c("确认导入 ","Import ")}{preview.count}{c(" 条"," entries")}
      </Button>}
      <Button disabled={request.busy} variant="plain" onClick={close}>{c("取消","Cancel")}</Button>
    </div>}
  </section>;
}
