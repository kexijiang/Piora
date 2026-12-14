import { cleanLine as line, literal } from "../publishing/markdown.ts";
import { buckets,type Bucket,type Counts,type Recap } from "./contracts.ts";

export type Words=(zh:string,en:string)=>string;
export interface Notes {
  progress:string;
  next:string;
  names:boolean;
}

export const labels:Record<Bucket,[string,string]>={
  completed:["已完成","Completed"],review:["待处理","Needs review"],active:["执行或排队","Active or queued"],
  cancelled:["已停止","Cancelled"],entries:["新增记录","New entries"],
};

export function scope(report:Recap) {
  const first=report.days[0].day;
  return report.span==="day" ? first : first+" – "+report.days.at(-1)!.day;
}

// Use literals for app titles, which can originate in an imported file.
// Use the same treatment for punctuation that could turn a note into an image,
// embedded HTML, a link, another list or a heading when opened in a viewer.
function bullets(value:string) {
  return value.split(/\r\n|[\n\r\u2028\u2029]/u).map(line).filter(Boolean)
    .map(text=>"- "+(/^[\p{L}\p{N}，。？！：、；“”‘’（）·…\u3000 ]+[,!.?]?$/u.test(text) && !/^\d+\.$/u.test(text) ? text:literal(text))).join("\n");
}
export function compose(report:Recap,notes:Notes,c:Words) {
  const title=report.span==="day" ? c("工作日报","Daily recap") : c("工作周报","Weekly recap");
  const sections=["# "+title+" · "+scope(report)];
  const progress=bullets(notes.progress), next=bullets(notes.next);
  if (progress) sections.push("## "+c("本期进展","Progress"),progress);
  if (next) sections.push("## "+c("下一步","Next steps"),next);
  const count=(values:Counts)=>buckets.map(key=>c(...labels[key])+" "+values[key]).join(" · ");
  sections.push("## "+c("工作室统计","Studio totals"),count(report.total));
  if (notes.names && report.apps.length) {
    sections.push(report.apps.map(item=>"- "+literal(item.title)+(item.archived ? c("（已归档）"," (archived)"):"")+
      " · "+count(item.counts)).join("\n"));
  }
  const selected=report.detail ? c("仅所选应用","Selected app only") :
    report.archived ? c("含已归档应用","Includes archived apps"):c("不含已归档应用","Excludes archived apps");
  sections.push(selected+c("。按本机日期统计现有数据，任务按最后更新时间、记录按创建时间计数。",
    ". Retained runs by last update and entries by creation date, in local time."));
  return sections.join("\n\n")+"\n";
}
