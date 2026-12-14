"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Binding, Blueprint, CompletionTrigger, ContextSeed, Handoff, StudioState, Values } from "@/lib/studio/types";
import type { TablePreset } from "@/lib/studio/tabular";
import type { TextTable } from "@/lib/studio/text-tables";
import type { TableOrigin } from "@/lib/studio/types";
import type { TaskRuntimeSnapshot } from "@/lib/task-status";
import type { Entrance } from "./events";
import { download, readStudio, query, type Params } from "./client";
import { localError } from "./labels";

export type Copy = (zh: string, en: string) => string;
export type Section = "today" | "apps" | "tasks" | "library" | "rules" | "phone";
export interface Transfer {
  title: string;
  text: string;
  fromDraft?: boolean;
  source?: Omit<Handoff,"field">;
  fromApp?: Pick<CompletionTrigger,"appId"|"sourceRevision">;
}
export interface Prefill extends Omit<Transfer,"text"> {
  appRevision: number;
  field: string;
}
export interface Draft {
  draftKey?: string;
  restoredRevision?: number;
  id?: string;
  revision?: number;
  spec: Blueprint;
  binding: Binding;
  from?: "import" | "copy" | "chat" | "version" | "model" | "template";
}
export type Page =
  | { view: Section; sourceIds?: string[] }
  | { view: "folder"; project?: string; folder?: string }
  | { view: "inbox" }
  | { view: "batch-new"; source:string; revision:number; conditions:Params; snapshot:number; count:number; page:number; filtered:boolean }
  | { view: "batch"; id:string }
  | { view: "batches"; held?:boolean }
  | { view: "capture"; seed: ContextSeed }
  | { view: "fill"; text?: string; source?: string }
  | { view: "editor"; draft: Draft; prompt?: string; returnToDraft?:boolean }
  | { view: "new"; prompt?: string }
  | { view: "table"; preset?:TablePreset }
  | { view: "paste"; appId?:string }
  | { view: "extract"; title:string; text:string; appId?:string; clipped?:boolean }
  | { view: "collect"; tables:TextTable[]; title:string; appId?:string; clipped?:boolean; receipt?:{runId:string;revision:number} }
  | { view: "handoff"; item: Transfer }
  | { view: "app"; id: string; inputs?: Values; prefill?: Prefill; tab?: "use" | "entries" | "insight" | "history" | "versions";
      scope?: import("@/lib/studio/insight-options").EntryScope & { snapshot: number };
      board?: boolean; calendar?: { dateField:string; month:string; day?:string } }
  | { view:"agenda-entry"; appId:string; id:string; revision:number; version:number }
  | { view: "run"; id: string; focus?:TableOrigin; found?:import("@/lib/studio/find/contracts").Pointer }
  | { view: "entry"; id:string; appId:string; runId?:string; found?:import("@/lib/studio/find/contracts").Pointer }
  | { view: "recap" }
  | { view: "transfer" }
  | { view: "usage"; appId?: string }
  | { view: "source"; id: string; offset?: number; digest?: string; length?:number; focusAt?:number }
  | { view: "add-source"; seed?: ContextSeed; kind?: "note" | "file" | "upload" }
  | { view: "rule"; appId?: string; id?: string; relay?: CompletionTrigger };
export interface HostProps {
  request: Entrance;
  composerKey?: string;
  insertQuote: (text: string) => boolean;
  close: () => void;
  project?: string | null;
  sessions: readonly TaskRuntimeSnapshot[];
  jump: (id: string) => Promise<boolean>;
  suspendForChat: (chat: string) => void;
  suspended?: boolean;
  settings: (destination: "models" | "automations") => void;
}
export interface StudioContextValue {
  state: StudioState;
  memory: Map<string,unknown>;
  quote?: (text: string) => void;
  c: Copy;
  lang: Binding["language"];
  projects: string[];
  project?: string;
  sessions: HostProps["sessions"];
  suspended: boolean;
  settings: HostProps["settings"];
  openSession: (id: string) => void;
  go: (page: Page, replace?: boolean) => void;
  reset: (view: Section) => void;
  back: () => void;
  refresh: () => void;
  toast: (message: string) => void;
}
export const StudioContext = createContext<StudioContextValue | null>(null);
export function useStudio() {
  const value = useContext(StudioContext);
  if (!value) throw new Error("Missing Studio provider");
  return value;
}

/** Keep filters and reading state only while their navigation entry is reachable. */
export function usePageState<T>(key: string, initial: T | (() => T)) {
  const { memory } = useStudio();
  const [value, set] = useState<T>(() => memory.has(key) ? memory.get(key) as T :
    typeof initial === "function" ? (initial as () => T)() : initial);
  useLayoutEffect(() => { memory.set(key,value); },[memory,key,value]);
  return [value,set] as const;
}

export function useDownload() {
  const { c, toast } = useStudio();
  return async (name: string, content: string, mime?: string) => {
    try {
      const result = await download(name,content,mime);
      if (result === "cancelled") return false;
      toast(result === "saved" ? c("已保存文件", "File saved") : c("已请求下载", "Download requested"));
      return true;
    } catch (reason) {
      toast(c("未能保存文件", "Could not save file") + " · " + localError(reason,c));
      return false;
    }
  };
}

export function useRequest() {
  const { c, refresh } = useStudio();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const cancel = () => {
    flight.current?.abort();
    flight.current = null;
    setBusy(false);
  };
  async function execute<T>(task: (signal: AbortSignal) => Promise<T>, onDone?: (value: T) => void, reload = true) {
    if (flight.current) return;
    const request = new AbortController();
    flight.current = request;
    setBusy(true);
    setError("");
    try {
      const result = await task(request.signal);
      if (!request.signal.aborted) {
        if (reload) refresh();
        onDone?.(result);
      }
    } catch (reason) {
      if (!request.signal.aborted) {
        setError(localError(reason, c));
        if (reload) refresh();
      }
    } finally {
      if (flight.current === request) {
        flight.current = null;
        setBusy(false);
      }
    }
  }
  return { execute, error, setError, busy, cancel };
}

/** Ignore late responses when navigating between records. Keep the last value visible on poll failure. */
export function useRead<T>(url: string | undefined, interval = 0, pause = false) {
  const suspended = !!useContext(StudioContext)?.suspended || pause;
  const [current, setCurrent] = useState<{ url: string; value?: T; error?: string }>();
  const [rev, setRev] = useState(0);
  const refresh = useCallback(() => setRev(v => v + 1), []);
  useEffect(() => {
    if (!url || suspended) return;
    const controller = new AbortController();
    let timer = 0;
    let fetching = false;
    async function read() {
      if (!url || fetching || controller.signal.aborted) return;
      window.clearTimeout(timer);
      fetching = true;
      try {
        const value = await readStudio<T>(url, controller.signal);
        if (!controller.signal.aborted) setCurrent({ url, value });
      } catch (error) {
        if (!controller.signal.aborted) setCurrent(prior => ({
          url, value: prior?.url === url ? prior.value : undefined,
          error: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        fetching = false;
        if (interval && !controller.signal.aborted && !document.hidden) timer = window.setTimeout(read, interval);
      }
    }
    const visible = () => document.hidden ? window.clearTimeout(timer) : void read();
    void read();
    if (interval) document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [url, interval, rev, suspended]);
  const match = current?.url === url ? current : undefined;
  return { data: match?.value, error: match?.error, refresh };
}
export function useView<T>(view: string | undefined, params: Params, interval = 0) {
  return useRead<T>(view ? "/api/studio?" + query({ view, ...params }) : undefined, interval);
}
export function bindingFor(lang: Binding["language"], project?: string, sourceSession?: string): Binding {
  return { language: lang, sources: [], strategy: "default", budget: 5, project, sourceSession };
}
export function freshValues(spec: Blueprint, initial?: Values): Values {
  return Object.fromEntries(spec.fields.map(f => [f.name, initial?.[f.name] ?? f.initial ?? ""]));
}
