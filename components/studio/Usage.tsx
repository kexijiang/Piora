"use client";

import { useState } from "react";
import type { UsageKind, UsageReport, UsageTotals } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { usePageState, useStudio, useView, type Copy } from "./state";
import { money, stamp } from "./labels";
import { Action, Button, Empty, Heading, Loading, Problem, Switcher, Title, s } from "./UI";
import home from "./home.module.css";
import v from "./usage.module.css";

function purpose(kind:UsageKind,c:Copy) {
  return {
    design:c("设计应用","App design"),research:c("资料问答","Library Q&A"),extract:c("整理记录","Extract entries"),
    prompt:c("询问模型","Model step"),agent:c("智能体会话","Agent"),
  }[kind];
}
export function tokenCount(row:UsageTotals,lang:string) {
  return row.records && row.records === row.unreported ? "—" : row.tokens.toLocaleString(lang);
}
function Trend({days}:{days:UsageReport["daily"]}) {
  const {lang,c}=useStudio();
  const [key,focus]=useState<string>();
  const selection=days.find(d=>d.date===key) ?? days.at(-1)!;
  const max=Math.max(1,...days.map(d=>d.tokens));
  return <div className={s.stack}>
    <div className={s.row}>
      <strong className={s.grow}>{c("每日用量","Daily usage")}</strong>
      <span className={s.meta} aria-live="polite">{selection.date} · {tokenCount(selection,lang)} tokens · {money(selection.estimated)}</span>
    </div>
    <div className={v.chart} onMouseLeave={()=>focus(undefined)}>
      {days.map(d=>{
        const label=d.date+" · "+tokenCount(d,lang)+" tokens · "+money(d.estimated);
        return <button type="button" key={d.date} aria-label={label} title={label} aria-pressed={d.date===selection.date}
          onPointerEnter={()=>focus(d.date)} onClick={()=>focus(d.date)} onFocus={()=>focus(d.date)}>
          <i style={{height:(d.tokens ? Math.max(3,d.tokens/max*100):0)+"%"}} />
        </button>;
      })}
    </div>
    <div className={v.dates}>{[days[0],days[Math.floor(days.length/2)],days.at(-1)!].map(d=>
      <span className={s.meta} key={d.date}>{d.date.slice(5)}</span>)}</div>
  </div>;
}

function Breakdown({rows}:{rows:(UsageTotals & {name:string})[]}) {
  const {c,lang}=useStudio();
  const largest = Math.max(1,...rows.map(row=>row.tokens));
  return <div className={s.list}>{rows.map((row,i)=>
    <div className={v.breakdown} key={i}>
      <div className={s.short}>
        <span>{row.name}</span>
        <div className={v.bar}><i style={{width:row.tokens/largest*100+"%"}} /></div>
      </div>
      <span className={s.meta}>{row.records} {c("笔","records")}</span>
      <span>{tokenCount(row,lang)} <span className={s.meta}>tokens</span></span>
      <span>{money(row.estimated)}</span>
    </div>)}</div>;
}

export function StudioUsage({appId}:{appId?:string}) {
  const {c,lang,state,go}=useStudio();
  const [days,period] = usePageState<"1"|"7"|"30">("usage-range","7");
  const [app,filter]=usePageState("usage-app",appId ?? "");
  const {data,error,refresh} = useView<UsageReport>("usage",{days,id:app || undefined},15000);
  const title = (id?:string) => state.apps.find(a=>a.id===id)?.spec.title;
  const describe = (kind:UsageKind,id?:string)=>id ? (title(id) ?? c("原应用","Original app"))+" · "+purpose(kind,c) : purpose(kind,c);
  const total=data?.totals;
  return <div className={s.section}>
    <Title title={c("工作室用量","Studio usage")} subtitle={c("按模型响应时间统计本机工作室的用量。价格来自模型配置，只作估算。",
      "Studio activity by response time on this computer. Costs are estimates based on model configuration.")} />
    <div className={s.row}>
      <Switcher label={c("日期范围","Period")} value={days} onChange={period} items={[
        ["1",c("今天","Today")],["7",c("近 7 天","7 days")],["30",c("近 30 天","30 days")],
      ]} />
      <span className={s.grow} />
      <select className={v.filter} value={app} onChange={e=>filter(e.target.value)} aria-label={c("用量范围","Usage scope")}>
        <option value="">{c("全部工作室","All Studio activity")}</option>
        {state.apps.map(a=><option key={a.id} value={a.id}>{a.spec.title}</option>)}
      </select>
      <Action label={c("刷新用量","Refresh usage")} icon="reload" onClick={refresh} />
    </div>
    <Problem error={error} retry={refresh}/>
    {!data || !total ? !error && <Loading /> : !total.records ? <Empty title={c("这段时间没有模型用量记录","No model receipts for this period")} icon="chart-no-axes-column">
      {c("纯本机步骤不调用模型。","Local steps do not call a model.")}
    </Empty> : <>
      <div className={home.meters} data-usage-totals="">
        {[[c("用量记录","Receipts"),total.records],[c("已报告 tokens","Reported tokens"),tokenCount(total,lang)],
          [c("已知费用估算","Known estimates"),money(total.estimated)],[c("缺少费用","Unpriced"),total.unpriced]].map(([name,value])=>
          <div key={name}><div className={s.meta}>{name}</div><strong>{value}</strong></div>)}
      </div>
      <p className={s.hint}>{c("模型回复无效也可能产生费用。一项智能体任务可能有多笔记录。没有收到的用量和报价无法计入。",
        "Unusable replies may incur charges. Agents can have multiple receipts. Missing usage and prices are excluded.")}
        {!!total.unreported && c(" 缺少 token 数的记录有 "+total.unreported+" 笔。"," Missing token counts on "+total.unreported+" receipts.")}</p>
      {data.daily.length>1 && <Trend days={data.daily} />}
      <section className={s.short}>
        <Heading>{c("按用途","By activity")}</Heading>
        <Breakdown rows={data.sources.map(r=>({...r,name:describe(r.kind,r.appId)}))} />
      </section>
      <section className={s.short}>
        <Heading>{c("按模型","By model")}</Heading>
        <Breakdown rows={data.models.map(r=>({...r,name:r.model}))} />
      </section>
      <section className={s.short}>
        <Heading>{c("最近明细","Recent receipts")} · {data.latest.length}</Heading>
        <div className={s.list}>{data.latest.map((item,i)=>{
          const content=<>
            <div className={s.grow+" "+s.short}>
              <strong>{describe(item.kind,item.appId)}{item.index!=null && " · "+c("第 "+(item.index+1)+" 步","Step "+(item.index+1))}</strong>
              <span className={s.meta}>{stamp(item.at,lang)} · {item.model}</span>
            </div>
            <span>{item.tokens ? item.tokens.toLocaleString(lang) : "—"} tokens · {money(item.cost)}</span>
          </>;
          return <div key={i} className={s.item}>{item.runId ?
            <Button className={v.receipt} variant="plain" onClick={()=>go({view:"run",id:item.runId!})}>{content}<AliIcon name="chevron-right" size={14}/></Button> :
            <div className={v.receipt}>{content}</div>}</div>;
        })}</div>
      </section>
    </>}
  </div>;
}
