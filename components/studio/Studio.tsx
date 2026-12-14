"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { StudioState } from "@/lib/studio/types";
import { AliIcon } from "../AliIcon";
import { BADGE } from "./events";
import { useVisibleProjects } from "./projects";
import { localId } from "./client";
import { StudioContext, useRead, type Copy, type HostProps, type Page, type Section } from "./state";
import { localError, navigation } from "./labels";
import { Button, ConfirmationScope, s } from "./UI";
import { TransferPage } from "./transfer/TransferPage";
import { WorkRecap } from "./recap/WorkRecap";
import { Today, Catalog, Create } from "./Home";
import { Capture } from "./Capture";
import { Fill } from "./fill/Fill";
import { Editor } from "./Editor";
import { AgendaEntry } from "./Agenda";
import { AppPage } from "./AppPage";
import { organizeWork } from "@/lib/studio/attention";
import { Inbox } from "./Inbox";
import { LaunchBatch } from "./batches/Launch";
import { BatchHistory } from "./batches/List";
import { BatchReview } from "./batches/Review";
import { Tasks, RunDetail } from "./Tasks";
import { Folder } from "./folders/Folder";
import { Library, AddSource, ReadSource } from "./Library";
import { Rules, RuleEditor } from "./Rules";
import { Phone } from "./Phone";
import { StudioUsage } from "./Usage";
import { TableDestination, CollectTable, PasteTable } from "./CollectTable";
import { CaptureEntries } from "./CaptureEntries";
import { HandoffPage } from "./Handoff";
import { QuickFind, type FindShortcut } from "./find/QuickFind";
import { Record } from "./find/Record";
import layout from "./layout.module.css";

function section(view: Page["view"]): Section {
  if (view === "usage" || view === "recap" || view === "agenda-entry") return "today";
  if (view === "app" || view === "new" || view === "table" || view === "paste" || view === "collect" || view === "extract" || view === "editor" || view === "capture" || view === "handoff") return "apps";
  if (view === "batch-new" || view === "entry" || view === "transfer" || view === "fill") return "apps";
  if (view === "batch" || view === "batches" || view === "run" || view === "inbox") return "tasks";
  if (view === "source" || view === "add-source" || view === "folder") return "library";
  if (view === "rule") return "rules";
  return view;
}
function Screen({ page }: { page: Page }) {
  switch (page.view) {
    case "today": return <Today />;
    case "apps": return <Catalog />;
    case "transfer": return <TransferPage />;
    case "new": return <Create initial={page.prompt} />;
    case "table": return <TableDestination preset={page.preset} />;
    case "collect": return <CollectTable page={page} />;
    case "extract": return <CaptureEntries page={page} />;
    case "paste": return <PasteTable appId={page.appId} />;
    case "handoff": return <HandoffPage item={page.item} />;
    case "editor": return <Editor draft={page.draft} initial={page.prompt} returnToDraft={page.returnToDraft} />;
    case "capture": return <Capture seed={page.seed} />;
    case "fill": return <Fill page={page} />;
    case "app": return <AppPage page={page} />;
    case "agenda-entry": return <AgendaEntry page={page} />;
    case "tasks": return <Tasks />;
    case "inbox": return <Inbox />;
    case "batch-new": return <LaunchBatch page={page}/>;
    case "batch": return <BatchReview id={page.id}/>;
    case "batches": return <BatchHistory held={page.held}/>;
    case "run": return <RunDetail id={page.id} focus={page.focus} found={page.found} />;
    case "entry": return <Record page={page} />;
    case "library": return <Library sourceIds={page.sourceIds} />;
    case "folder": return <Folder page={page} />;
    case "add-source": return <AddSource page={page} />;
    case "source": return <ReadSource page={page} />;
    case "rules": return <Rules />;
    case "rule": return <RuleEditor page={page} />;
    case "phone": return <Phone />;
    case "recap": return <WorkRecap />;
    case "usage": return <StudioUsage appId={page.appId} />;
  }
}

function visit(page: Page) {
  return { page, memory:new Map<string,unknown>() };
}
function initialNavigation(request: HostProps["request"], c: Copy) {
  if (request.draft) return [visit({view:"handoff",item:{
    title:request.draft.selected ? c("草稿中选中的文字","Draft selection") : c("当前对话草稿","Current chat draft"),
    text:request.draft.text,fromDraft:true,
  }})];
  if (request.seed) return [visit({ view:"capture",seed:request.seed })];
  if (request.appId) return [visit({ view:"apps" }),visit({ view:"app",id:request.appId })];
  if (request.runId) return [visit({ view:"tasks" }),visit({ view:"run",id:request.runId })];
  return [visit({ view:request.section ?? "today" })];
}

export default function Studio({ request, close, sessions, settings, suspendForChat, suspended = false, jump, project, composerKey, insertQuote }: HostProps) {
  const { locale } = useI18n();
  const lang = locale === "zh-CN" ? "zh-CN" : "en";
  const c: Copy = (zh, en) => lang === "zh-CN" ? zh : en;
  const [history, setHistory] = useState(() => initialNavigation(request,c));
  const [origin] = useState(composerKey);
  const [toast, setToast] = useState("");
  const [transition, setTransition] = useState(0);
  const modal = useRef<HTMLDialogElement>(null);
  const find = useRef<FindShortcut>(null);
  const main = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const { page, memory } = history[history.length - 1];
  const current = section(page.view);
  const { data, error, refresh } = useRead<StudioState>("/api/studio", 7000, suspended);
  const [jumpError, setJumpError] = useState("");
  const go = useCallback((next: Page, replace = false) => {
    setJumpError("");
    setTransition(n => n + 1);
    const page = next.view === "editor" && !next.draft.draftKey
      ? { ...next, draft: { ...next.draft, draftKey: localId() } } : next;
    setHistory(h => {
      const base = replace ? h.slice(0,-1) : h;
      const last = base.at(-1)?.page;
      if (replace && last && last.view === page.view &&
          (page.view === "rules" || page.view === "library" || (last.view === "app" && page.view === "app" && last.id === page.id))) return base;
      return [...base.slice(-30),visit(page)];
    });
  }, []);
  function back() {
    if (history.length > 1) setHistory(h => h.slice(0, -1));
    else close();
    setJumpError("");
  }
  // Settings and the chat need focus. Release the modal layer while retaining
  // this visit's in-memory drafts and scroll position, even inside an editor.
  useLayoutEffect(() => {
    if (suspended) return;
    const dialog = modal.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      window.dispatchEvent(new Event(BADGE));
    };
  }, [suspended]);
  useLayoutEffect(() => {
    const root = main.current;
    if (!root || suspended) return;
    root.scrollTo(0,Number(memory.get("scroll")) || 0);
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target && root.contains(target)) target.focus({ preventScroll: true });
    if (!root.contains(document.activeElement)) root.focus({ preventScroll: true });
    const remember = () => memory.set("scroll",root.scrollTop);
    root.addEventListener("scroll",remember);
    return () => root.removeEventListener("scroll",remember);
  }, [memory, suspended]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);
  const visibleProjects = useVisibleProjects();
  const projects = [...new Set([project, ...(visibleProjects ?? request.projects ?? []), ...data?.apps.map(a => a.binding.project) ?? [],
    ...data?.sources.map(a => a.project) ?? []].filter((v): v is string => !!v))];
  const title = c("工作室", "Studio");
  const quote = origin ? (text: string) => {
    if (origin !== composerKey || !insertQuote(text)) {
      setToast(c("对话已切换，请回到目标对话再引用。", "Chat changed. Reopen Studio from the intended chat."));
    } else close();
  } : undefined;
  const rememberPlace = () => {
    if (main.current) memory.set("scroll",main.current.scrollTop);
    if (document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
  };
  const openSession = (id: string) => {
    rememberPlace();
    void jump(id).then(ok => {
      if (ok) suspendForChat(id);
      else setJumpError(c("原会话不存在或已被移除。", "The original session is no longer available."));
    }).catch(err => setJumpError(localError(err,c)));
  };
  const visible = history.length > 1;
  const attention = data ? data.today.attention + organizeWork(sessions,data.open).additional : 0;
  return <dialog className={s.root + " " + layout.window} ref={modal} data-studio="" aria-label={title}
    onPointerDownCapture={toast ? () => setToast("") : undefined}
    onKeyDownCapture={toast ? e => { if (!e.repeat && !e.nativeEvent.isComposing) setToast(""); } : undefined}
    onCancel={e => { e.preventDefault(); back(); }} onKeyDown={e => {
      e.stopPropagation();
      if (find.current?.handle(e.nativeEvent)) { e.preventDefault(); return; }
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); back(); }
    }}>
    <div className={layout.frame}>
      <header className={layout.header}>
        <div className={layout.home}>
          <button type="button" className={layout.brand} onClick={() => { setHistory([visit({ view: "today" })]); refresh(); }}>
            <AliIcon name="layers" size={19} /><strong>{title}</strong>
          </button>
          {data && !suspended && <QuickFind ref={find} state={data} lang={lang} c={c} memory={memory} go={go}/>}
        </div>
        <nav className={layout.navigation} aria-label={title}>
          {navigation.map(([key, icon, zh, en]) => <button type="button" key={key} data-studio-section={key}
            aria-current={current === key ? "page" : undefined} onClick={e => {
              setHistory([visit({ view: key })]); setJumpError(""); refresh();
              e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" });
            }}>
            <span className={layout.navIcon}><AliIcon name={icon} size={16} /></span><span>{c(zh, en)}</span>
            {key === "tasks" && !!attention && <span className={layout.count}>{attention}</span>}
            {key === "phone" && data?.phone && data.phone !== "off" && <span className={layout.connected}
              role="status" aria-label={data.phone === "active" ? c("手机已连接","Phone connected") : c("配对中","Pairing")} />}
          </button>)}
        </nav>
        <div className={layout.exit}>
          <Button small variant="plain" icon="arrowleft" title={c("关闭工作室", "Close Studio")} onClick={close} data-studio-close="">
            {c("返回对话", "Back to chat")}
          </Button>
        </div>
      </header>
      <main className={layout.main} ref={main} tabIndex={-1}>
        <div className={layout.inner} data-page={page.view}>
          {visible && <div className={layout.back}>
            <Button variant="plain" small icon="arrowleft" onClick={back}>{c("返回", "Back")}</Button>
          </div>}
          {(error || jumpError) && <div className={s.problem} role="alert">
            <span className={s.grow}>{localError(error || jumpError, c)}</span>
            <Button small onClick={() => { setJumpError(""); refresh(); }}>{c("刷新", "Refresh")}</Button>
          </div>}
          {data ? <StudioContext.Provider value={{ state: data, memory, quote, c, lang, projects, project: project || undefined, sessions, openSession, go, back, refresh, toast: setToast,
            reset: view => { setHistory([visit({ view })]); setJumpError(""); },
            suspended, settings: key => {
              rememberPlace();
              settings(key);
            } }}>
            <ConfirmationScope key={transition + ":" + history.length + ":" + page.view + ("id" in page ? ":" + page.id : "")}>
              <Screen page={page} />
            </ConfirmationScope>
          </StudioContext.Provider> : !error && <div role="status" className={s.hint}>{c("正在打开工作室…", "Opening Studio…")}</div>}
        </div>
      </main>
      {toast && <div role="status" className={layout.toast}>{toast}</div>}
    </div>
  </dialog>;
}
