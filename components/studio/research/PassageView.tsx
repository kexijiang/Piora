"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Passage, Source } from "@/lib/studio/types";
import { asciiFold, collision, selectedRange } from "@/lib/studio/research/excerpts";
import { locationOf } from "../folders/locations";
import { Button, s } from "../UI";
import { Quote } from "../Quote";
import { useStudio } from "../state";
import lib from "../library.module.css";
import style from "./research.module.css";

export type Picker={ selected:Passage[]; add:(hit:Passage)=>void; locked:boolean };

export function current(sources:Source[],hit:Passage) {
  return sources.find(source=>source.id===hit.sourceId && source.title===hit.title && source.digest===hit.digest);
}
export function sourcePage(hit:Passage, term?:string) {
  const found=term ? asciiFold(hit.text).indexOf(asciiFold(term)) : -1;
  return {view:"source" as const,id:hit.sourceId,offset:hit.offset,length:hit.text.length,digest:hit.digest,focusAt:found>=0 ? found : undefined};
}

function Trim({hit,picker,close}:{hit:Passage;picker:Picker;close:()=>void}) {
  const { c }=useStudio();
  const field=useRef<HTMLTextAreaElement>(null);
  const [selected,select]=useState<Passage>();
  const issue=selected && collision(picker.selected,selected);
  useEffect(()=>{
    const area=field.current;
    if (!area) return;
    // Chromium disables caret movement in native readonly textareas.
    // Keep normal keyboard and assistive selection behavior. Prevent edits
    // at the input boundary. The passage itself is always authoritative.
    const protect=(event:Event)=>event.preventDefault();
    area.addEventListener("beforeinput",protect);
    area.focus();
    return ()=>area.removeEventListener("beforeinput",protect);
  },[]);
  return <div className={s.short}>
    <label className={s.field}>
      <span>{c("选中要摘录的文字","Select text to keep")}</span>
      <textarea aria-readonly="true" rows={5} value={hit.text} ref={field} spellCheck={false}
        autoCorrect="off" autoComplete="off" inputMode="none"
        onDrop={e=>e.preventDefault()} onPaste={e=>e.preventDefault()} onCut={e=>e.preventDefault()}
        onChange={e=>{e.currentTarget.value=hit.text; select(undefined);}} onSelect={event=>{
        const {selectionStart,selectionEnd}=event.currentTarget;
        select(selectedRange(hit,selectionStart,selectionEnd));
      }} />
    </label>
    <div className={s.row}>
      <span role="status" className={s.hint+" "+s.grow}>
        {!selected ? c("可用鼠标或 Shift 和方向键选择一段原文。","Select with the mouse or Shift and the arrow keys.") :
          issue==="overlap" || issue==="selected" ? c("这部分与已选文字重叠，请调整。","This overlaps a saved excerpt. Adjust the selection.") :
          issue==="full" ? c("最多 7 段","Up to seven excerpts") :
          c("已选 ","Selected ")+selected.text.length+c(" 字"," characters")}
      </span>
      <Button small onClick={close}>{c("取消截取","Cancel")}</Button>
      <Button small variant="primary" disabled={!selected || !!issue || picker.locked} onMouseDown={e=>e.preventDefault()}
        onClick={()=>{if(selected) {picker.add(selected); close();}}}>{c("加入所选文字","Add selected text")}</Button>
    </div>
  </div>;
}

function MatchedText({hit,term}:{hit:Passage;term?:string}) {
  const reader=useRef<HTMLPreElement>(null);
  const match=useRef<HTMLElement>(null);
  const at=term ? asciiFold(hit.text).indexOf(asciiFold(term)) : -1;
  useEffect(()=>{
    if (!match.current || !reader.current) return;
    const box=reader.current;
    const top=match.current.getBoundingClientRect().top-box.getBoundingClientRect().top;
    box.scrollTop+=top-box.clientHeight/3;
  },[hit,term]);
  return <pre ref={reader} className={lib.excerpt+" "+style.passage} tabIndex={0}>
    {at>=0 && term ? <>{hit.text.slice(0,at)}<mark ref={match}>{hit.text.slice(at,at+term.length)}</mark>{hit.text.slice(at+term.length)}</> : hit.text}
  </pre>;
}

export function PassageView({hit,number,term,picker,actions}:{
  hit:Passage;number:number;term?:string;picker?:Picker;actions?:ReactNode;
}) {
  const { c, state, go }=useStudio();
  const [trim,show]=useState(false);
  const source=current(state.sources,hit);
  const problem=picker && collision(picker.selected,hit);
  return <div className={s.shade+" "+s.short} data-excerpt={number}>
    <div className={s.row}>
      <strong className={s.grow+" "+style.title}>[{number}] {hit.title}</strong>
      {actions}
      {source && <Button small icon="external-link" onClick={()=>go(sourcePage(hit,term))}>{c("定位原文","Open excerpt")}</Button>}
    </div>
    {source?.path && <span className={s.meta+" "+s.cut} title={source.project}>{locationOf(source)}</span>}
    {!source && <span className={s.hint}>{c("原资料已变更或移除，保留这里的摘录供核对。","The source changed or was removed. This is the earlier excerpt.")}</span>}
    {picker && trim ? <Trim hit={hit} picker={picker} close={()=>show(false)} /> :
      picker ? <MatchedText hit={hit} term={term} /> : <pre>{hit.text}</pre>}
    {picker && !trim && <div className={s.row}>
      <Quote title={hit.title} text={hit.text} />
      <span className={s.grow+" "+s.hint}>
        {problem==="overlap" && c("与已选段落重叠，可截取另一段。","Overlaps another excerpt. Choose different text.")}
      </span>
      {problem!=="selected" && <Button small disabled={!source || picker.locked || problem==="full"}
        onClick={()=>show(true)}>{c("截取文字","Select part")}</Button>}
      <Button small variant="soft" icon={problem==="selected"?"check":"plus"} disabled={!source || picker.locked || !!problem}
        onClick={()=>picker.add(hit)}>
        {problem==="selected"?c("已加入","Added"):problem==="full"?c("选段已满","Limit reached"):c("加入选段","Add excerpt")}
      </Button>
    </div>}
  </div>;
}
