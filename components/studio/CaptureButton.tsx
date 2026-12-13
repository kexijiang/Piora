"use client";

import type { RefObject } from "react";
import { captureLimit } from "@/lib/studio/capture-rows";
import { useExcerpt } from "./Quote";
import { useStudio } from "./state";
import { Button } from "./UI";

export function CaptureButton({title,text,reader,clipped,appId,disabled}:{
  title:string; text?:string; reader?:RefObject<HTMLElement|null>; clipped?:boolean;
  appId?:string; disabled?:boolean;
}) {
  const {state,go,c}=useStudio();
  const selected=useExcerpt(reader);
  if (!state.apps.some(app=>!app.archived && app.spec.fields.length && (!appId || app.id===appId))) return null;
  const content=selected || text || "";
  const tooLong=content.length>captureLimit;
  return <Button small={!appId} icon="list-check" disabled={disabled} data-capture-rows=""
    onMouseDown={e=>e.preventDefault()} title={c("逐条核对后，添加到已有表格。","Review each item before adding it to a table.")}
    onClick={()=>go({view:"extract",title,appId,text:content.slice(0,captureLimit),clipped:tooLong || clipped})}>
    {selected ? c("整理所选文字","Extract selection") : c("整理成记录","Extract entries")}
  </Button>;
}
