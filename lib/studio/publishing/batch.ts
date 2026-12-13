import { skippedRow } from "../batches/contracts.ts";
import { batchPage } from "../batches/queries.ts";
import { read, type StudioDb } from "../database.ts";
import { stamp } from "../validation.ts";
import type { Run, RunState } from "../types.ts";
import { cellValue, workbookFile, type Row } from "./excel.ts";

export function batchSnapshot(db:StudioDb,key:string,revision:number) {
  const page=batchPage(db,key);
  stamp(revision,page.revision);
  const output=page.runs.map(r=>{
    if (r.state!=="completed") return "";
    const last=read<Run>(db,"runs",r.id).attempts.findLast(a=>a.state==="done");
    return last?.output ?? "";
  });
  return {page,output};
}

/** Never export a partial stream, errors, traces, internal prompts or source
 * records. A completed result may of course reference its own input. */
export function batchWorkbook({page,output}:ReturnType<typeof batchSnapshot>,zh:boolean,inputs:boolean,signal?:AbortSignal) {
  const c=(cn:string,en:string)=>zh ? cn : en;
  const names:Record<RunState,string>={
    queued:"排队中",running:"进行中",waiting:"等你答复",paused:"已暂停",failed:"失败",
    interrupted:"中断",cancelled:"已停止",completed:"已完成",
  };
  const fields=inputs ? page.appVersion.spec.fields : [];
  const header=[c("序号","Row"),c("任务状态","Status"),c("完成结果","Result"),c("用量（Token）","Tokens"),
    c("更新时间（UTC）","Updated (UTC)"),...fields.map(f=>c("输入 · ","Input · ")+f.name)];
  const widths=[10,16,68,18,30,...fields.map(f=>f.kind==="multiline" ? 48 : 25)];
  const rows:Row[]=page.runs.map((r,i)=>[
    r.batch!.position,
    skippedRow(r) ? c("已跳过","Skipped") :
    r.state==="queued" && r.batch!.position>page.through ? c("待放行","Held") : zh ? names[r.state] : r.state,
    output[i],r.tokens,new Date(r.updated).toISOString(),
    ...fields.map(f=>cellValue(page.inputs[i][f.name],f.kind==="number")),
  ]);
  const summary:Row[]=[
    [c("应用","Application"),page.title,"v"+page.version],
    [c("本批创建于","Batch created"),new Date(page.created).toISOString(),"UTC"],
    [c("原始条数","Initial rows"),page.size,""],
    [c("已完成","Completed"),page.completed,""],
    [c("其中整条跳过","All steps skipped"),page.runs.filter(skippedRow).length,c("计入已完成","Included in completed")],
    [c("已停止","Cancelled"),page.cancelled,""],
    [c("已删除","Removed"),page.removed,c("不含已删除任务","Deleted tasks excluded")],
    [c("未完成","Unfinished"),page.runs.length-page.completed-page.cancelled,c("仅显示状态","No partial results")],
    [c("输入列","Input columns"),fields.length,""],
  ];
  return workbookFile(zh ? "结果" : "Results",header,rows,widths,summary,zh,signal);
}
