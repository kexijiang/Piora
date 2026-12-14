"use client";

import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Command } from "@/lib/commands";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { getStudio } from "./client";
import { OPEN, openStudio, type Entrance } from "./events";
import { Opening, interruptedSection } from "./Opening";
import type { HostProps } from "./state";

type Visit = { request: Entrance | null; id: number; chat?: string };

/** An explicit jump into chat parks this exact visit in memory. A new
 * entrance always gets a fresh route. A late jump cannot park its successor. */
export function useStudioEntrance(startInStudio = false, setSettingsOpen?: (open: boolean) => void) {
  const [visit, set] = useState<Visit>({ request:startInStudio ? {} : null,id:0 });
  useLayoutEffect(() => {
    const show = (event: Event) => {
      setSettingsOpen?.(false);
      const request=(event as CustomEvent<Entrance>).detail;
      set(prev=>({request,id:prev.id+1}));
    };
    window.addEventListener(OPEN, show);
    const section = interruptedSection();
    if (section) openStudio({section});
    return () => window.removeEventListener(OPEN, show);
  }, [setSettingsOpen]);
  function update(change: Partial<Visit>) {
    set(current=>current.id===visit.id && current.request ? {...current,...change} : current);
  }
  return {
    ...visit,mounted:visit.request,request:visit.chat ? null : visit.request,
    suspendForChat:(chat:string)=>update({chat}),resume:()=>update({chat:undefined}),
    close:()=>update({request:null,chat:undefined}),
  };
}
export function ResumeStudio({ resume }: { resume:()=>void }) {
  const { locale }=useI18n();
  const label=locale==="zh-CN" ? "返回工作室" : "Back to Studio";
  return <button type="button" className="topbar-control" title={label} aria-label={label} data-studio-resume=""
    data-active="true" onClick={resume} style={{display:"inline-flex",alignItems:"center",whiteSpace:"nowrap"}}>
    <AliIcon name="layers" size={15}/><span className="topbar-action-label">{label}</span>
  </button>;
}

const Studio = lazy(() => import("./Studio"));
export function StudioHost(props: HostProps) {
  const { locale } = useI18n();
  return <Suspense fallback={<Opening request={props.request} close={props.close} zh={locale === "zh-CN"} />}>
    <Studio {...props} />
  </Suspense>;
}

type Launcher = { id: string; title: string };
/** Only ask for titles when the palette is open. Never send app definitions to the global command index. */
export function useStudioCommands(open: boolean) {
  const { locale } = useI18n();
  const [pinned, set] = useState<Launcher[]>([]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void getStudio<Launcher[]>("launcher", {}, controller.signal).then(list => {
      if (!controller.signal.aborted) set(list);
    }).catch(() => { if (!controller.signal.aborted) set([]); });
    return () => controller.abort();
  }, [open]);
  return useMemo<Command[]>(() => pinned.map(({ id, title }) => ({
    id: "studio:" + id, group: "navigate", title, literalTitle: true,
    keywords: ["工作室", "应用", "Studio", "app"],
    source: locale === "zh-CN" ? "工作室 · 已固定" : "Studio · Pinned",
    enabled: () => true,
    run: () => openStudio({ appId: id }),
  })),[locale,pinned]);
}
