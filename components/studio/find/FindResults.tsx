"use client";

import type { FindPage, Hit, Kind } from "@/lib/studio/find/contracts";
import type { Source } from "@/lib/studio/types";
import { AliIcon } from "../../AliIcon";
import type { Copy } from "../state";
import { locationOf } from "../folders/locations";
import { stamp } from "../labels";
import { Button, s } from "../UI";
import { areaName, positionName } from "./present";
import css from "./finder.module.css";

const icon={app:"layout",entry:"database",run:"list-check",source:"file"} as const;

export function hitKey(hit:Hit) { return hit.kind+"-"+hit.id; }

export function FindResults({c,lang,sources,result,all,choose,expand}:{
  c:Copy;lang:string;sources:Source[];result:FindPage;all:boolean;
  choose:(hit:Hit)=>void;expand:(kind:Kind)=>void;
}) {
  return <>
    {result.changed && <p className={s.hint} role="status">{c("有内容在查找期间改变，已略过，请重新查找。","Items changed during the search and were skipped. Search again.")}</p>}
    {result.groups.map(group=>{
      if (!group.hits.length) return null;
      const label=areaName(group.kind,c);
      return <section key={group.kind} data-found={group.kind} aria-label={label}>
        <div className={css.group}>
          <h3>{label}<span className={s.meta}> · {group.count.toLocaleString(lang)}</span></h3>
          {all && group.count>group.hits.length &&
            <Button small variant="plain" onClick={()=>expand(group.kind)}>
              {c("查看全部","Show all")+" "+label}<AliIcon name="arrowright" size={14}/>
            </Button>}
        </div>
        {group.hits.map(hit=>{
          const {match}=hit;
          const source=hit.kind==="source" ? sources.find(item=>item.id===hit.id) : undefined;
          return <button type="button" key={hit.id} className={css.hit} data-find-hit={hitKey(hit)}
            onClick={()=>choose(hit)}>
            <span className={css.glyph}><AliIcon name={icon[hit.kind]} size={16}/></span>
            <span className={css.copy}>
              <span className={css.hitLabel}>
                <strong><bdi>{hit.title}</bdi></strong>
                <span className={css.field}><bdi>{positionName(match.position,c)}</bdi></span>
                {hit.archived && <span>{c("已归档","Archived")}</span>}
                <time>{stamp(hit.updated,lang)}</time>
              </span>
              {source?.path && <span className={s.meta}><bdi>{locationOf(source)}</bdi></span>}
              <bdi className={css.fragment}>{match.before}<mark>{match.term}</mark>{match.after}</bdi>
            </span>
          </button>;
        })}
      </section>;
    })}
  </>;
}
