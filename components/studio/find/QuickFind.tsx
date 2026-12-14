"use client";

import {
  useEffect, useImperativeHandle, useLayoutEffect, useRef, useState,
  type KeyboardEvent as KeyPress, type Ref,
} from "react";
import { useApplicationShortcuts } from "@/hooks/useApplicationShortcuts";
import { formatShortcutBinding, isMacPlatform, shortcutMatchesEvent } from "@/lib/keyboard-shortcuts";
import { kinds, type Area, type Cursor, type FindPage, type FindRequest, type Hit } from "@/lib/studio/find/contracts";
import type { StudioState } from "@/lib/studio/types";
import { AliIcon } from "../../AliIcon";
import { post } from "../client";
import { localError } from "../labels";
import type { Copy, Page } from "../state";
import { Action, Button, s } from "../UI";
import { areaName, targetOf } from "./present";
import { FindResults, hitKey } from "./FindResults";
import css from "./finder.module.css";

type Inputs=Omit<FindRequest,"before">;
type Search={form:Inputs;pages:Cursor[];focus?:string};
type Props={memory:Map<string,unknown>;state:StudioState;c:Copy;lang:string;go:(page:Page)=>void};
export type FindShortcut={handle:(event:KeyboardEvent)=>boolean};
const returnKey="find:resume";
const areas:Area[]=["all",...kinds];
const empty:Search={form:{text:"",archived:false,area:"all"},pages:[]};

export function QuickFind({ref,...props}:Props & {ref:Ref<FindShortcut>}) {
  const {c,memory}=props;
  const {bindings}=useApplicationShortcuts();
  const binding=bindings["palette.open"];
  const mac=isMacPlatform(typeof window!=="undefined" ? window.piDesktop?.platform : undefined);
  const key=formatShortcutBinding(binding,mac);
  const [popup,show]=useState<{memory:Props["memory"];initial:Search}>();
  const field=useRef<HTMLInputElement>(null);
  const open=()=>{
    if (field.current) {
      field.current.focus();
      field.current.select();
    } else show({memory,initial:empty});
  };
  useImperativeHandle(ref,()=>({handle:event=>{
    if (event.isComposing || event.repeat || event.defaultPrevented || event.getModifierState("AltGraph") ||
        !shortcutMatchesEvent(event,binding,mac)) return false;
    open();
    return true;
  }}));
  // Remember the query only while this navigation entry exists. On Back,
  // rerun it to avoid showing records the user just changed or removed.
  useLayoutEffect(()=>{
    const saved=memory.get(returnKey) as Search|undefined;
    if (saved) {
      memory.delete(returnKey);
      show({memory,initial:saved});
    }
  },[memory]);

  const name=c("查找工作室","Search Studio");
  return <>
    <button type="button" className={css.trigger} data-studio-find="" aria-label={name}
      title={key ? name+" · "+key : name} aria-haspopup="dialog" onClick={open}>
      <AliIcon name="search" size={16}/>
      <span>{c("查找","Find")}</span>
      {!!key && <kbd>{key}</kbd>}
    </button>
    {popup?.memory===memory && <Palette {...props} initial={popup.initial} field={field} close={()=>show(undefined)} />}
  </>;
}

function Palette({initial,c,lang,state,go,memory,close,field}:Props & {
  initial:Search;field:React.RefObject<HTMLInputElement|null>;close:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState(initial.form);
  const [submitted,submit]=useState<Search|undefined>(initial.form.text ? initial : undefined);
  const [result,display]=useState<FindPage>();
  const [error,report]=useState("");
  const busy=!!submitted && !result && !error;
  const apps=state.apps.filter(a=>draft.archived || !a.archived);
  const unavailable=!!draft.app && !apps.some(app=>app.id===draft.app);
  const count=result?.groups.reduce((n,g)=>n+g.count,0) ?? 0;
  const hits=result?.groups.flatMap(g=>g.hits) ?? [];
  const pages=submitted?.pages ?? [];
  const last=hits.at(-1);
  const start=pages.length*20;

  useLayoutEffect(()=>{
    const pane=dialog.current!;
    pane.showModal();
    field.current?.focus();
    return ()=>pane.close();
  },[field]);

  useEffect(()=>{
    if (!submitted || unavailable) return;
    const controller=new AbortController();
    const {signal}=controller;
    void post<FindPage>("find.preview",{...submitted.form,before:submitted.pages.at(-1)},signal).then(data=>{
      if (!signal.aborted) display(data);
    },reason=>{
      if (!signal.aborted) report(reason instanceof Error ? reason.message : String(reason));
    });
    return ()=>controller.abort();
  },[submitted,unavailable]);

  useLayoutEffect(()=>{
    if (!result) return;
    const buttons=dialog.current?.querySelectorAll<HTMLButtonElement>("[data-find-hit]");
    const target=buttons && Array.from(buttons).find(button=>button.dataset.findHit===submitted?.focus);
    if (target) target.focus();
    else field.current?.focus();
  },[result,field,submitted]);

  function set(form:Inputs,search?:Search) {
    setDraft(form);
    report("");
    display(undefined);
    submit(search);
  }
  function run(form=draft,pages:Cursor[]=[]) {
    if (!form.text.trim() || unavailable) return;
    set(form,{form,pages});
  }
  function filter(change:Partial<Inputs>) {
    const next={...draft,...change};
    if (submitted && !unavailable) run(next);
    else set(next);
  }
  function choose(hit:Hit) {
    if (!submitted) return;
    memory.set(returnKey,{...submitted,focus:hitKey(hit)} satisfies Search);
    close();
    go(targetOf(hit));
  }
  function keys(event:KeyPress<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (event.altKey && event.key==="ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key!=="ArrowUp" && event.key!=="ArrowDown") return;
    const target=event.target as HTMLElement;
    if (target!==field.current && !target.closest("[data-find-hit]")) return;
    const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-find-hit]"));
    if (!buttons.length) return;
    event.preventDefault();
    const current=buttons.findIndex(button=>button===target);
    const next=current<0 ? event.key==="ArrowDown" ? 0 : buttons.length-1 :
      current+(event.key==="ArrowDown" ? 1 : -1);
    (buttons[next] ?? field.current)?.focus();
  }

  const search=c("查找工作室","Search Studio");
  return <dialog className={css.panel} ref={dialog} aria-label={search} data-quick-find=""
    onKeyDown={keys} onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}>
    <div className={css.shell}>
      <form className={css.tools} role="search" onSubmit={e=>{e.preventDefault();run();}}>
        <div className={css.search}>
          <label>
            <span className={css.icon} aria-hidden="true"><AliIcon name="search" size={18}/></span>
            <input type="text" ref={field} autoComplete="off" maxLength={120} value={draft.text}
              aria-label={search} placeholder={c("查找应用、记录、任务或资料","Search apps, entries, tasks or sources")}
              onChange={e=>set({...draft,text:e.target.value})} />
          </label>
          {busy && !unavailable ?
            <Button small onClick={()=>set(draft)}>{c("停止","Stop")}</Button> :
            <Button type="submit" small variant="primary" disabled={!draft.text.trim() || unavailable}>{c("查找","Find")}</Button>}
          <Action icon="close" label={c("关闭查找","Close search")} onClick={close}/>
        </div>
        <div className={css.types} role="group" aria-label={c("结果类型","Result type")}>
          {areas.map(area=><button type="button" key={area} aria-pressed={area===draft.area}
            onClick={()=>filter({area})}>{areaName(area,c)}</button>)}
        </div>
        <div className={css.options}>
          <select aria-label={c("查找范围","Search scope")} value={draft.app ?? ""}
            onChange={e=>filter({app:e.target.value || undefined})}>
            <option value="">{c("整个工作室","All of Studio")}</option>
            {unavailable && <option value={draft.app}>{c("应用已不可用","Unavailable app")}</option>}
            {apps.map(app=><option key={app.id} value={app.id}>
              {app.spec.title}{app.archived && c("（已归档）"," (archived)")}
            </option>)}
          </select>
          <label><input type="checkbox" checked={draft.archived} onChange={e=>{
            const archived=e.target.checked;
            const inactive=state.apps.some(a=>a.archived && a.id===draft.app);
            if (!archived && inactive) set({...draft,archived,app:undefined});
            else filter({archived});
          }}/>{c("含归档应用","Include archived")}</label>
        </div>
      </form>
      <div className={css.matches} key={draft.area+":"+pages.length}>
        {unavailable ? <p className={s.problem} role="alert">{localError("findScope",c)}</p> :
          error ? <p className={s.problem} role="alert">{localError(error,c)}</p> :
          busy ? <p role="status" className={css.empty}>{c("正在本机查找…","Searching locally…")}</p> :
          !result ? <div className={css.empty}>
            <h3>{c("从记得的一句话找起","Find a phrase you remember")}</h3>
            <p>{c("只在本机查找连续文字。可以输入编号或标点，英文不区分大小写。","Literal matches on this device. Punctuation is supported. English is case-insensitive.")}</p>
            <p>{draft.app ? c("资料限于此应用关联的内容。","Only sources linked to this app are included.") :
              c("不会搜索聊天记录、模型指令或工具参数。","Chat history, model instructions and tool parameters are excluded.")}</p>
          </div> : <>
            <div className={css.total} role="status">
              {count ? draft.area==="all" ? c("共 ","")+count.toLocaleString(lang)+c(" 条 · 每类最近 4 条"," matches · up to 4 recent per type") :
                (start+1)+"–"+(start+hits.length)+" / "+(start+count) :
                c("没有找到匹配项，试试更短的词或更换范围。","No matches. Try a shorter phrase or another scope.")}
              {draft.app && <span>{c("只查关联资料","Linked sources only")}</span>}
            </div>
            <FindResults {...{c,lang,result,choose}} sources={state.sources}
              all={draft.area==="all"} expand={area=>filter({area})}/>
            {(!!pages.length || (draft.area!=="all" && count>hits.length)) && <div className={css.more}>
              <Button small disabled={!pages.length} onClick={()=>run(draft,pages.slice(0,-1))}>{c("上一页","Previous")}</Button>
              <Button small disabled={!last || hits.length>=count}
                onClick={()=>last && run(draft,[...pages,{id:last.id,updated:last.updated}])}>{c("下一页","Next")}</Button>
            </div>}
          </>}
      </div>
      <div className={css.foot}>
        <span>↑ ↓ {c("选择","Choose")}</span><span>Enter {c("查找或打开","Find or open")}</span>
        <span>Esc {c("返回","Back")}</span>
      </div>
    </div>
  </dialog>;
}
