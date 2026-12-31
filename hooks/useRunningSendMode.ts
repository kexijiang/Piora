"use client";

import { useEffect, useSyncExternalStore } from "react";

export const runningSendModes = ["interrupt_stop", "steer", "next_turn"] as const;
export type RunningSendMode = typeof runningSendModes[number];
export const runningSendCopy = {
  interrupt_stop: { label: "chat.interruptStopSend", help: "chat.interruptStopSendHelp" },
  steer: { label: "chat.steer", help: "chat.steerSendHelp" },
  next_turn: { label: "chat.queueSend", help: "chat.queueSendHelp" },
} as const;

export function resolveRunningSendDelivery(
  mode: RunningSendMode,
  preserveBackground: boolean,
): "interrupt" | "interrupt_stop" | "steer" | "next_turn" {
  return mode === "interrupt_stop" && preserveBackground ? "interrupt" : mode;
}

export function runningSendHelpKey(
  mode: RunningSendMode,
  preserveBackground: boolean,
): "chat.interruptSendHelp" | "chat.interruptStopSendHelp" | "chat.steerSendHelp" | "chat.queueSendHelp" {
  return mode === "interrupt_stop" && preserveBackground ? "chat.interruptSendHelp" : runningSendCopy[mode].help;
}

const modeKey = "piora-running-send-mode:v1";
const preserveBackgroundKey = "piora-interrupt-preserve-background:v1";
const defaultMode: RunningSendMode = "interrupt_stop";
const defaultPreserveBackground = false;
let mode: RunningSendMode = defaultMode;
let preserveBackground = defaultPreserveBackground;
const listeners = new Set<() => void>();
function notify() { listeners.forEach(listener => listener()); }
function read() {
  try {
    const saved = localStorage.getItem(modeKey);
    mode = runningSendModes.find(value => value === saved) ?? defaultMode;
    const savedPreserve = localStorage.getItem(preserveBackgroundKey);
    preserveBackground = savedPreserve === "1" || savedPreserve === "true";
    notify();
  } catch { /* Retain the in-memory preference. */ }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === modeKey || event.key === preserveBackgroundKey || event.key === null) read();
  };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}
function setMode(value: RunningSendMode) {
  mode = value;
  try { localStorage.setItem(modeKey, value); } catch { /* Apply in memory when storage is unavailable. */ }
  notify();
}
function setPreserveBackground(value: boolean) {
  preserveBackground = value;
  try { localStorage.setItem(preserveBackgroundKey, value ? "1" : "0"); } catch { /* Apply in memory when storage is unavailable. */ }
  notify();
}
export function useRunningSendMode() {
  const value = useSyncExternalStore(subscribe, () => mode, () => defaultMode);
  const keepBackground = useSyncExternalStore(subscribe, () => preserveBackground, () => defaultPreserveBackground);
  useEffect(read, []);
  return { mode: value, setMode, preserveBackground: keepBackground, setPreserveBackground };
}
