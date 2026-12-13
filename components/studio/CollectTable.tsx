"use client";

import { useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { layoutReport, type RenderedReport } from "@/lib/studio/report";
import { MAX_ROWS, type TableFile, type TablePreset } from "@/lib/studio/tabular";
import { parsePastedTable, reportTables, type PasteFormat } from "@/lib/studio/text-tables";
import { CaptureButton } from "./CaptureButton";
import { EntryImport } from "./EntryImport";
import { TableDesigner } from "./TableDesigner";
import { localError } from "./labels";
import { usePageState, useStudio, type Page } from "./state";
import { Action, Button, Choice, Heading, Notice, Pager, Problem, Title, s } from "./UI";
import v from "./collect.module.css";

type Collection=Extract<Page,{view:"collect"}>;

export function UseTables({report,text,title,receipt,clipped,reader}:{
  reader?: RefObject<HTMLElement | null>;
  report?:RenderedReport;text?:string;title:string;receipt?:Collection["receipt"];clipped?:boolean;
}) {
  const {c,go}=useStudio();
  const tables=useMemo(()=>{
    if (report) return reportTables(report);
    if (text?.includes("|")) return reportTables(layoutReport(text));
    return [];
  },[report,text]);
  if (!tables.length) return text?.trim() ? <CaptureButton title={receipt ? title : c("对话片段","Chat excerpt")} text={text} clipped={clipped} reader={reader} /> : null;
  return <Button small icon="import" data-use-tables="" onClick={()=>go({view:"collect",tables,title,receipt,clipped})}>
    {c("提取表格","Use tables")}{tables.length>1 && " · "+tables.length}
  </Button>;
}

export function PasteTable({appId}:{appId?:string}) {
  const {c,go}=useStudio();
  const [text,set]=usePageState("paste","");
  const [format,select]=usePageState<PasteFormat|"auto">("format","auto");
  const [error,fail]=useState("");
  function submit(event:FormEvent) {
    event.preventDefault();
    try {
      const type=format!=="auto" ? format : text.includes("\t") ? "tsv" : text.includes("|") ? "markdown" : "csv";
      const tables=parsePastedTable(text,type);
      go({view:"collect",title:c("粘贴的表格","Pasted table"),tables,appId});
    } catch (error) { fail(localError(error,c)); }
  }
  return <form className={s.section} onSubmit={submit}>
    <Title title={c("粘贴表格","Paste a table")} subtitle={c(
      "从电子表格复制时请包含表头。也可以粘贴包含多张 Markdown 表格的文字。只读取你粘贴的内容。",
      "Include column headings when copying cells. You can also paste a message with multiple Markdown tables. Only the text you paste is read.")} />
    <label className={s.field}><span>{c("表格内容","Table text")}</span>
      <textarea rows={10} aria-label={c("表格内容","Table text")} value={text}
        placeholder={c("在这里粘贴表格","Paste cells here")} spellCheck={false}
        onChange={e=>{fail("");set(e.target.value);}} />
    </label>
    <div className={s.row}>
      <label className={s.field}><span>{c("表格格式","Format")}</span>
        <select value={format} onChange={e=>{fail("");select(e.target.value as typeof format);}}>
          <option value="auto">{c("自动识别","Automatic")}</option>
          <option value="tsv">{c("电子表格（制表符）","Spreadsheet (tabs)")}</option>
          <option value="markdown">Markdown</option>
          <option value="csv">CSV</option>
        </select>
      </label>
      <span className={s.grow} />
      <Button variant="primary" icon="arrowright" type="submit" disabled={!text.trim()}>{c("选择数据行","Select rows")}</Button>
    </div>
    <p className={s.meta}>{c("电子表格或 CSV 最多 2 MiB 和 2,000 条。Markdown 最多 24,000 字。","Spreadsheet or CSV up to 2 MiB and 2,000 entries. Markdown up to 24,000 characters.")}</p>
    <Problem error={error} />
  </form>;
}

const PAGE=25;
type Edit={index:number;values:string[]};

function SelectRows({page,index,picker}:{page:Collection;index:number;picker:ReactNode}) {
  const {c,state,go}=useStudio();
  const {data,title,uneven}=page.tables[index];
  const [offset,paginate]=usePageState("offset-"+index,0);
  const [excluded,exclude]=usePageState("excluded-"+index,()=>new Set<number>());
  const [edits,save]=usePageState("values-"+index,()=>new Map<number,string[]>());
  const [editor,edit]=useState<Edit>();
  const [appId,assign]=usePageState("destination-"+index,page.appId || "");
  const grid=useRef<HTMLDivElement>(null);
  const first=useRef<HTMLTextAreaElement>(null);
  const editing=editor?.index;
  useLayoutEffect(()=>{
    if (editing===undefined) return;
    first.current?.focus();
    first.current?.scrollIntoView({block:"center"});
  },[editing]);
  const targets=state.apps.filter(a=>!a.archived && a.spec.fields.length);
  const target=targets.find(a=>a.id===appId);
  const count=data.rows.length-excluded.size;
  const empty=!count || count>MAX_ROWS;
  function toggle(i:number,checked:boolean) {
    const next=new Set(excluded);
    if (checked) next.delete(i); else next.add(i);
    exclude(next);
  }
  function close() {
    edit(undefined);
    requestAnimationFrame(()=>grid.current?.querySelector<HTMLButtonElement>('[data-review-row="'+editing+'"] button')?.focus());
  }
  function apply(e:FormEvent) {
    e.preventDefault();
    if (!editor) return;
    const next=new Map(edits);
    if (editor.values.every((value,j)=>value===data.rows[editor.index][j])) next.delete(editor.index);
    else next.set(editor.index,editor.values);
    save(next);
    close();
  }
  function proceed() {
    if (editor || empty || (appId && !target)) return;
    const selected=data.rows.flatMap((_,i)=>excluded.has(i)?[]:[i+1]);
    const table:TableFile={headers:data.headers,rows:selected.map(n=>edits.get(n-1) ?? data.rows[n-1])};
    go({view:"table",preset:{
      title:(title || page.title || c("新表格","New table")).replace(/\s+/gu," ").trim().slice(0,80),
      data:table,selected,trace:page.receipt ? {...page.receipt,table:index+1,selected} : undefined,
      destination:target ? {appId:target.id,revision:target.revision} : undefined,
    }});
  }
  if (editor) return <form className={s.box+" "+s.stack} onSubmit={apply} data-edit-source="">
    <Heading>{c("编辑数据行 ","Edit data row ")}{editor.index+1}</Heading>
    <p className={s.hint}>{c("只调整将要导入的值，原文不变。","Changes apply only to this import. The original stays intact.")}</p>
    <div className={v.fields}>
      {data.headers.map((name,i)=><label key={i} className={s.field}>
        <span>{i+1} · {name || c("无表头","Untitled")}</span>
        <textarea ref={i===0 ? first : undefined} aria-label={i+1+" · "+(name || c("无表头","Untitled"))} rows={2} maxLength={48000}
          value={editor.values[i]} onChange={e=>edit({...editor,values:editor.values.map((v,j)=>i===j?e.target.value:v)})} />
      </label>)}
    </div>
    <div className={s.row}>
      <Button small variant="plain" icon="reload" onClick={()=>edit({...editor,values:data.rows[editor.index]})}>{c("还原本行","Reset row")}</Button>
      <span className={s.grow} />
      <Button onClick={close}>{c("取消","Cancel")}</Button>
      <Button type="submit" variant="primary" icon="check">{c("应用修改","Apply edits")}</Button>
    </div>
  </form>;
  return <div className={s.stack} ref={grid}>
    {picker}
    {uneven && <Notice warning>{c("各行列数不同。短行用空白补齐，超出的列也保留，请核对。","The rows have different widths. Short rows were padded. Extra columns were retained.")}</Notice>}
    <div className={s.row}>
      <Choice checked={count===data.rows.length} onChange={v=>exclude(new Set(v ? [] : data.rows.map((_,i)=>i)))}>
        {c("全部数据行","All data rows")}
      </Choice>
      <span className={s.meta}>{c("已选 ","Selected ")}{count} / {data.rows.length}</span>
      <span className={s.grow} />
      <Pager page={offset} change={paginate} more={(offset+1)*PAGE<data.rows.length} />
    </div>
    <div className={v.preview} role="region" tabIndex={0} aria-label={c("选择数据行","Select rows")}>
      <table>
        <thead><tr>
          <th scope="col">{c("选择","Select")}</th>
          {data.headers.map((title,i)=><th scope="col" key={i}>{title || c("列 ","Column ")+(i+1)}</th>)}
        </tr></thead>
        <tbody>
          {data.rows.slice(offset*PAGE,(offset+1)*PAGE).map((row,k)=>{
            const i=offset*PAGE+k;
            return <tr key={i} data-selected={!excluded.has(i)}>
              <th scope="row"><div className={s.line}>
                <input type="checkbox" checked={!excluded.has(i)} aria-label={c("选择第 ","Select row ")+(i+1)+c(" 行","")}
                  onChange={e=>toggle(i,e.target.checked)} />
                <span>{i+1}</span>
                <span data-review-row={i}>
                  <Action icon="edit" label={c("编辑第 ","Edit row ")+(i+1)+c(" 行","")} onClick={()=>edit({index:i,values:edits.get(i)??row})} />
                </span>
              </div></th>
              {(edits.get(i) ?? row).map((cell,j)=><td key={j}>
                {cell!==row[j] && <strong className={v.mark}>{c("已改","Edited")}</strong>}
                {cell || <span className={s.meta}>—</span>}
              </td>)}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {count>MAX_ROWS && <Notice warning>{c("每次最多选 2,000 行。","Select at most 2,000 rows.")}</Notice>}
    <div className={s.box+" "+s.stack}>
      <label className={s.field}>
        <span>{c("导入到","Destination")}</span>
        <select value={appId} aria-label={c("导入到","Destination")} onChange={e=>assign(e.target.value)}>
          <option value="">{c("用所选行创建应用","Create an app from selected rows")}</option>
          {!!appId && !target && <option value={appId} disabled>{c("应用已不可用","App unavailable")}</option>}
          {!!targets.length && <optgroup label={c("追加到已有应用","Append to an existing app")}>
            {targets.map(a=><option key={a.id} value={a.id}>{a.spec.title} · v{a.revision}</option>)}
          </optgroup>}
        </select>
      </label>
      <div className={s.row}>
        <p className={s.hint+" "+s.grow}>{target ?
          c("下一步选择对应列并核对重复项。不会运行应用步骤。","Next, match columns and check duplicates. App steps will not run.") :
          c("下一步核对名称和列类型。确认导入后才会保存。","Review names and types next. No data is saved until you confirm.")}</p>
        <Button variant="primary" icon="arrowright" disabled={empty || (!!appId && !target)} onClick={proceed}>
          {target ? c("对应到已有字段","Match existing fields") : c("设置新应用字段","Set up fields")}
        </Button>
      </div>
    </div>
  </div>;
}

export function CollectTable({page}:{page:Collection}) {
  const {c}=useStudio();
  const [index,choose]=usePageState("selected-table",0);
  return <div className={s.section} data-collect-table="">
    <Title icon="chart" title={c("选择要保留的行","Choose rows to keep")} subtitle={page.title} />
    {page.clipped && <Notice warning>{c("原消息较长，请对照上一步的可见文字，尤其是末行。","This message was shortened. Check the visible text, especially the last row.")}</Notice>}
    <SelectRows page={page} key={index} index={index} picker={page.tables.length>1 && <label className={s.field}>
      <span>{c("选择表格","Select table")}</span>
      <select aria-label={c("选择表格","Select table")} value={index} onChange={e=>choose(Number(e.target.value))}>
        {page.tables.map((t,i)=><option value={i} key={i}>
          {i+1} · {t.title || t.data.headers.slice(0,3).join(" / ").slice(0,72)} · {t.data.rows.length}{c(" 行"," rows")}
        </option>)}
      </select>
    </label>} />
  </div>;
}

export function TableDestination({preset}:{preset?:TablePreset}) {
  const {c,state,go,back}=useStudio();
  const target=preset?.destination;
  if (!target) return <TableDesigner preset={preset} />;
  const app=state.apps.find(a=>a.id===target.appId && a.revision===target.revision && !a.archived);
  if (!app) return <Notice warning>{c("应用已更改，请返回重新选择。","The app has changed. Go back and select it again.")}</Notice>;
  return <div className={s.section}>
    <Title icon={app.spec.icon} title={app.spec.title} subtitle={"v"+app.revision+" · "+preset.title} />
    <EntryImport app={app} preset={preset} close={back} done={()=>go({view:"app",id:app.id,tab:"entries"},true)} />
  </div>;
}
