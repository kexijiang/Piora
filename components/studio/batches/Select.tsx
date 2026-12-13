"use client";
import { batchLimit } from "@/lib/studio/batches/contracts";
import type { Entry, EntryPage, StudioApp } from "@/lib/studio/types";
import { type Page, useStudio, useView } from "../state";
import { Button, Empty, Heading, Loading, Pager, Problem, s } from "../UI";
import style from "./batch.module.css";

export type LaunchPage=Extract<Page,{view:"batch-new"}>;
export function batchColumns(app:StudioApp) {
  return [...new Set([...app.spec.fields.map(f=>f.name),...app.spec.steps.flatMap(step=>step.column ? [step.column] : [])])];
}

function Example({text}:{text:string}) {
  const value=text.trim();
  return value.length>94 || value.includes("\n") ?
    <details><summary>{value.slice(0,56)}…</summary><pre>{value}</pre></details> : <>{value || "—"}</>;
}

export function SelectRows({page,source,offset,move,rows,select,next}:{
  page:LaunchPage;source:StudioApp;offset:number;move:(p:number)=>void;
  rows:Entry[];select:(value:Entry[])=>void;next:()=>void;
}) {
  const { c,back }=useStudio();
  const { data,error,refresh }=useView<EntryPage>("entries",{
    ...page.conditions,id:source.id,offset:offset*100,snapshot:page.snapshot,
  });
  const columns=batchColumns(source);
  const positions=new Map(rows.map((r,i)=>[r.id,i+1]));
  const available=(data?.rows ?? []).filter(row=>!positions.has(row.id)).slice(0,batchLimit-rows.length);
  return <div className={s.stack}>
    <Heading actions={<>
      {!!available.length && <Button small disabled={!!error} onClick={()=>select([...rows,...available])}>
        {available.length===data?.rows.length ? c("选择本页","Select page") : c("再选本页前 ","Add next ")+available.length+c(" 条"," on page")}
      </Button>}
      {!!rows.length && <Button variant="plain" small onClick={()=>select([])}>{c("清空选择","Clear selection")}</Button>}
    </>}>{page.filtered ? c("当前筛选","Matching entries") : c("全部记录","All entries")} · {page.count}</Heading>
    <p className={s.hint}>{c("按勾选顺序处理，可跨页选取。先试跑第一条，看过结果后再决定下一步。",
      "Select across pages in the order you want. Run one sample and check its result before continuing.")}</p>
    <Problem error={error} retry={refresh}/>
    {error && <Button onClick={back}>{c("返回记录","Back to entries")}</Button>}
    {!data && !error && <Loading/>}
    {data && !!data.rows.length && <div className={style.picker} tabIndex={0} role="region" aria-label={c("选择运行记录","Select rows to run")}>
      <table>
        <thead><tr>
          <th scope="col">{c("顺序","Order")}</th>
          {columns.map(k=><th scope="col" key={k}>{k}</th>)}
          <th scope="col">{c("记录备注","Entry note")}</th>
        </tr></thead>
        <tbody>{data.rows.map((row,i)=>{
          const selected=positions.get(row.id);
          const number=offset*100+i+1;
          const label=(columns.map(k=>row.values[k]).find(Boolean)||row.note).slice(0,54);
          return <tr key={row.id} data-picked={!!selected}>
            <th scope="row">
              <label>
                <input type="checkbox" checked={!!selected} disabled={!selected && rows.length>=batchLimit}
                  aria-label={c("选择第 ","Select row ")+number+c(" 条","")+" · "+label}
                  onChange={e=>select(e.target.checked ? [...rows,row] : rows.filter(r=>r.id!==row.id))}/>
                <span>{selected ? "#"+selected : number}</span>
              </label>
            </th>
            {columns.map(k=><td key={k}><Example text={row.values[k] ?? ""}/></td>)}
            <td><Example text={row.note}/></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    {data && !data.rows.length && <Empty icon="database" title={c("没有符合条件的记录","No matching entries")}/>}
    <Pager page={offset} more={(offset+1)*100<page.count} change={move}/>
    <div className={s.row}>
      <span aria-live="polite" className={s.hint}>{c("已选 ","Selected ")}{rows.length} / {batchLimit}</span>
      <span className={s.grow}/>
      <Button icon="arrowright" variant="primary" disabled={!rows.length || !!error} onClick={next}>
        {c("选择处理应用","Choose an app")}
      </Button>
    </div>
  </div>;
}
