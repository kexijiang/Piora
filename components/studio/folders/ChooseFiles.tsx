"use client";
import { useState } from "react";
import type { DirectoryList, DocumentMeta } from "@/lib/studio/folders/contracts";
import { folderLimits } from "@/lib/studio/folders/contracts";
import { AliIcon } from "../../AliIcon";
import { stamp } from "../labels";
import { useStudio } from "../state";
import { Button, Notice, SearchBox, Switcher, s } from "../UI";
import f from "./folder.module.css";

function size(n:number) {
  return n>=1048576 ? (n/1048576).toFixed(1)+" MiB" : Math.ceil(n/1024)+" KiB";
}
type Filter = "all" | "linked" | "new" | "checked";
interface Props {
  list: DirectoryList;
  disabled: boolean;
  paths: string[];
  change: (paths:string[])=>void;
  choose: (files:DocumentMeta[])=>void;
  open: (path:string)=>void;
}

export function ChooseFiles({ list, disabled, paths, change, choose, open }:Props) {
  const { c, lang } = useStudio();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const { documents, folders, limited, excluded } = list;
  const match = (path:string) => path.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase());
  const subfolders = folders.filter(match);
  const shown = documents.filter(d=>match(d.path) && (filter==="all" ||
    (filter==="checked" ? paths.includes(d.path) : d.link===filter)));
  const remaining = shown.filter(d=>!paths.includes(d.path) && d.link!=="ambiguous");
  const chosen = documents.filter(d=>paths.includes(d.path));
  const bytes = chosen.reduce((sum,file)=>sum+file.size,0);
  const room = folderLimits.files-chosen.length;
  const over = bytes > folderLimits.bytes;
  const blocked = excluded.inaccessible+excluded.hidden;
  return <section className={s.stack}>
    {limited && <Notice warning>{c("目录较大，仅列出部分文件。请进入子目录继续查看。","Only part of this folder is shown. Browse a subfolder to see more.")}</Notice>}
    <div className={s.row}>
      <SearchBox value={q} onChange={setQ} placeholder={c("筛选文件名或路径","Filter by name or path")} />
      <Switcher<Filter> label={c("文件范围","File filter")} disabled={disabled} value={filter} onChange={setFilter}
        items={[["all",c("全部","All")],["new",c("未关联","New")],["linked",c("已关联","Linked")],["checked",c("已选","Selected")]]} />
    </div>
    {filter==="all" && !!subfolders.length && <div className={f.folders}>
      {subfolders.map(folder=><button type="button" key={folder} title={folder} disabled={disabled || !!chosen.length}
        aria-label={c("进入 ","Browse ")+folder} onClick={()=>open(folder)}>
        <AliIcon name="folder" size={16}/><span className={s.cut}>{folder.split("/").at(-1)}</span>
        <AliIcon name="chevron-right" size={13}/>
      </button>)}
    </div>}
    <div className={s.short}>
      <div className={s.row}>
        <h2 className={s.grow}>{c("文档","Files")} · {shown.length} / {documents.length}</h2>
        {!!remaining.length && room>0 && <Button small disabled={disabled} onClick={()=>
          change([...paths,...remaining.slice(0,room).map(d=>d.path)])}>
          {remaining.length>room ? c("再选前 ","Add first ")+room : c("全选当前结果","Select listed")}
        </Button>}
        {!!chosen.length && <Button small variant="plain" disabled={disabled} onClick={()=>change([])}>{c("清空选择","Clear selection")}</Button>}
      </div>
      {shown.length ? <div className={f.files}>
        {shown.map(d=>{
          const picked = paths.includes(d.path);
          const why = d.link==="ambiguous" ? c("已关联多次，请分别刷新","Several matches. Update separately.") :
            d.link==="linked" ? c("已关联","Linked") : c("未关联","New");
          return <label key={d.path} data-picked={picked}>
            <input type="checkbox" aria-label={c("选择 ","Select ")+d.path} checked={picked} disabled={disabled || (!picked && (!room || d.link==="ambiguous"))}
              onChange={e=>change(e.target.checked ? [...paths,d.path] : paths.filter(p=>p!==d.path))} />
            <span className={s.grow}><strong className={s.cut} title={d.path}>{d.path.split("/").at(-1)}</strong>
              <span className={s.meta+" "+s.cut} title={d.path}>{d.path.includes("/") && d.path.slice(0,d.path.lastIndexOf("/"))+" · "}{size(d.size)} · {stamp(d.modified,lang,true)}</span>
            </span>
            <span className={s.meta}>{why}</span>
          </label>;
        })}
      </div> : <p className={s.hint}>{documents.length ? c("没有符合筛选条件的文件。","No files match these filters.") :
        c("这里没有支持的文档。可以打开子目录或包含下级目录后重新查看。","No supported documents. Open a subfolder or include subfolders and list again.")}</p>}
      <div className={s.meta}>{c("已略过","Skipped")} · {c("不支持的格式 ","Other formats ")}{excluded.other} · {c("空文件或过大 ","Empty or oversized ")}{excluded.size} · {c("受限或无法读取 ","Restricted or inaccessible ")}{blocked}</div>
    </div>
    <div className={s.row}>
      <span className={s.grow+" "+s.hint} role="status">{c("已选 ","Selected ")}{chosen.length} / {folderLimits.files} · {size(bytes)} / 32 MiB</span>
      <Button variant="primary" icon="file-search" disabled={disabled || !chosen.length || over} onClick={()=>choose(chosen)}>{c("检查所选","Review selected")}</Button>
    </div>
    {over && <Notice warning>{c("已超过本批 32 MiB 的上限。请减少选择后分批处理。","Over the 32 MiB limit. Select fewer documents per batch.")}</Notice>}
    {!!chosen.length && !!folders.length && <p className={s.meta}>{c("切换目录前请先处理或清空已选文件。","Finish or clear this selection before switching folders.")}</p>}
  </section>;
}
