"use client";

import { shiftDay } from "@/lib/studio/calendar";
import { dayList,type Bucket,type Recap,type Span } from "@/lib/studio/recap/contracts";
import { scope } from "@/lib/studio/recap/compose";
import { stamp } from "../labels";
import { usePageState,useStudio,useView } from "../state";
import { Action,Button,Choice,Loading,Problem,Switcher,Title,s } from "../UI";
import { Breakdown } from "./Breakdown";
import { WriteUp,memoKey } from "./WriteUp";
import r from "./recap.module.css";

interface Filter {
  span:Span;
  date:string;
  archived:boolean;
  id?:string;
  bucket?:Bucket;
  page:number;
}

export function WorkRecap() {
  const {c,state,lang}=useStudio();
  const today=state.today.date;
  const [filter,set]=usePageState<Filter>("recap",()=>({date:today,span:"week",archived:false,page:0}));
  const [compose,edit]=usePageState("recap-edit",false);
  const {date,span,archived,id}=filter;
  const week=span==="week";
  const valid=dayList(date,span).length>0;
  const apps=state.apps.filter(app=>archived || !app.archived);
  const titles=new Set<string>(),duplicates=new Set<string>();
  for (const app of apps) {
    if (titles.has(app.spec.title)) duplicates.add(app.spec.title);
    titles.add(app.spec.title);
  }
  const missing=!!id && !apps.some(app=>app.id===id);
  const {data,error,refresh}=useView<Recap>(valid && !missing ? "recap":undefined,{...filter,archived:Number(archived)});
  function scopeChange(patch:Partial<Filter>) {
    set({...filter,page:0,bucket:undefined,...patch});
  }
  const previous=valid ? shiftDay(date,week?-7:-1) : "";
  const next=valid ? shiftDay(date,week?7:1) : "";
  return <div className={s.section} data-work-recap="">
    <Title title={c("工作小结","Work recap")}
      subtitle={c("按本机日期回看工作室任务和记录。整理日报或周报时可补充自己的进展，不调用模型。",
        "Review Studio runs and entries by local date. Write a daily or weekly update without a model.")}
      actions={<>
        <Action label={c("刷新小结","Refresh recap")} icon="reload" onClick={refresh}/>
        <Button icon={compose ? "arrowleft":"file"} variant={compose ? "normal":"primary"}
          disabled={!data && !compose} onClick={()=>edit(!compose)}>
          {compose ? c("查看明细","View activity"):c("整理小结","Write recap")}
        </Button>
      </>}/>
    <div className={s.short}>
      <div className={s.row}>
        <Switcher label={c("小结周期","Period")} value={span} onChange={value=>scopeChange({span:value})}
          items={[["day",c("按天","Day")],["week",c("按周","Week")]]}/>
        <div className={s.row}>
          <Action icon="arrowleft" label={week ? c("上一周","Previous week"):c("前一天","Previous day")}
            disabled={!dayList(previous,span).length} onClick={()=>scopeChange({date:previous})}/>
          <input aria-label={c("小结日期","Report date")} type="date" className={r.date}
            min="1970-01-01" max="9998-12-31" value={date} onChange={e=>scopeChange({date:e.target.value})}/>
          <Action icon="arrowright" label={week ? c("下一周","Next week"):c("后一天","Next day")}
            disabled={!dayList(next,span).length} onClick={()=>scopeChange({date:next})}/>
          <Button small variant="plain" onClick={()=>scopeChange({date:today})}>{c("回到今天","Today")}</Button>
        </div>
        <span className={s.grow}/>
        <select className={r.select} aria-label={c("小结应用范围","App scope")} value={id ?? ""}
          onChange={e=>scopeChange({id:e.target.value || undefined})}>
          <option value="">{c("所有应用","All apps")}</option>
          {missing && <option value={id}>{c("原应用不在范围内","App no longer in scope")}</option>}
          {apps.map(app=><option value={app.id} key={app.id}>
            {app.spec.title}{duplicates.has(app.spec.title) ? " · "+app.id.slice(0,8):""}{app.archived ? c("（已归档）"," (archived)"):""}
          </option>)}
        </select>
        <Choice checked={archived} onChange={value=>scopeChange({archived:value,
          id:!value && state.apps.some(app=>app.id===id && app.archived) ? undefined:id})}>
          {c("包含已归档","Include archived")}
        </Choice>
      </div>
      {!valid && <p role="alert" className={s.hint}>{c("请补全日期。","Enter a valid date.")}</p>}
      {missing && <div className={s.row}>
        {c("应用已归档或移除。","This app was archived or removed.")}
        <Button small onClick={()=>scopeChange({id:undefined})}>{c("查看其他应用","View other apps")}</Button>
      </div>}
      <Problem error={error} retry={refresh}/>
      {valid && !missing && !data && !error && <Loading/>}
    </div>
    {data && !error && <>
      <div className={s.short} data-recap-period="">
        <div className={s.row}>
          <h2>{scope(data)}</h2>
          {data.detail && <strong className={s.cut}><bdi>{data.apps[0].title}</bdi></strong>}
          <span className={s.meta}>{c("截至 ","As of ")}{stamp(data.asOf,lang,true)}</span>
        </div>
        <p className={s.meta}>{c("任务按最后更新时间归入一天，记录按创建时间。仅统计仍保留的数据。进行中的任务再次更新后，统计也会变化。",
          "Each retained run counts on the date of its last update. Entries count on creation. Running tasks can change these numbers.")}</p>
      </div>
      {compose ? <WriteUp report={data} key={memoKey(data)}/> :
        <Breakdown report={data} choose={(id,bucket)=>scopeChange({id,bucket})}
          day={date=>scopeChange({date,span:"day"})} page={page=>set({...filter,page})}/>}
    </>}
  </div>;
}
