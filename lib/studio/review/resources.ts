import type { Run } from "../types.ts";

export interface Resource {
  kind:"file"|"source";
  /** A relative project file, or the library title shown at the time. */
  title:string;
  sourceId?:string;
  digest:string;
  steps:number[];
  mismatch:boolean;
}

export type Comparison =
  | { state:"same"|"changed"; digest:string; bytes?:number; renamed?:string }
  | { state:"missing"|"unavailable"|"detached" };

export interface Snapshot {
  at:number;
  items:Comparison[];
}

/** Describe exactly the inputs we'll check before touching the filesystem.
 * Combine repeated passages. Keep separate historical revisions distinct.
 * A successful retry replaces earlier failures only for this comparison. */
export function resources(run:Run):Resource[] {
  if (run.state==="running" || run.state==="queued") return [];
  const latest=new Map(run.attempts.map(a=>[a.index,a]));
  const unique=new Map<string,Resource>();
  run.app.spec.steps.forEach((step,i)=>{
    const attempt=latest.get(i);
    if (!attempt || (attempt.state!=="done" && attempt.state!=="failed")) return;
    for (const proof of attempt.proofs) {
      if (!proof.digest || !/^[0-9a-f]{64}$/.test(proof.digest)) continue;
      const source=step.kind==="search" && proof.kind==="source" && proof.sourceId &&
        run.app.binding.sources.includes(proof.sourceId) ? proof.sourceId : undefined;
      const mismatch=proof.label==="fileMismatch";
      const file=step.kind==="check" && proof.kind==="local" && (proof.label==="fileChecked" || mismatch) ?
        proof.detail : undefined;
      if (!source && !file) continue;
      const key=JSON.stringify([source,file,proof.digest,mismatch]);
      const prior=unique.get(key);
      if (prior) {
        if (!prior.steps.includes(i+1)) prior.steps.push(i+1);
        continue;
      }
      unique.set(key,{kind:source ? "source":"file",title:file ?? proof.label,sourceId:source,
        digest:proof.digest,steps:[i+1],mismatch:!source && mismatch});
    }
  });
  return [...unique.values()];
}
