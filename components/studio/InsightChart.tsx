"use client";

import { useRef, useState } from "react";
import type { Bar, EntryScope, Figure, InsightResult, InsightSettings, Period } from "@/lib/studio/insight-options";
import { chartPoints, figureText, intervalLabel, targetProgress } from "@/lib/studio/insight-display";
import { useStudio, useView, type Copy } from "./state";
import { Button, Heading, s } from "./UI";
import v from "./insight.module.css";

export function periodLabel(period: Period,c: Copy) {
  return { "7":c("近 7 天","Last 7 days"),"30":c("近 30 天","Last 30 days"),
    month:c("本月","This month"),year:c("本年","This year"),
    all:c("全部日期","All dates"),custom:c("自选日期","Custom range") }[period];
}

const range = (value: Pick<Bar,"start"|"end">) => value.start+(value.start===value.end ? "" : " – "+value.end);
const amount = (value: Figure) => value.included ? figureText(value.amount) : "—";
function detail(item: Figure, c: Copy) {
  return item.rows + c(" 条记录"," entries") + (item.included===item.rows ? "" : " · " + item.included + c(" 条含有效数值"," numeric"));
}

export function GoalMeter({value,options}:{value:Figure;options:InsightSettings}) {
  const { c } = useStudio();
  const target = options.goal!;
  const {width,label} = targetProgress(value.amount,target);
  const period = options.period==="custom" ? options.start+" – "+options.end : periodLabel(options.period,c);
  const name = period+" · "+(options.measure || c("记录数","Entries"));
  return <div className={v.goal} data-studio-goal="">
    <span className={s.row}>
      <span className={s.meta}>{name}</span>
      <span className={s.meta}>{figureText(value.amount)} / {figureText(target)}</span>
      <span className={s.grow} /><strong>{label}</strong>
    </span>
    <span className={v.rail} role="progressbar" aria-label={name} aria-valuenow={width} aria-valuetext={label}>
      <span style={{width:width+"%"}} />
    </span>
  </div>;
}

export function HomeGoal({ id,revision,options,version }: { id:string;revision:number;options:InsightSettings;version:string }) {
  const { state,go,c }=useStudio();
  const {data,error}=useView<Figure>("goal",{id,revision,version,today:state.today.date});
  return <button type="button" onClick={()=>go({view:"app",id,tab:"insight"})} className={v.quick}
    title={c("打开统计","Open insights")}>
    {error ? <span className={s.meta}>{c("打开统计查看目标","Open insights to check the goal")}</span> :
      data ? <GoalMeter options={options} value={data}/> : <span className={s.meta}>{c("正在核对目标…","Checking target…")}</span>}
  </button>;
}

type ShowRows = (query: Partial<EntryScope>)=>void;

function Timeline({data,name,show}:{data:InsightResult;name:string;show:ShowRows}) {
  const { c }=useStudio();
  const root=useRef<HTMLDivElement>(null);
  const [active,set]=useState<string>();
  const { series,interval }=data;
  const position=series.findIndex(item=>item.start===active);
  // Preserve a user's selected date across refreshes. A shortened range
  // after an edit or undo must still have one keyboard entry point.
  const index=position<0 ? series.findLastIndex(item=>item.rows>0) : position;
  const {base,points}=chartPoints(series);
  const selected=series[index] || series[0];
  const width = interval==="day" ? 18 : interval==="month" ? 33 : 44;
  const jump=(point:Bar)=>show({start:point.start,end:point.end});
  const tick=Math.max(1,Math.ceil(series.length/6));
  const label=interval==="day" ? c("按日","Daily") : interval==="month" ? c("按月","Monthly") : c("按年","Yearly");
  return <section className={s.box+" "+s.stack} data-insight-timeline="">
    <Heading actions={<Button small onClick={()=>show({})}>{c("查看全部明细","View all entries")}</Button>}>
      {label} · {name}
    </Heading>
    <div className={s.row}>
      <div className={s.grow}>
        <div className={s.meta}>{range(selected)}</div>
        <span className={s.row}><strong className={v.current}>{amount(selected)}</strong>
          <span className={s.meta}>{detail(selected,c)}</span></span>
      </div>
      <Button small variant="plain" icon="arrowright" disabled={!selected.rows} onClick={()=>jump(selected)}>
        {c("查看这段时间","View this range")}
      </Button>
    </div>
    <div className={v.scroll}>
      <div className={v.graph} ref={root} role="group" aria-label={label+" · "+name}
        style={{minWidth:series.length*width+"px"}}>
        <span className={v.zero} style={{bottom:base+"%"}} />
        {series.map((bar,i)=>{
          const paint=points[i];
          const caption=range(bar)+" · "+amount(bar)+" · "+detail(bar,c);
          return <button type="button" key={bar.start} data-bar-date={bar.start} aria-label={caption}
            aria-disabled={!bar.rows} tabIndex={i===index ? 0 : -1}
            data-selected={i===index} data-negative={paint.negative}
            onFocus={()=>set(bar.start)} onPointerEnter={()=>set(bar.start)} onClick={()=>{if (bar.rows) jump(bar);}}
            onKeyDown={e=>{
              const to = e.key==="Home" ? 0 : e.key==="End" ? series.length-1 :
                e.key==="ArrowLeft" ? i-1 : e.key==="ArrowRight" ? i+1 : undefined;
              if (to===undefined) return;
              e.preventDefault();
              const target=root.current?.querySelectorAll("button")[to];
              target?.focus();
            }}>
            {bar.included>0 && <i style={{bottom:paint.bottom+"%",height:paint.height+"%"}} data-zero={paint.zero} />}
            {(i===0 || (i%tick===0 && i+tick<series.length-1) || i===series.length-1) && <span>{intervalLabel(bar,interval)}</span>}
          </button>;
        })}
      </div>
    </div>
    <details className={s.meta}>
      <summary>{c("逐期数据","Period details")}</summary>
      <div className={s.list}>{series.map(point=><button type="button" key={point.start} className={v.detail}
        disabled={!point.rows} onClick={()=>jump(point)}>
        <span>{range(point)}</span><span>{detail(point,c)}</span><b>{amount(point)}</b>
      </button>)}</div>
    </details>
  </section>;
}

export function Charts({data,options,show}:{data:InsightResult;options:InsightSettings;show:ShowRows}) {
  const { c }=useStudio();
  const {dimension,measure}=options;
  const metric=measure || c("记录数","Entries");
  const groups = [...data.groups,...(data.other ? [data.other] : [])];
  const {base,points}=chartPoints(groups);
  return <div className={v.charts}>
    <Timeline data={data} name={metric} show={show} />
    {dimension && <section className={s.box+" "+s.stack} data-insight-groups="">
      <Heading>{c("按","By ")}{dimension}{c("分组","")}</Heading>
      <div className={s.list}>{groups.map((g,i)=>{
        const member="member" in g ? String(g.member) : undefined;
        const label=member===undefined ? c("其余合计","Remaining groups") : member || c("未填写","Blank");
        const point=points[i];
        return <button type="button" className={v.group} key={i} disabled={member===undefined}
          onClick={()=>show({dimension,member})} data-negative={point.negative}>
          <span className={s.line}><span className={s.grow+" "+s.cut} title={label}>{label}</span>
            <strong>{amount(g)}</strong></span>
          <span className={v.strip}>
            <i style={{left:point.bottom+"%",width:point.height+"%"}} />
            <span style={{left:base+"%"}}/>
          </span>
          <span className={s.meta}>{detail(g,c)}</span>
        </button>;
      })}</div>
      {data.other && <p className={s.meta}>{c("列出数值最高的十组。超长旧文本并入其余合计。","Top ten by amount. Long historical values are in the remainder.")}</p>}
    </section>}
  </div>;
}
