import type { Run } from "@/lib/studio/types";
import { literal, verbatim } from "../../../lib/studio/publishing/markdown.ts";
import type { Copy } from "../state";
import { localError, proofLabel, stateLabel } from "../labels.ts";
import { checkTrace, modelDisclaimer } from "./summary.ts";

export function timeline(run:Run, c:Copy, relay:string, condition:(index:number)=>string) {
  const spec=run.app.spec;
  const sections=[
    "# "+literal(spec.title)+" · v"+run.app.revision,
    literal(run.id)+" · "+stateLabel(run.state,c)+" · "+new Date(run.updated).toISOString(),
    relay ? literal(relay) : "",
  ];
  if (Object.keys(run.inputs).length) {
    sections.push("## "+c("本次输入","Inputs"));
    for (const [key,value] of Object.entries(run.inputs)) sections.push(literal(key),verbatim(value));
  }
  run.attempts.forEach((attempt,i)=>{
    const {index,sessionId,started,output,error,proofs}=attempt;
    const step=spec.steps[index];
    const previous=run.attempts[i-1];
    sections.push("## "+(index+1)+". "+literal(step.title)+" · "+stateLabel(attempt.state,c),
      (previous?.index===index ? c("重试","Retry")+" · " : "")+new Date(started).toISOString());
    if (step.when) sections.push(literal(condition(index)));
    if (error) sections.push("**"+c("出错","Error")+"**",verbatim(localError(error,c)));
    sections.push(...checkTrace(step.checks,attempt,c));
    if (output) sections.push(step.checks?.length ? modelDisclaimer(c) : c("内容","Content"),verbatim(output));
    if (proofs.length) sections.push(proofs.map(p=>"- "+proofLabel(p.kind,c)+" · "+
      literal([localError(p.label,c),p.detail,p.digest].filter(Boolean).join(" · "))).join("\n"));
    if (sessionId) sections.push(c("会话","Session")+" · "+literal(sessionId));
  });
  return sections.filter(Boolean).join("\n\n")+"\n";
}
