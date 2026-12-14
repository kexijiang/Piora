import type { Attempt } from "@/lib/studio/types";
import { verified,type Incomplete } from "../../../lib/studio/verification/checks.ts";
import type { Copy } from "../state";

const explanations:Record<Incomplete,[string,string]>={
  missing:["缺少指定的命令结果","Required results missing"],
  failed:["命令返回错误或没有有效退出码","Command failed or returned no valid exit code"],
  parallel:["检查与其他工具同时执行","Overlapping tool calls"],
  sequence:["检查顺序不符","Unexpected order"],
  later:["检查后又调用了工具","A later tool call invalidated these checks"],
  unpaired:["工具调用编号不匹配或重复","Mismatched or repeated tool call IDs"],
  unfinished:["工具仍缺少结束记录","Missing tool completion"],
};
export function details(commands:string[],attempt:Attempt|undefined,c:Copy) {
  const record=attempt?.verification;
  const passed=verified(commands,record);
  const pending=!attempt || attempt.state==="running";
  const title=pending ? c("必做检查","Required checks") :
    passed ? c("命令检查通过","Command checks passed") : c("命令检查未通过","Checks not verified");
  const note=pending ? c("逐条执行，退出码均为 0 才能继续。","Run in order. All exit codes must be zero.") :
    passed ? c("仅证明这些命令在本次执行时返回 0。","Confirms only zero exits during this attempt.") :
    c(...(explanations[record?.incomplete ?? "missing"] ?? explanations.missing));
  const lines=commands.map((command,i)=>{
    const result=record?.results?.[i];
    const status=result?.command===command ? result.tool+" · "+(result.code===undefined ?
      c("无退出码","No exit code") : "exit "+result.code)+(result.ok ? "" : " · "+c("异常","Error")) :
      pending ? "" : c("未核实","Unverified");
    return {command,status};
  });
  return {title,note,lines,state:pending?"required":passed?"passed":"blocked"};
}
export function checkTrace(commands:string[]|undefined,attempt:Attempt,c:Copy) {
  if (!commands?.length) return [];
  const {title,note,lines}=details(commands,attempt,c);
  return [title+" · "+note,...lines.map(({command,status})=>"- "+command+(status ? " · "+status : ""))];
}
export function modelDisclaimer(c:Copy) {
  return c("模型原文，验收以命令结果为准","Model response. Only command results count for these checks.");
}
