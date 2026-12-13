"use client";

import { useRef, useState } from "react";
import { decodeTable, MAX_TABLE_BYTES, parseTable, type SheetResult, type TableFile } from "@/lib/studio/tabular";
import type { ImportPreview } from "@/lib/studio/types";
import { post, readAsBase64 } from "./client";
import { localError } from "./labels";
import { CaptureButton } from "./CaptureButton";
import { useRequest, useStudio } from "./state";
import { Button, Notice, Problem, s } from "./UI";
import v from "./entries.module.css";

interface Props {
  appId?:string;
  busy: boolean;
  change: (table:TableFile|undefined,name:string,sheet?:string)=>void;
}

export function TablePicker({busy,change,appId}:Props) {
  const { c,go } = useStudio();
  const picker = useRef<HTMLInputElement>(null);
  const request = useRequest();
  const [file,update] = useState<File>();
  const [book,display] = useState<SheetResult>();
  const disabled = busy || request.busy;
  function choose(item:File, sheet=0) {
    if (disabled) return;
    change(undefined,item.name);
    update(item);
    display(undefined);
    void request.execute<SheetResult>(async signal => {
      if (item.size > MAX_TABLE_BYTES) throw new Error("Import data is too large");
      if (/\.xlsx$/i.test(item.name)) return post<SheetResult>("table.sheet",{
        content:await readAsBase64(item),sheet,
      },signal);
      const table = parseTable(decodeTable(new Uint8Array(await item.arrayBuffer())),item.name);
      return {sheets:[],selected:0,table,hidden:false,cached:0,missing:0};
    },result=>{
      display(result);
      change(result.table,item.name,result.sheets[result.selected]);
    },false);
  }
  return <div className={s.short}>
    <div className={s.row}>
      <input type="file" ref={picker} accept=".csv,.json,.xlsx" hidden aria-label={c("选择数据文件","Select data file")} onChange={event=>{
        const selected=event.target.files?.[0];
        event.target.value="";
        if (selected) choose(selected);
      }} />
      <Button icon="folder-open" disabled={disabled} onClick={()=>picker.current?.click()}>
        {request.busy ? c("正在读取…","Reading…") : c("选择文件","Choose file")}
      </Button>
      {!file && <Button icon="copy" disabled={disabled} onClick={()=>go({view:"paste",appId})}>{c("粘贴表格","Paste a table")}</Button>}
      {!file && appId && <CaptureButton title={c("粘贴文字","Pasted text")} appId={appId} disabled={disabled} />}
      {file && <span className={s.hint}>{file.name}{book?.table && " · "+book.table.rows.length+c(" 条"," rows")}</span>}
      {file && book && book.sheets.length>0 && <label className={s.row}>
        <span className={s.meta}>{c("工作表","Sheet")}</span>
        <select style={{width:"auto",maxWidth:"100%"}} aria-label={c("工作表","Sheet")} value={book.selected}
          disabled={disabled} onChange={event=>choose(file,Number(event.target.value))}>
          {book.sheets.map((title,index)=><option key={index} value={index}>{title}</option>)}
        </select>
      </label>}
    </div>
    <Problem error={request.error || (book?.error && localError(book.error,c))} />
    {book?.hidden && <p className={s.meta}>{c("已跳过隐藏的工作表、行或列。","Hidden sheets, rows or columns were skipped.")}</p>}
    {book && (book.cached>0 || book.missing>0) && <Notice warning>
      {c("公式不会运行。使用文件中的缓存值 ","Formulas do not run. Saved values used · ")}{book.cached}
      {c(" 个，缺少结果留空 "," · Missing results left blank · ")}{book.missing}{c(" 个。请核对数值。",". Check these values.")}
    </Notice>}
  </div>;
}

export function TablePreview({ preview, selected }: { preview:ImportPreview; selected?:number[] }) {
  const { c } = useStudio();
  const note=preview.sample.some(row=>row.note);
  const show=(text="")=>text.length<=100 ? text : <span title={text}>{text.slice(0,100)}…</span>;
  return <div className={s.short}>
    <h3>{c("可导入 ","Ready ")}{preview.count} · {c("重复 ","Duplicates ")}{preview.duplicates} · {c("无效 ","Invalid ")}{preview.invalid}</h3>
    {!!preview.invalid && <Notice warning>
      {selected ? c("请返回修改原行或重新对应列。本次没有写入任何记录。","Go back to fix the row, or adjust the mapping. No entries were saved.") :
        c("请先修正文件或重新对应列。本次没有写入任何记录。","Fix the file or adjust the mapping. No rows have been saved.")}
      {preview.errors.map(issue=><p key={issue.row}>{c("数据行 ","Data row ")}{selected?.[issue.row-1] ?? issue.row} · {localError(issue.message,c)}</p>)}
    </Notice>}
    {!!preview.sample.length && <div className={v.table+" "+v.preview} role="region" aria-label={c("导入预览","Import preview")} tabIndex={0}>
      <table>
        <thead><tr>{Object.keys(preview.sample[0].values).map(key=><th key={key}>{key}</th>)}{note && <th>{c("记录备注","Note")}</th>}</tr></thead>
        <tbody>{preview.sample.map((row,i)=><tr key={i}>
          {Object.entries(row.values).map(([key,value])=><td key={key}>{show(value)}</td>)}
          {note && <td>{show(row.note)}</td>}
        </tr>)}</tbody>
      </table>
    </div>}
  </div>;
}
