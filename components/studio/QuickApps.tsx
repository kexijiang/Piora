"use client";

import type { StudioApp } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { useStudio, useView } from "./state";
import { HomeGoal } from "./InsightChart";
import { Button, Glyph, s } from "./UI";
import { engine, stamp } from "./labels";
import h from "./quick.module.css";

interface Activity { count: number; updated: number | null; snapshot: number }

/** Keep a direct route into the working view without preloading private rows. */
export function QuickApps({ apps }: { apps: StudioApp[] }) {
  const { c, state, lang, go } = useStudio();
  const { data } = useView<Record<string, Activity>>("activity",{ apps: apps.map(a => a.id).join(",") },30000);
  return <div className={h.grid}>{apps.map(({ id, spec, agenda, pinned, revision, insight, insightRevision }) => {
    const day = agenda?.date ?? spec.fields.find(f=>f.kind==="date")?.name;
    const choices = spec.fields.some(f=>f.kind==="choice");
    const stats = data?.[id];
    const records = !!stats?.count || spec.steps.some(step=>step.kind==="record");
    const active = state.rules.filter(r=>r.enabled && r.appId===id).length;
    return <article key={id} className={h.item} aria-label={spec.title} data-quick-app={id}>
      <button type="button" className={h.open} onClick={()=>go({view:"app",id})}>
        <Glyph icon={spec.icon} large />
        <span className={s.grow}>
          <span className={s.row}>
            <strong className={h.title}>{spec.title}</strong>
            {pinned && <AliIcon name="pushpin" size={14} style={{ color:"var(--studio-blue)" }} />}
          </span>
          <span className={s.meta}>{engine(spec,c)} · {spec.steps.length}{c(" 步"," steps")}
            {!!active && <> · {active}{c(" 条规则已启用"," active triggers")}</>}
          </span>
        </span>
        <span className={h.start}>{spec.fields.length ? c("去填写","Fill in") : c("打开应用","Open app")} <AliIcon name="arrowright" size={15} /></span>
      </button>
      <div className={s.hint+" "+s.clamp}>{spec.description || spec.fields.map(field=>field.name).join(" · ") || spec.steps.map(step=>step.title).join(" · ")}</div>
      {insight?.onHome && insight.goal && !!insightRevision && stats && <HomeGoal id={id} revision={insightRevision}
        options={insight} version={String(stats.snapshot)} />}
      <div className={h.footer}>
        {records && <Button small variant="plain" icon="database" onClick={()=>go({view:"app",id,tab:"entries"})}>
          {c("记录","Entries")}{stats && " · " + stats.count.toLocaleString(lang)}
        </Button>}
        {records && choices && <Button small variant="plain" icon="layout" onClick={()=>go({view:"app",id,tab:"entries",board:true})}>
          {c("看板","Board")}
        </Button>}
        {records && day && <Button small variant="plain" icon="calendar" onClick={()=>go({
          view:"app",id,tab:"entries",calendar:{dateField:day,month:state.today.date.slice(0,7)},
        })}>{c("日历","Calendar")}</Button>}
        {records && <Button small variant="plain" icon="chart-no-axes-column" onClick={()=>go({view:"app",id,tab:"insight"})}>
          {c("统计","Insights")}
        </Button>}
        <Button small variant="plain" icon="history" onClick={()=>go({view:"app",id,tab:"history"})}>
          {c("历史","History")}
        </Button>
        <span className={s.grow} />
        <span className={s.meta}>{stats?.updated ? c("记录更新于 ","Entries updated ") + stamp(stats.updated,lang) : "v" + revision}</span>
      </div>
    </article>;
  })}</div>;
}
