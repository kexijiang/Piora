"use client";

import type { Attempt } from "@/lib/studio/types";
import { details } from "./summary";
import { useStudio } from "../state";
import { s } from "../UI";
import v from "./checks.module.css";

export function Verification({commands,attempt}:{commands?:string[];attempt?:Attempt}) {
  const {c}=useStudio();
  if (!commands?.length) return null;
  const {title,lines,state,note}=details(commands,attempt,c);
  return <div className={v.receipt} data-verification={state}>
    <strong>{title}</strong>
    {lines.map(({command,status},i)=><div className={s.row} key={i}>
      <span className={s.meta}>{i+1}.</span><code dir="ltr">{command}</code>
      {status && <span className={s.meta}>{status}</span>}
    </div>)}
    <div className={s.meta}>{note}</div>
  </div>;
}
