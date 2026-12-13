"use client";

import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { Command } from "@/lib/commands";
import { useI18n } from "@/hooks/useI18n";
import { getStudio } from "./client";
import { OPEN, openStudio, type Entrance } from "./events";
import type { HostProps } from "./state";

export function useStudioEntrance(startInStudio = false, setSettingsOpen?: (open: boolean) => void) {
  const [request, set] = useState<Entrance | null>(startInStudio ? {} : null);
  useEffect(() => {
    const show = (event: Event) => {
      setSettingsOpen?.(false);
      set((event as CustomEvent<Entrance>).detail);
    };
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, [setSettingsOpen]);
  return { request, close: () => set(null) };
}

const Studio = lazy(() => import("./Studio"));
export function StudioHost(props: HostProps) {
  const { locale } = useI18n();
  return <Suspense fallback={<div role="status" style={{ position: "fixed", inset: "45% auto auto 48%", zIndex: 200, color: "var(--text-muted)" }}>
    {locale === "zh-CN" ? "正在打开工作室…" : "Opening Studio…"}
  </div>}><Studio {...props} /></Suspense>;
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
