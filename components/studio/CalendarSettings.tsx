"use client";
import { useState } from "react";
import { calendarTitles } from "@/lib/studio/calendar";
import type { Agenda, StudioApp } from "@/lib/studio/types";
import { useRequest, useStudio } from "./state";
import { post } from "./client";
import { Action, Button, Heading, Problem, s } from "./UI";

export function CalendarSettings({app,dateField,close}:{app:StudioApp;dateField:string;close:()=>void}) {
  const {c,toast} = useStudio();
  const request = useRequest();
  const existing = app.agenda;
  const fields = calendarTitles(app.spec);
  const options = fields.filter(f=>f.kind==="choice");
  const [title,name] = useState(existing ? existing.title ?? "" : fields[0]?.name ?? "");
  const [status,group] = useState(existing?.status ?? "");
  const [done,select] = useState(existing?.done ?? "");
  const choices = options.find(f=>f.name===status)?.choices ?? [];
  function save(agenda:Agenda | null) {
    void request.execute(signal=>post("agenda.set",{appId:app.id,appRevision:app.revision,revision:app.agendaRevision ?? 0,agenda},signal),()=>{
      toast(agenda ? c("已更新今天的日程","Agenda updated") : c("已从今天移除，记录保留","Removed from Today. Entries kept."));
      close();
    });
  }
  return <form className={s.shade+" "+s.stack} data-calendar-settings="" onSubmit={e=>{
    e.preventDefault(); save({date:dateField,title,status,done});
  }}>
    <Heading actions={<Action label={c("关闭","Close")} icon="close" onClick={close}/>}>{c("在「今天」显示日程","Show on Today")}</Heading>
    <p className={s.hint}>{c("按「","Use “")}{dateField}{c("」查看逾期、今天和接下来 7 天到期的记录，包含当前筛选之外的记录。只显示指定的列。不发送通知，也不运行应用。",
      "” for overdue entries and the next eight calendar days, including entries outside the current filters. Only selected columns appear. This does not send notifications or run the app.")}</p>
    {existing && existing.date !== dateField && <p className={s.hint}>{c("将替换之前的日期列","Replaces the current date column")} · {existing.date}</p>}
    <div className={s.pair}>
      <label className={s.field}><span>{c("显示标题","Display title")}</span>
        <select value={title} onChange={event=>name(event.target.value)}>
          <option value="">{c("只显示应用名称","App name only")}</option>
          {fields.map(field=><option key={field.name}>{field.name}</option>)}
        </select>
      </label>
      <label className={s.field}><span>{c("完成状态列","Status column")}</span>
        <select value={status} onChange={event=>{ group(event.target.value); select(""); }}>
          <option value="">{c("不区分状态","Include all statuses")}</option>
          {options.map(field=><option key={field.name}>{field.name}</option>)}
        </select>
      </label>
      {status && <label className={s.field}><span>{c("完成后隐藏","Hide when complete")}</span>
        <select value={done} required onChange={event=>select(event.target.value)}>
          <option value="" disabled>{c("选择已完成的状态","Choose the completed status")}</option>
          {choices.map(value=><option key={value}>{value}</option>)}
        </select>
      </label>}
    </div>
    <Problem error={request.error}/>
    <div className={s.row}>
      {existing && <Button variant="plain" disabled={request.busy} onClick={()=>save(null)}>{c("从今天移除","Remove from Today")}</Button>}
      <span className={s.grow}/>
      <Button variant="plain" onClick={close}>{c("取消","Cancel")}</Button>
      <Button type="submit" variant="primary" disabled={request.busy || !!status && !done}>{c("保存日程设置","Save agenda settings")}</Button>
    </div>
  </form>;
}
