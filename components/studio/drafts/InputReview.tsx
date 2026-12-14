"use client";

import { useId, type ReactNode } from "react";
import type { StudioApp } from "@/lib/studio/types";
import { matchInputs, prefillValues, readDraft, type InputGuess } from "@/lib/studio/draft-inputs";
import { bindingFor, usePageState, useStudio, type Copy } from "../state";
import { templates } from "@/lib/studio/templates";
import { Button, Glyph, Heading, Notice, Switcher, s } from "../UI";
import style from "./review.module.css";

function issue(why:InputGuess["problem"],c:Copy) {
  if (why==="duplicate") return c("重复出现，请只留一行","Duplicate. Keep one line.");
  if (why==="invalid") return c("格式不符或没有内容","Empty or invalid value");
  if (why==="ambiguous") return c("同时匹配多个名称","More than one matching name");
  return "";
}

/** Only the names visibly selected here are copied into the temporary
 * form. The source draft is neither an app definition nor a task input. */
export function InputReview({app,title,text,children,single}:{
  app:StudioApp; title:string; text:string; children:ReactNode; single?:boolean;
}) {
  const { c,go }=useStudio();
  const prefix=useId();
  const { fields }=app.spec;
  const key=app.id+":"+app.revision;
  const draft=readDraft(single ? "" : text);
  const { rows,unused }=matchInputs(fields,draft);
  const [strategy,setMode]=usePageState<"lines"|"one">("mode:"+key,rows.length ? "lines" : "one");
  const [omit,skip]=usePageState<string[]>("skip:"+key,[]);
  if (single) return <>{children}</>;
  const values=prefillValues(rows,omit);
  const names=Object.keys(values);
  const missing=fields.filter(f=>!names.includes(f.name) && f.required && !f.initial).map(f=>f.name);
  const defaults=fields.filter(f=>!names.includes(f.name) && !!f.initial);
  return <>
    <div>
      <Switcher<"lines"|"one"> label={c("填写方式","Fill method")} value={strategy} onChange={setMode}
        items={[["lines",c("逐行匹配","Match lines")],["one",c("填入一项","Single field")]]} />
    </div>
    {strategy==="one" ? children : <>
      <div className={s.short}>
        <p className={s.hint}>{c("每行写一个参数，例如「","One input per line, such as “")}{fields[0].name}{c("：内容」。请勾选要带入的值。",": value”. Choose what to include.")}</p>
        {draft.oversized ? <Notice warning>{c("逐行匹配最多支持 48,000 字、240 个非空行。请先缩短内容。","Limit to 48,000 characters and 240 nonempty lines.")}</Notice> :
          !rows.length ? <Notice>{c("没有匹配的参数。可在原文行首补上参数名，或选择「填入一项」。","No matches. Add input names or switch to Single field.")}</Notice> :
          <div className={style.matches} data-matched-inputs="">
            {rows.map(row=>{
              const included=Object.hasOwn(values,row.name);
              const description=prefix+"-"+row.line;
              return <label key={row.name} data-included={included}>
                <input type="checkbox" checked={included} disabled={!!row.problem}
                  aria-label={c("带入 ","Include ")+row.name} aria-describedby={description} onChange={e=>{
                    skip(e.target.checked ? omit.filter(name=>name!==row.name) : [...omit,row.name]);
                  }} />
                <span className={style.content}>
                  <strong><bdi>{row.name}</bdi></strong>
                  {row.problem ? <span id={description} className={style.problem}>{issue(row.problem,c)}</span> :
                    <bdi id={description} className={style.preview}>{row.value}</bdi>}
                  <span className={s.meta}>{c("第 ","Line ")}{row.line}{c(" 行","")}</span>
                </span>
              </label>;
            })}
          </div>}
        {!draft.oversized && !!unused.length && <span className={s.hint} data-unmatched="">
          {c("未匹配的行","Unmatched lines")} · {unused.slice(0,8).join(", ")}{unused.length>8 ? "…" : ""}
        </span>}
        {!!defaults.length && <div className={s.hint}>{c("表单默认值","Form defaults")} · {defaults.map(f=>f.name+" = "+f.initial).join(" / ")}</div>}
        {!!missing.length && <div className={s.hint}>{c("下一步还需填写","Still required")} · {missing.join(" / ")}</div>}
      </div>
      <p className={s.hint}>{c("可在下一步修改表单。点击「运行应用」后才会执行。","You can edit the form before choosing Run app.")}</p>
      <div className={s.row+" "+s.end}>
        <Button variant="primary" icon="arrowright" disabled={!names.length} data-fill-matched=""
          onClick={()=>go({view:"app",id:app.id,inputs:values,prefill:{
            title,field:names.join(c("、",", ")),appRevision:app.revision,
          }})}>
          {c("填入表单","Fill form")} · {names.length}
        </Button>
      </div>
    </>}
  </>;
}

/** New users can save a built-in template first. Only pass its schema to the
 * editor. The conversation stays in memory on the preceding page. */
export function DraftTemplates({text}:{text:string}) {
  const {c,go,lang}=useStudio();
  const lines=readDraft(text);
  const options=templates(lang)
    .filter(spec=>spec.fields.length && spec.steps.every(step=>["calculate","record","report","text","confirm"].includes(step.kind)))
    .map(spec=>({spec,count:matchInputs(spec.fields,lines).count})).sort((a,b)=>b.count-a.count);
  return <div className={s.stack}>
    <Heading>{c("先保存一个应用","Save an app first")}</Heading>
    <p className={s.hint}>{c("选择模板，保存后回到这里。你的草稿内容不会写进模板。","Choose a template. After saving it, return here to fill it. Your draft stays out of the template.")}</p>
    <div className={s.list}>
      {options.map(({spec,count})=><button type="button" key={spec.title} className={s.click+" "+s.line}
        onClick={()=>go({view:"editor",returnToDraft:true,draft:{from:"template",spec,binding:bindingFor(lang)}})}>
        <Glyph icon={spec.icon} /><span className={s.grow}>{spec.title}</span>
        {!!count && <span className={s.meta}>{c("匹配 ","Matches ")}{count}{c(" 项","")}</span>}
      </button>)}
    </div>
  </div>;
}
