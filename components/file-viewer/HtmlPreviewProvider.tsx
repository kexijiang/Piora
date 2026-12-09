"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { InlineHtmlPreviewPayload } from "@/lib/file-tabs";

export interface HtmlPreviewContextValue {
  openHtmlPreview: (payload: InlineHtmlPreviewPayload) => void;
  syncHtmlPreview: (payload: InlineHtmlPreviewPayload) => void;
  openPreviewIds: ReadonlySet<string>;
  activePreviewId: string | null;
}

const HtmlPreviewContext = createContext<HtmlPreviewContextValue | null>(null);

export function HtmlPreviewProvider({
  children,
  openHtmlPreview,
  syncHtmlPreview,
  openPreviewIds,
  activePreviewId,
}: HtmlPreviewContextValue & { children: ReactNode }) {
  const value = useMemo(
    () => ({ openHtmlPreview, syncHtmlPreview, openPreviewIds, activePreviewId }),
    [openHtmlPreview, syncHtmlPreview, openPreviewIds, activePreviewId],
  );
  return <HtmlPreviewContext.Provider value={value}>{children}</HtmlPreviewContext.Provider>;
}

export const useHtmlPreview = () => useContext(HtmlPreviewContext);
