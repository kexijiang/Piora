"use client";

import type { Recap } from "@/lib/studio/recap/contracts";
import { compose,type Notes } from "@/lib/studio/recap/compose";
import { useDownload,usePageState,useStudio } from "../state";
import { Button,Choice,CopyButton,Heading,s } from "../UI";
import r from "./recap.module.css";

export function memoKey(data:Recap) {
  return "recap-notes-"+data.span+":"+data.days[0].day+":"+(data.detail?.appId ?? (data.archived?"+all":"+active"));
}

export function WriteUp({report}:{report:Recap}) {
  const {c}=useStudio();
  const [notes,set]=usePageState<Notes>(memoKey(report),{names:false,progress:"",next:""});
  const download=useDownload();
  const output=compose(report,notes,c);
  const name=c("工作小结","Studio recap")+" "+report.days[0].day+
    (report.span==="week" ? " — "+report.days.at(-1)!.day : "")+".md";
  return <section className={r.sides}>
    <div className={s.stack}>
      <Heading>{c("补充几句话","Your notes")}</Heading>
      <p className={s.hint}>{c("一行一条。补充内容只留在本页，离开小结前请复制或下载。切换日期和应用后不会串用。",
        "One item per line. Notes stay in this view for the selected dates and app. Copy or download before leaving.")}</p>
      <label className={s.field}><span>{c("本期进展","Progress")}</span>
        <textarea rows={4} maxLength={3000} value={notes.progress} placeholder={c("写下结果和需要说明的事","What changed? What needs attention?")}
          onChange={e=>set({...notes,progress:e.target.value})}/>
      </label>
      <label className={s.field}><span>{c("下一步","Next steps")}</span>
        <textarea rows={3} maxLength={3000} value={notes.next} placeholder={c("下一次从哪里接着做","Where to pick up next")}
          onChange={e=>set({...notes,next:e.target.value})}/>
      </label>
      <Choice checked={notes.names} onChange={names=>set({...notes,names})}>
        {c("附上应用名称和分项统计","Include app names and a breakdown")}
      </Choice>
    </div>
    <div className={s.stack}>
      <Heading>{c("导出预览","Export preview")}</Heading>
      <p className={s.hint}>{c("默认仅含日期、合计和你填写的内容。不会附上记录正文、任务输入、模型回复或工具输出。",
        "Dates, totals and notes by default. No entry contents, inputs, replies or tool output are attached.")}</p>
      <pre className={r.preview} tabIndex={0} role="region" aria-label={c("导出预览","Export preview")} data-recap-output=""
        onKeyDown={event=>{
          // A second native key scroll while Chromium finishes the first can
          // land on the surrounding page. Keep plain Home/End on this preview.
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
          if (event.key!=="Home" && event.key!=="End") return;
          const region=event.currentTarget;
          if (region.scrollHeight<=region.clientHeight) return;
          event.preventDefault();
          region.scrollTo({top:event.key==="Home" ? 0 : region.scrollHeight,behavior:"instant"});
        }}>{output}</pre>
      <div className={s.row}>
        <CopyButton text={output} label={c("复制小结","Copy recap")}/>
        <Button small icon="download" variant="primary" onClick={()=>void download(name,output,"text/markdown")}>
          {c("下载 Markdown","Save Markdown")}
        </Button>
      </div>
    </div>
  </section>;
}
