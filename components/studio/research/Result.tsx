"use client";

import type { ReactNode } from "react";
import type { Passage, Usage } from "@/lib/studio/types";
import { answerLinks, excerptKey, excerptText } from "@/lib/studio/research/excerpts";
import { useStudio } from "../state";
import { Button, CopyButton, Cost, Empty, Heading, Notice, s } from "../UI";
import { Quote } from "../Quote";
import { current, PassageView, sourcePage, type Picker } from "./PassageView";
import lib from "../library.module.css";

export interface Result {
  hits:Passage[];
  answer?:string;
  usage?:Usage[];
  question:string;
  fromSelection?:boolean;
}

function Annotated({text,hits}:{text:string;hits:Passage[]}) {
  const {c,go,state}=useStudio();
  const {links,unresolved,count,clipped}=answerLinks(text,hits.length);
  const segments:ReactNode[]=[];
  let offset=0;
  for (const {at,label,index} of links) {
    const hit=hits[index];
    const available=current(state.sources,hit);
    segments.push(text.slice(offset,at),available ?
      <button type="button" className={lib.citation} key={at} title={hit.title}
        onClick={()=>go(sourcePage(hit))}>{label}</button> : label);
    offset=at+label.length;
  }
  segments.push(text.slice(offset));
  return <>
    <pre data-model-answer="">{segments}</pre>
    {(!count || unresolved.length>0 || clipped) && <Notice warning>
      {!count && <p>{c("回答没有可核对的引用编号，请对照下方原文。","No valid reference numbers. Check the excerpts below.")}</p>}
      {!!unresolved.length && <p>{c("没有对应原文的编号","Unmatched references")} · {unresolved.join(" ")}</p>}
      {clipped && <p>{c("引用过多，仅链接前 160 处有效编号。","Only the first 160 valid references are linked.")}</p>}
    </Notice>}
    <span className={s.hint}>{c("模型生成。编号对应原文，仍须核对回答是否准确。","Model output. The reference numbers identify excerpts. Check whether they support the claims.")}</span>
  </>;
}

export function Results({result,picker}:{result:Result;picker?:Picker}) {
  const { c, state, go }=useStudio();
  const {hits,question,answer}=result;
  const stale=hits.some(hit=>!current(state.sources,hit));
  const notes=answer && question+"\n\n"+answer+"\n\n"+excerptText(hits);
  return <section className={s.stack} aria-label={answer?c("资料回答","Research answer"):c("检索结果","Search results")}>
    <Heading>{question}</Heading>
    {stale && <Notice warning>{c("部分资料已变更或移除。这里显示上次取得的文字，请重新检索。","Some sources changed or were removed. These are previous results. Run the search again.")}</Notice>}
    {answer && <div className={s.box+" "+s.short}>
      <Annotated text={answer} hits={hits} />
      <div className={s.row}>
        <CopyButton text={answer} />
        <Quote title={question} text={answer+"\n\n"+hits.map((hit,i)=>"["+(i+1)+"] "+hit.title).join("\n")} />
        {notes && <Button small icon="save" onClick={()=>go({view:"add-source",seed:{
          title:question.replace(/\s+/g," ").slice(0,80).replace(/[\ud800-\udbff]$/,""),text:notes,
        }})}>{c("保存回答和原文","Save answer with excerpts")}</Button>}
      </div>
    </div>}
    {result.usage?.map((u,i)=><div key={i} className={s.row}>
      <span className={s.meta}>{i===0 && !result.fromSelection?c("提炼关键词","Query expansion"):c("整理回答","Answer")}</span>
      <Cost usage={u} />
    </div>)}
    {hits.length ? <div className={s.short}>
      {hits.map((hit,i)=><PassageView key={excerptKey(hit)} hit={hit} number={i+1}
        term={answer ? undefined : question} picker={picker} />)}
    </div> : <Empty icon="file-search" title={c("没有找到相关原文","No matching passages")}>
      {c("换一个较短的关键词，或检查选中的资料。","Try a shorter phrase or check the selected sources.")}
    </Empty>}
  </section>;
}
