"use client";
import { useState } from "react";
import type { AppVersion } from "@/lib/studio/types";
import { getStudio } from "../client";
import { Button,Problem,s } from "../UI";
import { useRequest,useStudio } from "../state";
import { scrollPreview } from "../scroll-preview";
import r from "./inspect.module.css";

type Snapshot={text:string;count:number};

export function Inspect({app}:{app:AppVersion}) {
  const {c}=useStudio();
  const [snapshot,set]=useState<Snapshot>();
  const op=useRequest();
  return <div className={s.short} data-recent-inspect="">
    <div className={s.row}>
      <Button small disabled={op.busy} onClick={()=>{
        set(undefined);
        void op.execute(signal=>getStudio<Snapshot>("recent",{id:app.id,revision:app.revision},signal),set,false);
      }}>
        {op.busy ? c("正在读取…","Loading…") : snapshot ? c("重新读取","Refresh entries"):c("预览将引用的记录","Preview recent entries")}
      </Button>
      {snapshot && <Button small variant="plain" onClick={()=>set(undefined)}>{c("收起预览","Hide preview")}</Button>}
    </div>
    <Problem error={op.error}/>
    {snapshot && <>
      <p className={s.hint} role="status">{c("按当前内容会带入 ","Currently includes ")}{snapshot.count}{c(
        " 条。受正文长度限制，可能少于设置的条数。正式运行时会重新读取，前面的步骤也可能写入新行。",
        " rows within the text limit. Each live step reads again, including entries from earlier steps.")}</p>
      <pre tabIndex={0} role="region" className={r.text} data-recent-data="" onKeyDown={scrollPreview}
        aria-label={c("最近记录正文","Recent entry contents")}>{snapshot.text}</pre>
    </>}
  </div>;
}
