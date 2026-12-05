"use client";

import { useCallback, useEffect, useState, type RefObject } from "react";
import type { SideChatSummary } from "@/lib/side-chat/types";
import type { SessionInfo } from "@/lib/types";

export function useActivityNavigation({ sessionId, navigationVersion, selectSession, compact, closeSidebar, sideChats, selectSideChat }: {
  sessionId: string | undefined;
  navigationVersion: RefObject<number>;
  selectSession: (session: SessionInfo, isRestore: boolean, entryId: undefined, focusComposer: boolean) => Promise<boolean>;
  compact: boolean;
  closeSidebar: (open: boolean) => void;
  sideChats: readonly SideChatSummary[];
  selectSideChat: (sideId: string) => void;
}) {
  const [sideTarget, setSideTarget] = useState<{ parentId: string; id: string; version: number } | null>(null);

  useEffect(() => {
    if (!sideTarget || sideTarget.version !== navigationVersion.current || sideTarget.parentId !== sessionId) return;
    const owned = sideChats.find(item => item.id === sideTarget.id && item.parentSessionId === sessionId && !item.archived && !item.expired);
    if (!owned) return;
    setSideTarget(null);
    selectSideChat(owned.id);
  }, [navigationVersion, selectSideChat, sessionId, sideChats, sideTarget]);

  return useCallback(async (session: SessionInfo, sideId?: string) => {
    const pending = selectSession(session, false, undefined, false);
    const version = navigationVersion.current;
    if (!await pending || version !== navigationVersion.current) return false;
    if (compact) closeSidebar(false);
    setSideTarget(sideId ? { parentId: session.id, id: sideId, version } : null);
    return true;
  }, [closeSidebar, compact, navigationVersion, selectSession]);
}
