"use client";

import { useEffect, useRef, useState } from "react";
import type { ImportPreview, StudioApp, Values } from "@/lib/studio/types";
import { reviewCapture, type Suggestion } from "@/lib/studio/capture-rows";
import { FieldInput } from "./Forms";
import { localError } from "./labels";
import { localId, post } from "./client";
import { useRequest, useStudio } from "./state";
import { TablePreview } from "./TablePicker";
import { Button, Choice, Heading, Notice, Problem, s } from "./UI";
import v from "./review-entries.module.css";

type Card = ReturnType<typeof reviewCapture> & {
  excerpt:string; values:Values; included:boolean; edited:boolean; line:number; repeated?:boolean;
};
type Props={app:StudioApp;items:Suggestion[];text:string;model:boolean};
type Preview = ImportPreview & {requestKey:string};

function EditSuggestion({app,item,change}:{app:StudioApp;item:Card;change:(values:Values)=>void}) {
  const {c}=useStudio();
  return <div className={v.fields}>
    {app.spec.fields.map(field=>{
      const name=field.name;
      const value=item.values[name] ?? "";
      const issue=item.issues[name];
      // The browser normalizes malformed dates and unlisted choices to
      // blank. Expose the rejected string alongside the correcting control.
      const showOriginal=!!(issue && value && (field.kind==="date" || field.kind==="choice" ||
        (field.kind!=="multiline" && /[\r\n]/.test(value))));
      return <div key={name} className={s.field} data-tall={field.kind==="multiline"}>
        <label className={s.field}>
          <span>{name}{field.required && <em> *</em>}</span>
          <FieldInput value={showOriginal ? "" : value} field={field} required={field.required}
            onChange={next=>change({...item.values,[name]:next})} />
        </label>
        {issue && <span className={v.issue}>
          {localError(issue,c)}{showOriginal && " · "+value}
        </span>}
        {showOriginal && !field.required && <Button small variant="plain" onClick={()=>change({...item.values,[name]:""})}>
          {c("留空","Leave blank")}
        </Button>}
      </div>;
    })}
  </div>;
}

export function ReviewEntries({app,text,items,model}:Props) {
  const {c,go,state,toast}=useStudio();
  const [rows,setRows]=useState<Card[]>(()=>items.map(item=>{
    const excerpt=text.slice(item.offset,item.offset+item.length);
    const review=reviewCapture(app.spec.fields,item.values,excerpt);
    return {...review,excerpt,values:item.values,included:!model && review.valid,edited:false,
      line:text.slice(0,item.offset).split(/\r\n?|\n/).length,repeated:item.repeated};
  }));
  const [position,select]=useState(0);
  const [keep,attach]=useState(false);
  const [preview,setPreview]=useState<Preview>();
  const pane=useRef<HTMLDivElement>(null);
  const choices=useRef<HTMLDivElement>(null);
  const request=useRequest();
  const item=rows[position];
  const selected=rows.flatMap((row,i)=>row.included ? [i+1] : []);
  const active=state.rules.filter(rule=>rule.enabled && rule.trigger.kind==="entries" && rule.trigger.appId===app.id);
  const clear=()=>{setPreview(undefined);request.setError("");};
  function update(patch:Partial<Card>) {
    clear();
    setRows(current=>current.map((row,i)=>i===position ? {...row,...patch} : row));
  }
  function change(values: Values) {
    const review=reviewCapture(app.spec.fields,values,item.excerpt);
    update({values,...review,edited:true,included:false});
  }
  function mark(included:boolean) {
    if (included && !item.valid) return;
    update({included});
    if(position<rows.length-1) select(position+1);
  }
  function send(commit:boolean) {
    if (!selected.length || (commit && (!preview?.count || preview.invalid))) return;
    void request.execute(signal=>post<ImportPreview>(commit ? "entry.import" : "entry.preview",{
      appId:app.id,appRevision:app.revision,
      rows:rows.filter(row=>row.included).map(row=>({values:row.values,note:keep ? row.excerpt : ""})),
      ...(commit && preview && {snapshot:preview.snapshot,requestKey:preview.requestKey,token:preview.token}),
    },signal),result=>{
      if (!commit) { setPreview({...result,requestKey:localId()}); return; }
      toast(result.recovered ? c("上次导入已经收到，未重复写入。","Previous import received. No duplicates added.") :
        c("已导入 ","Imported ")+result.count+c(" 条记录"," entries"));
      go({view:"app",id:app.id,tab:"entries"},true);
    },commit);
  }
  useEffect(()=>{
    const current=choices.current?.querySelector<HTMLButtonElement>("button[aria-current=true]");
    if (current && choices.current) {
      const list=choices.current;
      if (current.offsetTop<list.scrollTop || current.offsetTop+current.offsetHeight>list.scrollTop+list.clientHeight)
        list.scrollTop=current.offsetTop;
    }
  },[position]);
  useEffect(()=>{
    if(preview) pane.current?.scrollIntoView({block:"nearest"});
  },[preview]);
  return <div className={s.stack} data-entry-review="">
    <div className={s.hint}>
      {model ? c("每条建议都需要你采用。原文能定位到，仍需检查意思、数值和日期。",
        "Accept each suggestion individually. An exact excerpt does not verify the meaning, values or dates.") :
        c("已选中可以直接添加的行。可逐条补充、修改或跳过。","Valid lines are preselected. Add details or skip any line.")}
      {" "}{c("修改后需重新采用。","Accept again after editing.")}
    </div>
    <fieldset className={v.content} disabled={request.busy}>
      <div className={v.list} ref={choices} aria-label={c("待核对记录","Proposed entries")} role="group">
        {rows.map((row,i)=><button type="button" key={i} data-review-index={i+1}
          aria-current={i===position} onClick={()=>select(i)} className={v.option}>
          <span className={s.row}>
            <strong>{c("第 ","Item ")}{i+1}{c(" 条","")}</strong>
            <span className={s.grow}/>
            <small className={row.included ? v.accepted : row.valid ? s.meta : v.issue}>{!row.valid ?
              c("待修正","Invalid") : row.included ? c("已采用","Accepted") : c("未采用","Excluded")}</small>
          </span>
          <span className={s.cut}>{row.excerpt}</span>
        </button>)}
      </div>
      <div className={s.box+" "+s.stack} data-review-current={position+1}>
        <Heading actions={<span className={s.meta}>{position+1} / {rows.length}</span>}>
          {c("原文第 ","Source line ")}{item.line}{c(" 行","")}{item.repeated && c(" · 多处相同，显示首处"," · Repeated, first match")}
        </Heading>
        <blockquote className={v.excerpt}>{item.excerpt}</blockquote>
        {!!item.unquoted.length && <Notice warning>{c("这些值和原文写法不同，请核实","Check values not found verbatim")} · {item.unquoted.join("、")}</Notice>}
        <EditSuggestion app={app} item={item} change={change} />
        <div className={s.row}>
          <Button small icon="check" variant={item.included ? "normal" : "primary"} disabled={!item.valid} onClick={()=>mark(true)}>
            {position<rows.length-1 ? c("采用并看下一条","Accept and continue") : c("采用这条","Accept entry")}
          </Button>
          <Button small variant="plain" onClick={()=>mark(false)}>{item.included ? c("不采用","Exclude") : c("跳过","Skip")}</Button>
          <span className={s.grow}/>
          <span className={s.meta} role="status">
            {item.edited && c("已编辑 · ","Edited · ")}{item.included ? c("已采用","Accepted") : c("未采用","Excluded")}
          </span>
        </div>
      </div>
    </fieldset>
    <div className={s.short} ref={pane}>
      <Heading>{c("已采用 ","Accepted ")}{selected.length} / {rows.length}</Heading>
      <Choice checked={keep} disabled={request.busy} onChange={value=>{attach(value);clear();}}>
        {c("把每条对应的原文片段保存到记录备注","Keep the matching excerpt in each entry’s note")}
      </Choice>
      <span className={s.meta}>{c("未选的内容不会写入。自动跳过字段和备注都相同的记录。下一次手动编辑前可撤销导入。",
        "Only accepted entries are added. Exact matches including notes are skipped. Undo is available until the next manual change.")}</span>
      {!!active.length && <Notice warning>
        {c("新增记录可触发已启用的规则","New entries may trigger active rules")} · {active.map(rule=>rule.name).join("、")}
      </Notice>}
      {preview && <TablePreview preview={preview} selected={selected} />}
      <Problem error={request.error}/>
      <div className={s.row}>
        <Button variant={preview?"normal":"primary"} onClick={()=>send(false)} disabled={request.busy || !selected.length}>
          {c("核对数据","Validate data")}
        </Button>
        {preview && <Button variant="primary" icon="import" onClick={()=>send(true)}
          disabled={request.busy || !preview.count || !!preview.invalid}>
          {c("确认导入 ","Import ")}{preview.count}{c(" 条"," entries")}
        </Button>}
      </div>
    </div>
  </div>;
}
