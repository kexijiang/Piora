"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { clearUserInputDraft } from "@/components/workflow/user-input-draft-store";
import { DialogQueue } from "./session/dialog-queue";

export type { ExtensionDialogRequest } from "./session/dialog-queue";

/** Only the original chat receives the prompt and draft. Queue changes
 * outside React (SSE, visibility, timers, replies) share one snapshot. */
export function useExtensionDialog(session?: { current: string | null }, visibleSession?: string) {
  const [queue] = useState(() => new DialogQueue(clearUserInputDraft));
  const { owner, dialog, deadline } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const receiveDialog = useCallback((request: Parameters<DialogQueue["receive"]>[0]) => {
    queue.receive(request, session?.current ?? undefined);
  }, [queue, session]);
  const reconcileDialogs = useCallback((ids: unknown) => {
    queue.reconcile(ids, session?.current ?? undefined);
  }, [queue, session]);
  const setDialog = useCallback((value: null) => {
    if (value === null) queue.reset();
  }, [queue]);
  useEffect(() => {
    if (deadline === undefined) return;
    // A long wait can exceed setTimeout's signed 32-bit range.
    let timer: number;
    const arm = () => {
      const delay = deadline - Date.now();
      if (delay <= 0) queue.tick();
      else timer = window.setTimeout(arm, Math.min(2_147_483_647, delay));
    };
    arm();
    const reconcile = () => { if (Date.now() >= deadline) queue.tick(); };
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("focus", reconcile);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("focus", reconcile);
    };
  }, [deadline, queue]);
  return {
    dialog: visibleSession && visibleSession !== owner ? null : dialog,
    setDialog, receiveDialog, reconcileDialogs, queue,
  };
}

export function useDialogCountdown(expiresAt?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 250);
    document.addEventListener("visibilitychange", update);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [expiresAt]);
  return expiresAt ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : null;
}
