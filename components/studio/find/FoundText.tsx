"use client";

import { useLayoutEffect, useRef } from "react";
import type { Pointer } from "@/lib/studio/find/contracts";
import { matchesHere, taskValue } from "@/lib/studio/find/match";
import type { Run } from "@/lib/studio/types";
import { Notice, s } from "../UI";
import { useStudio } from "../state";
import { positionName } from "./present";
import css from "./finder.module.css";

export function FoundText({text,found}:{text:string;found?:Pointer}) {
  const highlight=useRef<HTMLElement>(null);
  const active=found && matchesHere(text,found);
  useLayoutEffect(()=>{
    if (active) highlight.current?.scrollIntoView({block:"nearest"});
  },[active,found]);
  return <pre tabIndex={text.length>240 ? 0 : undefined}>
    {active && found ? <>
      {text.slice(0,found.offset)}<mark ref={highlight}>{found.term}</mark>{text.slice(found.offset+found.term.length)}
    </> : text || "—"}
  </pre>;
}

export function ChangedHit() {
  const {c}=useStudio();
  return <Notice warning>{c("内容在查找后有更新，这里显示当前版本。请返回重新核对。",
    "This item changed after the search. You are viewing the current version. Go back to check again.")}</Notice>;
}

export function RunMatch({run,found}:{run:Run;found?:Pointer}) {
  const {c}=useStudio();
  if (!found) return null;
  const text=taskValue(run,found.position);
  if (!text || found.revision!==run.revision || !matchesHere(text,found)) return <ChangedHit/>;
  if (found.position.via==="title") return null;
  return <section className={css.record+" "+s.shade+" "+s.short} data-found-run="">
    <span className={s.meta}>{c("查找位置","Search match")} · <bdi>{positionName(found.position,c)}</bdi></span>
    <FoundText text={text} found={found}/>
  </section>;
}
