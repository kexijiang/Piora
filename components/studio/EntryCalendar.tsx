"use client";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Entry, EntryPage, Field, StudioApp } from "@/lib/studio/types";
import { calendarTitle, calendarTitles, civilDate, monthGrid, shiftDay, shiftMonth } from "@/lib/studio/calendar";
import { CalendarSettings } from "./CalendarSettings";
import { post } from "./client";
import { useRequest, useStudio } from "./state";
import { Action, Button, Loading, Problem, s } from "./UI";
import style from "./calendar.module.css";

export interface CalendarSelection { dateField: string; month: string; day?: string }
type Props = {
  app:StudioApp;
  dates:Field[];
  selection:CalendarSelection;
  select:(next:CalendarSelection)=>void;
  data?:EntryPage;
  failed:boolean;
  locked:boolean;
  refresh:()=>void;
  edit:(row:Entry)=>void;
};

export function EntryCalendar({app,dates,selection,select,data,failed,locked,refresh,edit}:Props) {
  const {c,lang,go,toast,state} = useStudio();
  const {dateField,month,day} = selection;
  const [settings,configure] = useState(false);
  const [target,setTarget] = useState("");
  const [focused,focus] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const drag = useRef<Entry | null>(null);
  const request = useRequest();
  const disabled = app.archived || locked || request.busy;
  const days = monthGrid(month);
  const today = state.today.date;
  const tabbable = days.includes(focused) && focused ? focused : day || (days.includes(today) ? today : month+"-01");
  const counts = new Map(data?.days?.map(item=>[item.day,item]));
  const titleField = app.agenda ? app.agenda.title : calendarTitles(app.spec)[0]?.name;
  const prior=shiftMonth(month,-1), next=shiftMonth(month,1);
  const names=lang==="zh-CN" ? ["一","二","三","四","五","六","日"] : ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  const full = (date:string) => new Date(date).toLocaleDateString(lang,{timeZone:"UTC",month:"long",day:"numeric",weekday:"short",year:"numeric"});

  function move(row:Entry,date:string) {
    if (disabled || row.values[dateField]===date) return;
    void request.execute(signal=>post("entry.reschedule",{
      appId:app.id,appRevision:app.revision,id:row.id,revision:row.revision,field:dateField,value:date,
    },signal),()=>{
      toast(c("已改期到 ","Rescheduled for ")+date);
      if (day) select({...selection,day:date});
      refresh();
    });
  }
  function chooseMonth(value:string) {
    if (value!==month && civilDate(value+"-01")) select({dateField,month:value});
  }
  useLayoutEffect(()=>{
    if (!refocus.current || !focused) return;
    refocus.current = false;
    grid.current?.querySelector<HTMLButtonElement>('[data-day="'+focused+'"]')?.focus();
  },[focused,month]);
  function navigate(e:KeyboardEvent<HTMLButtonElement>,date:string) {
    const index=(new Date(date).getUTCDay()+6)%7;
    const distances:Record<string,number>={ ArrowLeft:-1,ArrowRight:1,ArrowDown:7,ArrowUp:-7,Home:-index,End:6-index };
    if (e.ctrlKey || e.altKey || e.metaKey || !Object.hasOwn(distances,e.key)) return;
    e.preventDefault();
    const value=shiftDay(date,distances[e.key]);
    if (!value || value===date) return;
    refocus.current=true;
    focus(value);
    chooseMonth(value.slice(0,7));
  }
  return <section className={s.short} data-calendar="">
    <div className={s.row}>
      <Action label={c("上个月","Previous month")} icon="arrowleft" disabled={!prior || locked} onClick={()=>chooseMonth(prior)} />
      <input key={month} type="month" className={style.month} min="0001-01" max="9999-12" aria-label={c("日历月份","Calendar month")}
        defaultValue={month} disabled={locked} onBlur={e=>{if (!civilDate(e.target.value+"-01")) e.target.value=month;}}
        onChange={e=>chooseMonth(e.target.value)} />
      <Action label={c("下个月","Next month")} icon="arrowright" disabled={!next || locked} onClick={()=>chooseMonth(next)} />
      <Button small disabled={locked} onClick={()=>{focus(today);select({dateField,month:today.slice(0,7),day:today});}}>{c("今天","Today")}</Button>
      <span className={s.grow}/>
      {dates.length>1 ? <select disabled={locked} aria-label={c("日期字段","Date field")} value={dateField}
        onChange={e=>{ configure(false); select({...selection,dateField:e.target.value}); }}>
        {dates.map(field=><option key={field.name}>{field.name}</option>)}
      </select> : <span className={s.meta}>{dateField}</span>}
      {!app.archived && <Button small icon="calendar" variant={app.agenda ? "soft" : "normal"} aria-expanded={settings} disabled={locked}
        onClick={()=>configure(!settings)}>{app.agenda ? c("日程设置","Agenda settings") : c("在今天显示","Show on Today")}</Button>}
    </div>
    {settings && !app.archived && !locked && <CalendarSettings key={app.agendaRevision} app={app} dateField={dateField} close={()=>configure(false)} />}
    <Problem error={request.error} retry={()=>{request.setError("");refresh();}} />
    <div ref={grid} className={style.grid} role="group" aria-label={c("记录日历","Entry calendar")+" · "+month} aria-busy={!data && !failed}>
      {names.map(label=><div key={label} className={style.weekday}>{label}</div>)}
      {days.map((date,i)=>{
        if (!date) return <span key={i} aria-hidden="true" className={style.blank}/>;
        const info = counts.get(date);
        const count = info?.count ?? 0;
        const label = full(date)+(data ? " · "+count+c(" 条"," entries") : "")+(info?.title ? " · "+info.title : "");
        return <button type="button" key={date} data-day={date} className={style.day} title={label}
          tabIndex={tabbable===date ? 0 : -1} onFocus={()=>focus(date)} onKeyDown={e=>navigate(e,date)}
          aria-label={label} aria-pressed={day===date} aria-current={date===today ? "date" : undefined}
          data-target={target===date} disabled={locked} onClick={()=>select({...selection,day:day===date ? undefined : date})}
          onDragOver={event=>{
            if (drag.current && !disabled) { event.preventDefault();event.dataTransfer.dropEffect="move";setTarget(date); }
          }}
          onDragLeave={event=>{ if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(""); }}
          onDrop={event=>{
            if (!drag.current) return;
            event.preventDefault();
            const row=drag.current;drag.current=null;setTarget("");move(row,date);
          }}>
          <span>{Number(date.slice(-2))}</span>
          {count>0 && <span className={style.count}>{count.toLocaleString(lang)}</span>}
          {info?.title && <span className={style.excerpt}>{info.title}</span>}
        </button>;
      })}
    </div>
    <div className={s.row} aria-live="polite">
      <strong>{day ? full(day) : month}</strong>
      {data && <span className={s.meta}>{data.count.toLocaleString(lang)}{c(" 条"," entries")}</span>}
      {day && <Button small variant="plain" disabled={locked} onClick={()=>select({dateField,month})}>{c("查看整月","Whole month")}</Button>}
      <span className={s.grow}/>
      {!app.archived && <span className={s.meta}>{c("拖到另一天，或点编辑改期。","Drag to a day or edit to reschedule.")}</span>}
    </div>
    {!data ? !failed && <Loading/> : data.count===0 ?
      <div className={style.empty}>{day ? c("这一天没有匹配的记录。添加记录时会填入这一天。","No matches. New entries will use this day.") :
        c("本月没有匹配的记录。未填日期的记录可在表格中查看。","No matches this month. Find undated entries in the table.")}</div>
    : <div className={style.records}>
      {data.rows.map(row=>{
        const title=calendarTitle(row,titleField) || app.spec.title;
        const status=app.agenda?.status && row.values[app.agenda.status];
        const done=!!status && status===app.agenda?.done;
        return <article key={row.id} className={style.record} data-calendar-entry={row.id} data-done={done}
          draggable={!disabled} onDragStart={event=>{
            drag.current=row;
            event.dataTransfer.setData("application/x-piora-entry",row.id);
            event.dataTransfer.effectAllowed="move";
          }} onDragEnd={()=>{drag.current=null;setTarget("");}}>
          <time dateTime={row.values[dateField]}>{row.values[dateField]}</time>
          <strong className={s.grow}>{title}</strong>
          {status && <span className={style.status}>{status}</span>}
          {row.runId && <Action icon="history" label={c("查看任务","Open task")} onClick={()=>go({view:"run",id:row.runId!})}/>}
          {!app.archived && <Action icon="edit" label={c("编辑记录","Edit entry")+" · "+title} disabled={disabled} onClick={()=>edit(row)}/>}
        </article>;
      })}
    </div>}
  </section>;
}
