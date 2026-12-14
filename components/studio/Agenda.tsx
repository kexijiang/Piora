"use client";
import type { AgendaPage, AgendaPeriod, Entry } from "@/lib/studio/types";
import { usePageState, useStudio, useView, type Page } from "./state";
import { Button, Heading, Loading, Pager, Problem, Switcher, Title, s } from "./UI";
import { EntryForm } from "./Entries";
import { AliIcon } from "../AliIcon";
import style from "./calendar.module.css";

export function Agenda() {
  const { c, lang, state, go } = useStudio();
  const [selection,select] = usePageState<{period?:AgendaPeriod;offset:number}>("agenda",{offset:0});
  const { data, error, refresh } = useView<AgendaPage>("agenda",selection,state.phone==="active" ? 3000 : 30000);
  if (!data) return error ? <Problem error={error} retry={refresh} /> : <Loading />;
  const apps = state.apps.filter(item=>!!item.agenda && !item.archived);
  const rows = data.rows.flatMap(row=>{
    const app = apps.find(item=>item.id===row.appId && row.agendaRevision === item.agendaRevision && row.appRevision === item.revision);
    return app ? [{row,app}] : [];
  });
  const number = data.counts[data.active];
  return <section className={s.short} data-studio-agenda="">
    <Heading actions={<Switcher<AgendaPeriod> label={c("日期范围","Due dates")} value={data.active} items={[
      ["late",c("已逾期","Overdue")+" "+data.counts.late],["today",c("今天","Today")+" "+data.counts.today],
      ["week",c("未来 7 天","Next 7 days")+" "+data.counts.week],
    ]} onChange={period=>select({period,offset:0})}/>}>{c("日程","Agenda")}</Heading>
    <Problem error={error} retry={refresh}/>
    {!!rows.length && <div className={style.agenda}>
      {rows.map(({app,row})=><button key={row.id} type="button" className={style.due} data-late={data.active==="late"}
        onClick={()=>go({ view:"agenda-entry",appId:app.id,id:row.id,revision:row.agendaRevision,version:row.appRevision })}>
        <time dateTime={row.day}>{new Date(row.day).toLocaleDateString(lang,{timeZone:"UTC",month:"short",day:"numeric",
          ...(row.day.slice(0,4)!==data.today.slice(0,4) && {year:"numeric"})})}</time>
        <span className={s.grow+" "+s.short}>
          <strong>{row.title || app.spec.title}</strong>
          {!!row.title && <span className={s.meta}>{app.spec.title}</span>}
        </span>
        {row.status && <span className={style.status}>{row.status}</span>}
        <span className={style.chevron} aria-hidden="true"><AliIcon name="chevron-right" size={15}/></span>
      </button>)}
    </div>}
    {!number && <div className={style.empty}>{data.active==="today" ? c("今天没有到期事项。","Nothing due today.") :
      data.active==="late" ? c("没有逾期事项。","Nothing overdue.") : c("未来七天没有到期事项。","Nothing due in the next seven days.")}</div>}
    {number > 0 && rows.length !== data.rows.length && <div className={s.meta}>{c("日程有更新。","Your agenda changed.")}
      <Button small variant="plain" onClick={refresh}>{c("刷新","Refresh")}</Button></div>}
    <Pager page={Math.floor(data.offset/data.limit)} more={number>data.offset+data.limit} change={page=>select({period:data.active,offset:page*data.limit})} />
    <div className={s.row}>
      <span className={s.meta}>{c("查看日历","Open calendar")}</span>
      {apps.map(app=><Button key={app.id} small variant="plain" icon="calendar"
        onClick={()=>go({view:"app",id:app.id,tab:"entries",calendar:{dateField:app.agenda!.date,month:data.today.slice(0,7)}})}>
        {app.spec.title}
      </Button>)}
    </div>
  </section>;
}

export function AgendaEntry({ page }: { page:Extract<Page,{view:"agenda-entry"}> }) {
  const { c, go, back, state } = useStudio();
  const { data, error, refresh } = useView<Entry>("agenda.entry",{
    id:page.id,app:page.appId,revision:page.revision,version:page.version,
  });
  const app = state.apps.find(item=>item.id===page.appId);
  const grant = app?.agenda;
  if (!app || !grant || app.archived || page.revision!==app.agendaRevision || app.revision!==page.version) {
    return <Problem error="agendaChanged"/>;
  }
  const day = data?.values[grant.date];
  return <section className={s.stack}>
    <Title icon={app.spec.icon} title={app.spec.title} subtitle={day && grant.date+" · "+day}
      actions={day && <Button small icon="calendar" onClick={()=>go({view:"app",id:app.id,tab:"entries",
        calendar:{dateField:grant.date,month:day.slice(0,7),day}})}>{c("查看日历","Open calendar")}</Button>} />
    <Problem error={error} retry={refresh} />
    {data ? <EntryForm app={app} row={data} close={back} done={back} /> : !error && <Loading />}
  </section>;
}
