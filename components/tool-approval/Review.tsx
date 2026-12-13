"use client";

import { useMemo } from "react";
import type { ToolApprovalLayout } from "@/lib/tool-review-types";
import { useI18n } from "@/hooks/useI18n";
import { approvalContent, approvalReason, hasHiddenText, readable } from "./content";
import style from "./review.module.css";

function Files({ files }: { files: Record<string,unknown>[] }) {
  const {t}=useI18n();
  if (!files.length) return null;
  return <section className={style.section}>
    <h3>{t("approval.files")} · {files.length}</h3>
    {files.map((file,index)=><details key={index} className={style.file}>
      <summary>
        <bdi dir="ltr">{readable(file.path)}</bdi>
        {file.exists === false && <span className={style.warning}>{t("approval.missing")}</span>}
        {file.directory === true && <span>{t("approval.folder")}</span>}
        {file.sensitive === true && <span className={style.warning}>{t("approval.sensitive")}</span>}
        <span>{t(typeof file.content==="string" ? "approval.snapshot" : "approval.evidence")}</span>
      </summary>
      {typeof file.content==="string" && <pre dir="ltr">{readable(file.content)}</pre>}
      <pre dir="ltr">{readable(Object.fromEntries(Object.entries(file).filter(([k])=>k!=="content")))}</pre>
    </details>)}
  </section>;
}

export function Review({message,layout}:{message:string; layout?:ToolApprovalLayout}) {
  const {t}=useI18n();
  const result=useMemo(()=>approvalContent(message,layout),[message,layout]);
  const hidden=useMemo(()=>hasHiddenText(message),[message]);
  if (!result) return <div className={style.stack}>
    {hidden && <span className={style.warning}>{t("approval.controls")}</span>}
    <pre dir="ltr" data-approval-fallback="">{readable(message)}</pre>
  </div>;
  const {data,reason,reviewer}=result;
  const {args,cwd,source}=data;
  const command=(data.tool==="powershell" || data.tool==="bash") && typeof args.command==="string" ? args.command : undefined;
  const entries=Object.entries(args).filter(([key])=>key!=="command" || command===undefined);
  const label=(key:string,value:unknown) => {
    if (key==="timeout" && command!==undefined && typeof value==="number") return t("approval.timeout");
    if (key==="path") return t("approval.path");
    return readable(key);
  };
  const why=!reviewer && approvalReason(reason);
  return <div className={style.stack}>
    {reviewer && <div className={style.assessment}>
      <strong>{t("approval.reviewer")}</strong>
      <bdi>{readable(reviewer.model)}</bdi>
      <span data-risk={reviewer.risk}>{t("approval."+reviewer.risk)}</span>
    </div>}
    <p className={why==="confirm" ? style.note : style.reason} data-approval-reason="">
      {why ? t("approval.why."+why) : readable(reason)}
    </p>
    {message.includes("[REDACTED") && <span className={style.warning}>{t("approval.masked")}</span>}
    {hidden && <span className={style.warning}>{t("approval.controls")}</span>}
    {command!==undefined && <section className={style.section}>
      <h3>{t("approval.command")}</h3>
      <pre dir="ltr" className={style.command} data-approval-command="">{readable(command)}</pre>
    </section>}
    <dl>
      <dt>{t("approval.cwd")}</dt><dd dir="ltr" data-approval-cwd="">{readable(cwd)}</dd>
      <dt>{t("approval.source")}</dt><dd>{source==="builtin" ? t("approval.builtin") :
        source==="unknown" ? t("approval.unknown") : readable(source)}</dd>
      {data.browser != null && <><dt>{t("approval.browser")}</dt><dd dir="ltr">{readable(data.browser)}</dd></>}
    </dl>
    {(entries.length>0 || command===undefined) && <section className={style.section}>
      <h3>{t("approval.parameters")}</h3>
      {entries.length===0 ? <span className={style.note}>{t("approval.noParameters")}</span> :
        entries.map(([key,value])=><dl key={key} data-approval-argument="">
          <dt dir="ltr">{label(key,value)}</dt>
          <dd dir="ltr">{key==="timeout" && typeof value==="number" && command!==undefined ?
            t("approval.seconds",{count:value}) : readable(value)}</dd>
        </dl>)}
    </section>}
    <Files files={data.evidence}/>
    <details className={style.raw}>
      <summary>{t("approval.raw")}</summary>
      <pre dir="ltr" data-approval-raw="">{readable(message)}</pre>
    </details>
  </div>;
}
