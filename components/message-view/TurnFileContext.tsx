"use client";

import { createContext, useMemo, type ReactNode } from "react";
import type { TurnFiles } from "@/lib/file-preview/turn-files";

export const TurnFileContext = createContext<{ files?: TurnFiles; entryId?: string }>({});

export function TurnFileProvider({ files, entryId, children }: { files?: TurnFiles; entryId?: string; children: ReactNode }) {
  const value = useMemo(() => ({ files, entryId }), [files, entryId]);
  return <TurnFileContext.Provider value={value}>{children}</TurnFileContext.Provider>;
}
