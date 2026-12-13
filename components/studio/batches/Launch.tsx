"use client";
import { useMemo, useRef, useState } from "react";
import type { Entry } from "@/lib/studio/types";
import { useStudio } from "../state";
import { Button, Empty, Title, s } from "../UI";
import { Connect, compose, type Link } from "./Connect";
import { SelectRows, type LaunchPage } from "./Select";
import { Verify } from "./Verify";
import style from "./batch.module.css";

export function LaunchBatch({page}:{page:LaunchPage}) {
  const { c,state,back }=useStudio();
  const [rows,select]=useState<Entry[]>([]);
  const [offset,move]=useState(page.page);
  const [link,change]=useState<Link>();
  const [phase,set]=useState<"select"|"map"|"verify">("select");
  const top=useRef<HTMLDivElement>(null);
  const source=state.apps.find(a=>a.id===page.source && !a.archived && a.revision===page.revision);
  const target=link && state.apps.find(a=>a.id===link.id && !a.archived && a.revision===link.revision);
  const data=useMemo(()=>link ? compose(rows,link) : [],[link,rows]);
  if (!source) return <Empty icon="database" title={c("来源应用已变化","Source app changed")}
    action={<Button onClick={back}>{c("返回记录","Back to entries")}</Button>}/>;
  const active=phase==="verify" && !target ? "map" : phase;
  const jump=(next:typeof phase)=>{
    set(next);
    top.current?.closest("main")?.scrollTo({top:0});
    top.current?.focus({preventScroll:true});
  };
  return <div className={s.section} data-batch-launch={active} tabIndex={-1} ref={top}>
    <Title title={c("批量运行","Run a batch")} icon={source.spec.icon} subtitle={source.spec.title+" · v"+source.revision}/>
    <ol className={style.trail}>
      {(["select","map","verify"] as const).map((key,i)=><li key={key} aria-current={active===key ? "step" : undefined}>
        <span>{i+1}</span>{[c("选记录","Select"),c("连接输入","Map"),c("核对并试跑","Review")][i]}
      </li>)}
    </ol>
    {active==="select" && <SelectRows page={page} source={source} offset={offset} move={move}
      rows={rows} select={select} next={()=>jump("map")}/>}
    {active==="map" && <Connect source={source} target={target} link={link} rows={rows}
      change={value=>{change(value);set("map");}} next={()=>jump("verify")} back={()=>jump("select")}/>}
    {active==="verify" && target && <Verify source={source} target={target} initial={data} back={()=>jump("map")}/>}
  </div>;
}
