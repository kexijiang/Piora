"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { parseHiddenPanelTools, visiblePanelTools, type RightPanelToolTab } from "@/lib/workspace/panel-tools";
import { useLaboratorySettings } from "./useLaboratorySettings";

const url = "/api/settings/right-panel-tools";
const changeKey = "piora-right-panel-tools-changed";
const initial = { hidden: [] as RightPanelToolTab[], loaded: false, saveFailed: false };
let state = initial;
const listeners = new Set<() => void>();
const openedWhileLoading = new Set<RightPanelToolTab>();
let revision = 0;
let writes = Promise.resolve();

function publish(next: typeof initial) {
  state = next;
  listeners.forEach(listener => listener());
}

function save(hidden: RightPanelToolTab[]) {
  const version = ++revision;
  publish({ hidden, loaded: true, saveFailed: false });
  // Serialize rapid changes so a slower request cannot overwrite the final selection.
  writes = writes.then(async () => {
    if (version !== revision) return;
    try {
      const response = await fetch(url, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden }), keepalive: true, signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error();
      if (version === revision) {
        try { localStorage.setItem(changeKey, crypto.randomUUID()); } catch { /* Optional window notification. */ }
      }
    } catch {
      if (version === revision) publish({ ...state, saveFailed: true });
    }
  });
}

async function load() {
  const version = ++revision;
  let hidden: RightPanelToolTab[] = [];
  try {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (response.ok) hidden = parseHiddenPanelTools((await response.json()).hidden);
  } catch { /* Missing or unreadable preferences use the default tool list. */ }
  if (version !== revision) return;
  const remaining = hidden.filter(id => !openedWhileLoading.has(id));
  openedWhileLoading.clear();
  if (remaining.length !== hidden.length) save(remaining);
  else publish({ hidden, loaded: true, saveFailed: false });
}

function onStorage(event: StorageEvent) {
  if (event.key === changeKey) void load();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener("storage", onStorage);
    if (!state.loaded) void load();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}

export function revealPanelTool(id: RightPanelToolTab) {
  // A command issued before the initial GET resolves still wins over saved visibility.
  if (!state.loaded) openedWhileLoading.add(id);
  else if (state.hidden.includes(id)) save(state.hidden.filter(tool => tool !== id));
}

export function useRightPanelTools() {
  const preferences = useSyncExternalStore(subscribe, () => state, () => initial);
  const laboratory = useLaboratorySettings();
  const designEnabled = laboratory.ready && laboratory.designToHarmonyEnabled;
  const visible = useMemo(() => visiblePanelTools(preferences.hidden, designEnabled), [preferences.hidden, designEnabled]);
  const toggle = useCallback((id: RightPanelToolTab) => {
    if (!state.loaded || (id === "design" && !designEnabled)) return;
    const current = visiblePanelTools(state.hidden, designEnabled);
    if (!current.some(tool => tool.id === id)) {
      // A fallback Files entry stays checked when another tool is enabled.
      save(state.hidden.filter(key => key !== id && !current.some(tool => tool.id === key)));
      return;
    }
    if (current.length > 1) save([...state.hidden, id]);
  }, [designEnabled]);
  return { ...preferences, visible, toggle, designEnabled, designLoading: laboratory.loading };
}
