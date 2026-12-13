"use client";

import type { Binding, Passage } from "@/lib/studio/types";
import { excerptKey, excerptLimit, excerptText, location } from "@/lib/studio/research/excerpts";
import { usePageState, type useRequest, useStudio } from "../state";
import { post } from "../client";
import { ModelSelect } from "../Forms";
import { Action, Button, Confirm, CopyButton, Notice, Problem, s } from "../UI";
import { Quote } from "../Quote";
import { current, PassageView } from "./PassageView";
import type { Result } from "./Result";
import style from "./research.module.css";

export function Tray({selected,pick,binding,change,locked,report,request}:{
  selected:Passage[];pick:(next:Passage[])=>void;binding:Binding;change:(next:Binding)=>void;
  request:ReturnType<typeof useRequest>;locked:boolean;report:(result:Result)=>void;
}) {
  const { c, state, go }=useStudio();
  const [open,expand]=usePageState("review-open",false);
  const [ask,showAsk]=usePageState("review-model",false);
  const [question,edit]=usePageState("review-question","");
  const busy=request.busy || locked;
  const sources=[...new Set(selected.map(h=>h.sourceId))];
  const stale=selected.some(hit=>!current(state.sources,hit));
  const body=excerptText(selected);
  const collectionTitle=c("资料选段","Selected passages");
  function update(next:Passage[]) {
    if (busy) return;
    request.setError("");
    if (!next.length) { expand(false); showAsk(false); }
    pick(next);
  }
  function move(from:number,to:number) {
    const items=selected.slice();
    const [item]=items.splice(from,1);
    items.splice(to,0,item);
    update(items);
  }
  function send() {
    const query=question.trim();
    if (busy || stale || !query || !selected.length) return;
    const data={query,excerpts:selected.map(location),sources,binding:{...binding,sources},acknowledge:true};
    void request.execute(signal=>post<Omit<Result,"question">>("source.excerpts",data,signal),value=>{
      expand(false);
      report({...value,question:query,fromSelection:true});
    },false);
  }
  if(!selected.length) return null;
  return <section className={s.box+" "+s.stack+" "+style.tray} aria-label={collectionTitle}>
    <div className={s.row}>
      <button type="button" className={s.click+" "+s.grow+" "+s.short} disabled={busy}
        aria-expanded={open} onClick={()=>expand(!open)}>
        <strong aria-live="polite">{collectionTitle} · {selected.length} / {excerptLimit}</strong>
        <span className={s.meta}>{sources.length}{c(" 份资料"," sources")} · {selected.reduce((a,b)=>a+b.text.length,0)}{c(" 字"," characters")}</span>
      </button>
      <CopyButton text={body} label={c("复制选段","Copy excerpts")} />
      <Button small disabled={busy} icon={open?"chevron-down":"chevron-right"} aria-expanded={open}
        onClick={()=>expand(!open)}>{open ? c("收起选段","Collapse") : c("核对选段","Review excerpts")}</Button>
    </div>
    {stale && <Notice warning>{c("有选段的来源已经改变。请移除失效的选段，再次检索。","A source changed. Remove its earlier excerpts and search again.")}</Notice>}
    {open && <>
      <p className={s.hint}>{c("换关键词或检索范围后，选段仍会留在这里。关闭工作室前可复制或存成笔记。","You can change searches and sources without losing these excerpts. Copy or save them before closing Studio.")}</p>
      {selected.map((item,i)=>{
        const suffix=(i+1)+" · "+item.title;
        return <PassageView key={excerptKey(item)} hit={item} number={i+1} actions={<div className={s.row}>
          <Action label={c("上移选段 ","Move excerpt up ")+suffix} icon="arrowup" disabled={!i || busy} onClick={()=>move(i,i-1)} />
          <Action label={c("下移选段 ","Move excerpt down ")+suffix} icon="arrowdown"
            disabled={i+1===selected.length || busy} onClick={()=>move(i,i+1)} />
          <Action label={c("移除选段 ","Remove excerpt ")+suffix} icon="close" disabled={busy}
            onClick={()=>update(selected.filter(h=>h!==item))} />
        </div>}/>;
      })}
      <div className={s.row}>
        <Confirm small variant="plain" disabled={busy} prompt={c("移除所有选段？","Remove all excerpts?")}
          onConfirm={()=>update([])}>{c("清空选段","Clear excerpts")}</Confirm>
        <span className={s.grow} />
        {!busy && <Quote title={collectionTitle} text={body} />}
        <Button small icon="save" disabled={busy} onClick={()=>go({view:"add-source",seed:{title:collectionTitle,text:body}})}>
          {c("存为笔记","Save as note")}
        </Button>
        <Button small icon="sparkles" disabled={busy} variant={ask?"plain":"soft"} aria-expanded={ask} onClick={()=>showAsk(!ask)}>
          {ask ? c("收起提问","Hide question") : c("带着选段提问","Ask about excerpts")}
        </Button>
      </div>
      {ask && <form className={s.stack} onSubmit={event=>{event.preventDefault();send();}}>
        <label className={s.field}>
          <span>{c("关于选段的问题","Question about these excerpts")}</span>
          <textarea rows={3} maxLength={600} value={question} disabled={busy} onChange={e=>edit(e.target.value)} />
        </label>
        <fieldset disabled={busy} className={style.models}>
          <ModelSelect binding={binding} update={patch=>change({...binding,...patch})} people={false} />
        </fieldset>
        <Notice>{c("调用模型一次，只发送问题及上方选段的编号、资料名称和文字。相邻段落和项目路径保留在本机。","One model request with your question and the numbered excerpts, including source titles. Adjacent text and project paths stay local.")}</Notice>
        <Problem error={request.error} />
        <div className={s.row+" "+s.end}>
          {request.busy ? <><span role="status" className={s.hint}>{c("正在整理回答…","Preparing the answer…")}</span>
            <Button icon="stop" onClick={request.cancel}>{c("停止","Stop")}</Button></> :
            <Button type="submit" icon="sparkles" variant="primary" disabled={busy || stale || !question.trim()}>
              {c("发送 ","Send ")}{selected.length}{c(" 段并提问"," excerpts and ask")}
            </Button>}
        </div>
      </form>}
    </>}
  </section>;
}
