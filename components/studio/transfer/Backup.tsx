"use client";

import { useRef, useState } from "react";
import { copyLimits, type CopyItem, type StudioCopy } from "@/lib/studio/transfer/contracts";
import { acceptablePassword, lockTransfer, transferFile } from "@/lib/studio/transfer/envelope";
import { download, post } from "../client";
import { useStudio, useView } from "../state";
import { Button, Choice, Empty, Heading, Loading, Notice, Problem, s } from "../UI";
import { Password, Scope } from "./Common";
import type { TransferRequest } from "./TransferPage";

export function Backup({request}:{request:TransferRequest}) {
  const { c, lang } = useStudio();
  const inventory = useView<CopyItem[]>("copies",{});
  const [ids,choose] = useState<string[]>([]);
  const [archived,archive] = useState(false);
  const [notes,include] = useState(false);
  const [saved,report] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const list = inventory.data?.filter(item=>archived || !item.archived) ?? [];
  const selected = list.filter(item=>ids.includes(item.id));
  const rows = selected.reduce((n,item)=>n+item.rows,0);
  const materials = new Map(selected.flatMap(item=>item.materials.map(source=>[source.id,source.title] as const)));
  const missing = selected.reduce((n,item)=>n+item.missing,0);
  const large = selected.length>copyLimits.applications || rows>copyLimits.rows ||
    selected.some(item=>item.revision>copyLimits.versions) || notes && materials.size>copyLimits.notes;
  const editing = () => { request.setError(""); report(""); };
  function select(values:string[]) {
    editing();
    include(false);
    choose(values);
  }
  function save() {
    const value = password.current?.value ?? "";
    if (!acceptablePassword(value)) {
      request.setError("copyPassword");
      return password.current?.focus();
    }
    if (confirmation.current?.value !== value) {
      request.setError(c("两次输入的密码不一致。","The passwords do not match."));
      return confirmation.current?.focus();
    }
    report("");
    const apps=selected.map(({id,tag})=>({id,tag}));
    if (password.current) password.current.value="";
    if (confirmation.current) confirmation.current.value="";
    void request.execute(async signal=>{
      const copy=await post<StudioCopy>("copy.export",{apps,notes},signal);
      signal.throwIfAborted();
      const file=await lockTransfer(copy,value);
      signal.throwIfAborted();
      const name="Piora-"+new Date(copy.saved).toISOString().slice(0,19).replaceAll(":","-")+"."+transferFile;
      const result=await download(name,file);
      if(result==="cancelled") return c("已取消保存","Save cancelled");
      return [
        result==="saved"?c("备份已保存","Backup saved"):c("已请求下载","Download requested"),
        selected.length+c(" 个应用"," apps"), rows.toLocaleString(lang)+c(" 条记录"," entries"),
        copy.notes.length+c(" 份资料"," sources"),
      ].join(" · ");
    },report,false);
  }
  return <div className={s.stack}>
    <Scope />
    <div className={s.split}>
      <div className={s.stack}>
        <Heading actions={<Button small icon="reload" disabled={request.busy} onClick={()=>{select([]); inventory.refresh();}}>
          {c("刷新清单","Refresh list")}</Button>}>{c("选择要备份的应用","Choose apps")}</Heading>
        <div className={s.row}>
          <Choice checked={archived} disabled={request.busy} onChange={value=>{
            archive(value);
            select(selected.filter(item=>!item.archived).map(item=>item.id));
          }}>{c("显示已归档应用","Show archived apps")}</Choice>
          <span className={s.grow}/>
          {!!list.length && <Button variant="plain" small disabled={request.busy}
            onClick={()=>select(list.length===selected.length?[]:list.map(item=>item.id))}>
            {list.length===selected.length?c("清空选择","Clear selection"):c("全选","Select all")}
          </Button>}
        </div>
        <Problem error={inventory.error} retry={inventory.refresh} />
        {!inventory.data && !inventory.error && <Loading/>}
        {inventory.data && !list.length && <Empty icon="archive" title={c("这里还没有应用","No apps here")} />}
        <div className={s.list}>{list.map(item=>
          <div key={item.id} className={s.item}>
            <Choice checked={ids.includes(item.id)} disabled={request.busy}
              onChange={checked=>select(checked?[...ids,item.id]:ids.filter(key=>key!==item.id))}>
              <strong><bdi>{item.title}</bdi></strong> · v{item.revision}
              {item.archived && c(" · 已归档"," · Archived")}
              <br/><span className={s.meta}>{item.rows.toLocaleString(lang)}{c(" 条记录"," entries")}
                {" · "}{item.materials.length}{c(" 份资料"," sources")}</span>
            </Choice>
          </div>)}</div>
        <div className={s.hint}>{c(
          "单份上限为 64 个应用、每个应用 256 版、总计 5 万条记录和 128 份资料，原始文件最多 24 MiB。",
          "Up to 64 apps, 256 versions each, 50,000 entries and 128 sources. Maximum 24 MiB before encryption.")}</div>
      </div>
      <div className={s.shade + " " + s.stack}>
        <h2>{selected.length}{c(" 个应用"," apps")} · {rows.toLocaleString(lang)}{c(" 条记录"," entries")}</h2>
        {missing>0 && <Notice warning>{missing}{c(" 项资料引用已失效，会略过。"," missing sources will be omitted.")}</Notice>}
        {materials.size>0 && <div className={s.short}>
          <Choice disabled={request.busy} checked={notes} onChange={value=>{editing();include(value);}}>
            {c("附带当前关联的资料正文","Include currently linked source text")} · {materials.size}
          </Choice>
          <p className={s.hint}>{[...materials.values()].join(" · ")}</p>
          {notes && <p className={s.hint}>{c(
            "只包含保存在资料库的文字。恢复时可选择存为笔记。",
            "Includes saved text only. You can restore it as notes.")}</p>}
        </div>}
        <Password input={password} disabled={request.busy} onChange={editing} />
        <Password input={confirmation} confirm disabled={request.busy} onChange={editing} />
        <p className={s.hint}>{c("10 至 256 个字符。请单独保管密码，忘记后无法找回。",
          "10 to 256 characters. Store the password separately. It cannot be recovered.")}</p>
        <Problem error={large?"copySize":request.error} />
        <Button variant="primary" icon="download" onClick={save}
          disabled={request.busy || large || !selected.length || !!inventory.error}>
          {request.busy ? c("正在生成备份…","Preparing backup…") : c("保存加密文件","Save encrypted file")}
        </Button>
        {saved && <p role="status">{saved}</p>}
      </div>
    </div>
  </div>;
}
