"use client";

import { buckets,size,type Bucket,type Counts,type Recap } from "@/lib/studio/recap/contracts";
import { labels,type Words } from "@/lib/studio/recap/compose";
import { origin,stamp } from "../labels";
import { useStudio } from "../state";
import { Badge,Button,Empty,Glyph,Heading,Pager,s } from "../UI";
import r from "./recap.module.css";

interface Props {
  report:Recap;
  choose:(id?:string,bucket?:Bucket)=>void;
  day:(date:string)=>void;
  page:(value:number)=>void;
}
function summary(counts:Counts,c:Words) {
  return buckets.filter(key=>counts[key]).map(key=>c(...labels[key])+" "+counts[key]).join(" · ");
}

function Calendar({report,day}:Pick<Props,"report"|"day">) {
  const {c,lang,state}=useStudio();
  return <section className={s.short}>
    <div className={r.days}>
      {report.days.map(item=>{
        const cell=new Date(item.day);
        const label=summary(item.counts,c) || c("没有活动","No activity");
        const current=item.day===state.today.date;
        return <button type="button" key={item.day} aria-label={item.day+" · "+label} title={label}
          aria-current={current?"date":undefined} onClick={()=>day(item.day)} data-recap-day={item.day}>
          <span>{cell.toLocaleDateString(lang,{weekday:"short",timeZone:"UTC"})}</span>
          <strong>{cell.getUTCDate()}</strong>
          <span className={r.mini} aria-hidden="true">
            {buckets.map(key=>!!item.counts[key] && <span key={key} data-metric={key}
              style={{flexGrow:item.counts[key]}}/>)}
          </span>
        </button>;
      })}
    </div>
    <p className={s.meta}>{c("色条显示每天各项占比。点日期看当天明细。","Stripes show each day’s mix. Select a date to review it.")}</p>
  </section>;
}

export function Breakdown({report,choose,day,page}:Props) {
  const {c,go,lang}=useStudio();
  const {detail,total}=report;
  const names=new Set<string>(),same=new Set<string>();
  for (const item of report.apps) {
    if (names.has(item.title)) same.add(item.title);
    names.add(item.title);
  }
  return <div className={s.section}>
    <div className={s.stack}>
      <div className={r.stats}>
        {buckets.map(key=>{
          const display=<>
            <span><i className={r.dot} data-metric={key}/>{c(...labels[key])}</span>
            <strong>{total[key].toLocaleString(lang)}</strong>
          </>;
          return detail ? <button key={key} type="button" data-recap-bucket={key}
            aria-pressed={detail.bucket===key} onClick={()=>choose(detail.appId,key)}>{display}</button> :
            <div key={key} data-recap-count={key}>{display}</div>;
        })}
      </div>
      {report.span==="week" && <Calendar report={report} day={day}/>}
    </div>
    {detail ? <section className={s.short}>
      <Heading actions={<Button small icon="arrowleft" onClick={()=>choose()}>{c("全部应用","All apps")}</Button>}>
        {c(...labels[detail.bucket])} · {total[detail.bucket]}
      </Heading>
      <p className={s.meta}>{c("切换上方数字可看其他分类。点一项打开原任务或记录。","Choose a count to switch categories. Open a row to review its source.")}</p>
      <div className={r.rows}>
        {detail.rows.map(item=><button className={r.item} type="button" key={item.id} data-recap-item={item.id} onClick={()=>{
          if (item.kind==="run") go({view:"run",id:item.id});
          else go({view:"entry",id:item.id,appId:detail.appId});
        }}>
          <span className={s.grow}>
            <span className={s.row}>
              {item.kind==="run" ? <><Badge status={item.state}/><strong><bdi>{item.title}</bdi></strong></> :
                <strong>{c("记录","Entry")}</strong>}
              <span className={s.meta}>{item.id.slice(0,8)}</span>
            </span>
          </span>
          <span className={s.meta}>{item.kind==="run" && origin(item.origin,c)+" · "}{stamp(item.at,lang,true)}</span>
          <span aria-hidden="true">→</span>
        </button>)}
      </div>
      {!detail.rows.length && <Empty title={c("这里没有匹配的项目","No items here")} icon="list-check"/>}
      <Pager page={detail.page} more={detail.more} change={page}/>
    </section> : !size(total) ? <Empty icon="calendar" title={c("这段时间还没有任务或新增记录","No runs or new entries in this range")}>
      {c("切换日期，或者勾选「包含已归档」。","Change dates or include archived apps.")}
    </Empty> : <section className={s.short}>
      <Heading>{c("按应用查看","Explore by app")} · {report.apps.length}</Heading>
      <div className={r.rows}>
        {report.apps.map(item=><button type="button" className={r.item} key={item.appId}
          data-recap-app={item.appId} onClick={()=>choose(item.appId)}>
          <Glyph icon={item.icon}/>
          <span className={s.grow}>
            <strong><bdi>{item.title}</bdi></strong>
            {same.has(item.title) && <span className={s.meta}> · {item.appId.slice(0,8)}</span>}
            {item.archived && <span className={s.meta}> · {c("已归档","Archived")}</span>}
            <span className={r.explain}>{summary(item.counts,c)}</span>
          </span>
          <span aria-hidden="true">→</span>
        </button>)}
      </div>
    </section>}
  </div>;
}
