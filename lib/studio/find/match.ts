import type { Entry, Run, Source, StudioApp } from "../types.ts";
import { asciiFold } from "../research/excerpts.ts";
import type { Pointer, Position, Preview } from "./contracts.ts";

/** All locators and offsets use the same UTF-16 units as the source reader. */
function start(text:string, offset:number) {
  return offset>0 && /[\udc00-\udfff]/.test(text.charAt(offset)) ? offset-1 : offset;
}

export function matchesHere(text:string, pointer:Pointer) {
  return text.slice(pointer.offset,pointer.offset+pointer.term.length)===pointer.term;
}

export function taskValue(run:Run, point:Position) {
  if (point.via==="title") return run.app.spec.title;
  if (point.via==="input") return run.inputs[point.field];
  if (point.via==="error" || point.via==="output") {
    const item=run.attempts[point.attempt];
    if (item && item.index===point.step) return item[point.via];
  }
}

/** This is also the allow-list for visible fields. Never search serialized
 * JSON keys, credentials, hidden prompts, command arguments, or raw proofs. */
export function matcher(value:string) {
  const target=asciiFold(value);
  const insensitive=/[a-z]/.test(target);
  function match(revision:number, position:Position, text?:string):Preview|undefined {
    if (!text) return;
    const offset=(insensitive ? text.replace(/[A-Z]+/g,c=>c.toLowerCase()) : text).indexOf(target);
    if (offset<0) return;
    const end=offset+target.length;
    const left=start(text,Math.max(0,offset-42));
    const right=start(text,Math.min(end+72,text.length));
    return {
      revision,position,offset,term:text.slice(offset,end),
      before:(left ? "…" : "")+text.slice(left,offset),
      after:text.slice(end,right)+(right<text.length ? "…" : ""),
    };
  }

  return {
    app({spec,revision}:StudioApp) {
      const header=match(revision,{via:"title"},spec.title) ?? match(revision,{via:"description"},spec.description);
      if (header) return header;
      for (const {name} of spec.fields) {
        const hit=match(revision,{via:"column",field:name},name);
        if (hit) return hit;
      }
    },
    entry({revision,values,note}:Entry) {
      for (const [field,value] of Object.entries(values)) {
        const hit=match(revision,{via:"value",field},value);
        if (hit) return hit;
      }
      return match(revision,{via:"note"},note);
    },
    run(run:Run) {
      const {revision,attempts,inputs}=run;
      for (let attempt=attempts.length-1;attempt>=0;attempt--) {
        const item=attempts[attempt];
        for (const via of ["output","error"] as const) {
          const hit=match(revision,{via,attempt,step:item.index},item[via]);
          if (hit) return hit;
        }
      }
      for (const [field,value] of Object.entries(inputs)) {
        const hit=match(revision,{via:"input",field},value);
        if (hit) return hit;
      }
      return match(revision,{via:"title"},run.app.spec.title);
    },
    source({revision,title}:Source,body:string) {
      return match(revision,{via:"body"},body) ?? match(revision,{via:"title"},title);
    },
  };
}
