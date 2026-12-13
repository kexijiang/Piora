"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ExtensionUiRequest } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import type { Displayed } from "@/hooks/session/dialog-queue";
import { ExtensionResponseState } from "../ExtensionResponseState";
import { Review } from "./Review";
import { readable } from "./content";
import style from "./review.module.css";

type Confirm = Extract<ExtensionUiRequest,{method:"confirm"}>;
type Response = {value:string}|{confirmed:boolean}|{cancelled:true};

/** A pending permission belongs to its chat. Escape in a covering modal (e.g.
 * Studio) or another pane must never decline a hidden operation. */
function ownsEscape(event: KeyboardEvent, element: HTMLElement) {
  if (event.key!=="Escape" || event.isComposing || event.defaultPrevented) return false;
  if (!element.getClientRects().length || element.closest("[inert], [aria-hidden=true]")) return false;
  const doc=element.ownerDocument;
  const owner=element.closest("[data-chat-surface]");
  const target=event.target instanceof Element ? event.target : doc.activeElement;
  if (doc.querySelector("dialog:modal") || target?.closest("dialog[open]")) return false;
  if (target && !element.contains(target) && target!==doc.body) {
    if (target.closest("select,[popover]") || doc.querySelector("[popover]:popover-open")) return false;
    if (target.closest('[role="dialog"],[role="menu"],[role="listbox"],[role="alertdialog"]')) return false;
    if (owner && !owner.contains(target)) return false;
  }
  if (!element.contains(target) && doc.querySelectorAll("[data-tool-approval]").length>1) return false;
  return true;
}

export function ToolApproval({request,onRespond}:{
  request:Displayed<Confirm>; onRespond:(request:Confirm,response:Response)=>void;
}) {
  const {t}=useI18n();
  const title=useId();
  const change=useId();
  const container=useRef<HTMLDivElement>(null);
  const open=useRef<HTMLButtonElement>(null);
  const back=useRef<HTMLButtonElement>(null);
  const [granting,setGranting]=useState(false);
  const sending=request.responseState?.delivery==="sending";

  useEffect(()=>{
    const escape=(event:KeyboardEvent)=>{
      if (!container.current || !ownsEscape(event,container.current)) return;
      event.preventDefault();
      event.stopPropagation();
      if (sending || event.repeat) return;
      if (granting) setGranting(false);
      else onRespond(request,{cancelled:true});
    };
    // ChatInput and the global emergency shortcut can both abort the turn
    // during bubbling. Resolve a key owned by this prompt before either one.
    window.addEventListener("keydown",escape,true);
    return ()=>window.removeEventListener("keydown",escape,true);
  },[granting,onRespond,request,sending]);

  // New requests must not steal focus from a composer or IME. Only move it in
  // response to a deliberate visit to the expanded permission choice.
  const wasGranting=useRef(false);
  useEffect(()=>{
    if (granting) back.current?.focus();
    else if (wasGranting.current) open.current?.focus();
    wasGranting.current=granting;
  },[granting]);

  return <div className={"app-shell-dialog-backdrop "+style.layer}>
    <div className={"app-shell-dialog "+style.dialog} data-tool-approval="" role="dialog" ref={container}
      aria-labelledby={title}>
      <div className={"extension-prompt-header "+style.header}>
        <h2 id={title}>{t("permission.approval")} · <bdi>{readable(request.title)}</bdi></h2>
        <ExtensionResponseState request={request} fallback={t("approval.pending")}/>
      </div>
      <div className={"extension-prompt-body "+style.body} tabIndex={0} role="region" aria-labelledby={title}>
        <Review message={request.message} layout={request.approvalLayout} />
      </div>
      <div className={"extension-prompt-footer "+style.footer}>
        {!granting ? <>
          <button type="button" disabled={sending} className={style.more} ref={open} aria-expanded="false"
            onClick={()=>setGranting(true)}>{t("approval.disclose")}</button>
          <div className={style.buttons}>
            <button type="button" disabled={sending} className="extension-prompt-button"
              onClick={()=>onRespond(request,{cancelled:true})}>{t("permission.deny")}</button>
            <button type="button" disabled={sending} className="extension-prompt-button is-primary"
              onClick={()=>onRespond(request,{confirmed:true})}>{t("permission.allowOnce")}</button>
          </div>
        </> : <>
          <div className={style.explain} id={change} role="status">
            <strong>{t("approval.changeDefault")}</strong> · {t("approval.grant")}
          </div>
          <div className={style.buttons}>
            <button type="button" disabled={sending} className="extension-prompt-button" ref={back}
              onClick={()=>setGranting(false)}>{t("approval.back")}</button>
            <button type="button" disabled={sending} className="extension-prompt-button" aria-describedby={change}
              onClick={()=>{setGranting(false);onRespond(request,{value:"full"});}}>{t("permission.allowChat")}</button>
          </div>
        </>}
      </div>
    </div>
  </div>;
}
