"use client";

import { useEffect, useSyncExternalStore } from "react";

export const runningSendModes = ["interrupt", "interrupt_stop", "steer", "next_turn"] as const;
export type RunningSendMode = typeof runningSendModes[number];
export const runningSendCopy = {
  interrupt: { label: "chat.interruptSend", help: "chat.interruptSendHelp" },
  interrupt_stop: { label: "chat.interruptStopSend", help: "chat.interruptStopSendHelp" },
  steer: { label: "chat.steer", help: "chat.steerSendHelp" },
  next_turn: { label: "chat.queueSend", help: "chat.queueSendHelp" },
} as const;

const key = "piora-running-send-mode:v1";
const defaultMode: RunningSendMode = "interrupt";
let mode: RunningSendMode = defaultMode;
const listeners = new Set<() => void>();
function notify() { listeners.forEach(listener => listener()); }
function read() {
  try {
    const saved = localStorage.getItem(key);
    mode = runningSendModes.find(value => value === saved) ?? defaultMode;
    notify();
  } catch { /* Retain the in-memory preference. */ }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) read(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}
function setMode(value: RunningSendMode) {
  mode = value;
  try { localStorage.setItem(key, value); } catch { /* Apply in memory when storage is unavailable. */ }
  notify();
}
export function useRunningSendMode() {
  const value = useSyncExternalStore(subscribe, () => mode, () => defaultMode);
  useEffect(read, []);
  return { mode: value, setMode };
}
