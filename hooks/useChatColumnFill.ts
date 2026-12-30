"use client";

import { useSyncExternalStore } from "react";

const storageKey = "pi-chat-column-fill";
const listeners = new Set<() => void>();
let memoryOverride: boolean | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return;
    memoryOverride = undefined;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function snapshot() {
  if (memoryOverride !== undefined) return memoryOverride;
  try { return window.localStorage.getItem(storageKey) === "true"; }
  catch { return false; }
}

function setFill(fill: boolean) {
  try {
    window.localStorage.setItem(storageKey, String(fill));
    memoryOverride = undefined;
  } catch {
    memoryOverride = fill;
  }
  listeners.forEach(listener => listener());
}

export function useChatColumnFill() {
  const fill = useSyncExternalStore(subscribe, snapshot, () => false);
  return { fill, setFill };
}
