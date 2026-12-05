"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { CustomThreeScriptRuntimeStatus } from "@/lib/three-wallpaper/custom-script/mount-custom-script";
import {
  CUSTOM_THREE_SCRIPT_MAX_BYTES,
  CustomThreeScriptError,
  type CustomThreeScriptErrorCode,
} from "@/lib/three-wallpaper/custom-script/runtime-pack";
import {
  SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME,
  SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE,
} from "@/lib/three-wallpaper/custom-script/sample-template";
import {
  deleteCustomThreeScript,
  readCustomThreeScript,
  saveCustomThreeScript,
  setCustomThreeScriptEnabled,
  type StoredCustomThreeScript,
} from "@/lib/three-wallpaper/custom-script/storage";

interface CustomThreeScriptState {
  readonly hydrated: boolean;
  readonly busy: boolean;
  readonly record: StoredCustomThreeScript | null;
  readonly runtimeStatus: CustomThreeScriptRuntimeStatus;
  readonly runtimeMessage: string | null;
  readonly storageError: CustomThreeScriptErrorCode | null;
}

const SERVER_STATE: CustomThreeScriptState = {
  hydrated: false,
  busy: false,
  record: null,
  runtimeStatus: "idle",
  runtimeMessage: null,
  storageError: null,
};

let state = SERVER_STATE;
let hydration: Promise<void> | undefined;
let revision = 0;
let channel: BroadcastChannel | null | undefined;
let needsRefresh = false;
const listeners = new Set<() => void>();

function setState(next: CustomThreeScriptState) {
  state = next;
  for (const listener of listeners) listener();
}

export function reportCustomThreeScriptRuntimeStatus(
  status: CustomThreeScriptRuntimeStatus,
  message: string | null = null,
): void {
  if (state.runtimeStatus === status && state.runtimeMessage === message) return;
  setState({ ...state, runtimeStatus: status, runtimeMessage: message });
}

function setRecord(record: StoredCustomThreeScript | null) {
  const previous = state.record;
  const keepRuntime = record?.enabled === true && previous?.enabled === true &&
    record.updatedAt === previous.updatedAt && record.source === previous.source;
  setState({
    hydrated: true,
    busy: false,
    record,
    runtimeStatus: keepRuntime ? state.runtimeStatus : record?.enabled ? "loading" : "idle",
    runtimeMessage: keepRuntime ? state.runtimeMessage : null,
    storageError: null,
  });
}

function setStorageError(error: unknown) {
  const storageError = error instanceof CustomThreeScriptError ? error.code : "storage-unavailable";
  setState({ ...state, hydrated: true, busy: false, storageError });
}

function refresh() {
  const current = ++revision;
  return readCustomThreeScript().then(record => {
    if (revision === current) setRecord(record);
  }, error => {
    if (revision === current) setStorageError(error);
  });
}

function listenForChanges() {
  if (channel !== undefined) return;
  try {
    channel = new BroadcastChannel("piora-custom-three-script");
    channel.onmessage = () => {
      if (state.busy) needsRefresh = true;
      else void refresh();
    };
  } catch {
    channel = null;
  }
}

async function change(
  operation: () => Promise<StoredCustomThreeScript | null>,
): Promise<void> {
  if (!state.hydrated || state.busy) return;
  revision++;
  setState({ ...state, busy: true, storageError: null });
  try {
    setRecord(await operation());
    channel?.postMessage(null);
  } catch (error) {
    setStorageError(error);
  } finally {
    if (needsRefresh) {
      needsRefresh = false;
      void refresh();
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCustomThreeScript() {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
  const { record } = snapshot;

  useEffect(() => {
    listenForChanges();
    hydration ??= refresh();
  }, []);

  const importFile = useCallback((file: File) => change(async () => {
    if (file.size > CUSTOM_THREE_SCRIPT_MAX_BYTES) throw new CustomThreeScriptError("file-too-large");
    return saveCustomThreeScript(file.name, await file.text());
  }), []);

  const setEnabled = useCallback((enabled: boolean) => {
    const current = state.record;
    if (current) void change(() => setCustomThreeScriptEnabled(enabled, current));
  }, []);

  const removeScript = useCallback(() => change(deleteCustomThreeScript), []);

  const downloadSampleTemplate = useCallback(() => {
    const blob = new Blob([SAMPLE_CUSTOM_THREE_SCRIPT_SOURCE], { type: "text/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = SAMPLE_CUSTOM_THREE_SCRIPT_FILENAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }, []);

  return {
    ...snapshot,
    enabled: record?.enabled === true,
    hasScript: record !== null,
    name: record?.name ?? null,
    bytes: record?.bytes ?? 0,
    source: record?.source ?? null,
    updatedAt: record?.updatedAt ?? 0,
    importFile,
    setEnabled,
    removeScript,
    downloadSampleTemplate,
  };
}
