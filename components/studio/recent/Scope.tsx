"use client";
import { readsRows,recordColumns } from "@/lib/studio/recent/policy";
import type { Blueprint,RecentScope } from "@/lib/studio/types";
import { Button,Choice,Heading,Notice,s } from "../UI";
import { useStudio } from "../state";

interface Props {spec:Blueprint;value?:RecentScope}

export function Summary({spec,value}:Props) {
  const {c}=useStudio();
  if (!readsRows(spec)) return null;
  return <div data-recent-scope="" className={s.hint}>
    {value ? <>
      <strong>{c("最近记录 · 最多 ","Recent entries · Up to ")}{value.limit}{c(" 条"," rows")}</strong>
      {value.fields.length>0 && <div>{c("仅引用列","Selected columns")} · <bdi>{value.fields.join(c("、",", "))}</bdi></div>}
      <div>{value.note ? c("另含记录备注","Includes entry notes") : c("不含记录备注","Excludes entry notes")}</div>
    </> : c("最近记录已关闭，步骤中的引用会得到空列表 []。","Recent entries are off. The slot will use an empty list [].")}
  </div>;
}

/** Only an explicit choice here can opt an app into reading existing rows.
 * Removing all checked items also clears the limit and the entire grant. */
export function RecentEditor({spec,value,change}:Props&{change:(recent?:RecentScope)=>void}) {
  const {c}=useStudio();
  if (!readsRows(spec)) return null;
  const names=[...new Set(recordColumns(spec).map(key=>key.trim()).filter(Boolean))];
  const current=value ?? {fields:[],limit:5,note:false};
  const stale=current.fields.filter(key=>!names.includes(key));
  function update(patch:Partial<RecentScope>) {
    const next={...current,...patch};
    change(next.fields.length || next.note ? next:undefined);
  }
  return <section className={s.shade+" "+s.stack} data-recent-editor="">
    <Heading actions={value && <Button small onClick={()=>change(undefined)}>{c("关闭读取","Turn off")}</Button>}>
      {c("最近记录","Recent entries")}
    </Heading>
    <p className={s.hint}>{c(
      "勾选后，步骤里的「最近记录」会按更新时间从新到旧读取本应用。内容可能进入模型、报告或接力结果。取消全部勾选即可关闭。",
      "Select what the recent entries slot can read, newest update first. These values may enter model input, reports or handoffs. Clear all choices to turn it off.")}</p>
    {!!stale.length && <Notice warning>
      <div>{c("已选列不在当前表单中","Columns no longer available")} · <bdi>{stale.join(c("、",", "))}</bdi></div>
      <Button small onClick={()=>update({fields:current.fields.filter(name=>names.includes(name))})}>
        {c("移除失效选择","Remove missing selections")}
      </Button>
    </Notice>}
    {!!names.length && <div className={s.columns} role="group" aria-label={c("允许引用的列","Columns to include")}>
      {names.map(name=><Choice key={name} checked={current.fields.includes(name)}
        onChange={checked=>update({fields:checked?[...current.fields,name]:current.fields.filter(key=>key!==name)})}>
        <bdi>{name}</bdi>
      </Choice>)}
    </div>}
    <Choice checked={current.note} onChange={note=>update({note})}>
      {c("附上记录备注（可能包含其他列的内容）","Include entry notes (may contain other fields)")}
    </Choice>
    {value && <label className={s.field}>
      <span>{c("最多读取条数","Maximum entries")}</span>
      <select value={current.limit} onChange={e=>update({limit:Number(e.target.value)})}>
        {Array.from({length:20},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}
      </select>
    </label>}
    <Summary spec={spec} value={value}/>
    <p className={s.meta}>{c("每个步骤读取当时的数据，可能包括本次新写的行。按列名匹配，旧记录里的同名值也会包含。此处只限制「最近记录」，不影响其他引用、助手记忆或工具权限。",
      "Each step reads current data, including newly written rows and older values with the same column name. This setting applies only to the recent entries slot. Other references, assistant memory and tools have their own scopes.")}</p>
  </section>;
}
