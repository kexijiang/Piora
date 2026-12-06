"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { CustomThreeFolderEntry } from "@/lib/three-wallpaper/custom-script/folder-library";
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
  readCustomThreeScriptState,
  saveCustomThreeFolder,
  saveCustomThreeFolderScript,
  saveCustomThreeScript,
  setCustomThreeScriptEnabled,
  type StoredCustomThreeScript,
} from "@/lib/three-wallpaper/custom-script/storage";

interface CustomThreeScriptState {
  readonly hydrated: boolean;
  readonly busy: boolean;
  readonly record: StoredCustomThreeScript | null;
  readonly folderDirectory: string | null;
  readonly folderEntries: readonly CustomThreeFolderEntry[];
  readonly folderSkippedCount: number;
  readonly folderLoading: boolean;
  readonly folderError: string | null;
  readonly runtimeStatus: CustomThreeScriptRuntimeStatus;
  readonly runtimeMessage: string | null;
  readonly storageError: CustomThreeScriptErrorCode | null;
}

const SERVER_STATE: CustomThreeScriptState = {
  hydrated: false,
  busy: false,
  record: null,
  folderDirectory: null,
  folderEntries: [],
  folderSkippedCount: 0,
  folderLoading: false,
  folderError: null,
  runtimeStatus: "idle",
  runtimeMessage: null,
  storageError: null,
};

let state = SERVER_STATE;
let hydration: Promise<void> | undefined;
let revision = 0;
let folderScanSeq = 0;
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

function setRecord(record: StoredCustomThreeScript | null, nextFolderDirectory?: string | null) {
  const previous = state.record;
  const keepRuntime = record?.enabled === true && previous?.enabled === true &&
    record.updatedAt === previous.updatedAt && record.source === previous.source;
  const folderDirectory = nextFolderDirectory === undefined ? state.folderDirectory : nextFolderDirectory;
  setState({
    ...state,
    hydrated: true,
    busy: false,
    record,
    folderDirectory,
    ...(folderDirectory === null
      ? { folderEntries: [], folderSkippedCount: 0, folderLoading: false, folderError: null }
      : {}),
    runtimeStatus: keepRuntime ? state.runtimeStatus : record?.enabled ? "loading" : "idle",
    runtimeMessage: keepRuntime ? state.runtimeMessage : null,
    storageError: null,
  });
}

function setStorageError(error: unknown) {
  const storageError = error instanceof CustomThreeScriptError ? error.code : "storage-unavailable";
  setState({ ...state, hydrated: true, busy: false, storageError });
}

async function scanFolder(directory: string | null): Promise<void> {
  const seq = ++folderScanSeq;
  if (!directory) {
    setState({
      ...state,
      folderDirectory: null,
      folderEntries: [],
      folderSkippedCount: 0,
      folderLoading: false,
      folderError: null,
    });
    return;
  }
  setState({ ...state, folderDirectory: directory, folderLoading: true, folderError: null });
  try {
    const response = await fetch(
      `/api/backgrounds/custom-scripts?directory=${encodeURIComponent(directory)}`,
      { credentials: "same-origin", cache: "no-store" },
    );
    const data = await response.json() as {
      directory?: string;
      entries?: CustomThreeFolderEntry[];
      skippedCount?: number;
      error?: string;
    };
    if (seq !== folderScanSeq) return;
    if (!response.ok) {
      setState({
        ...state,
        folderLoading: false,
        folderEntries: [],
        folderSkippedCount: 0,
        folderError: data.error || `HTTP ${response.status}`,
      });
      return;
    }
    setState({
      ...state,
      folderDirectory: data.directory || directory,
      folderEntries: Array.isArray(data.entries) ? data.entries : [],
      folderSkippedCount: typeof data.skippedCount === "number" ? data.skippedCount : 0,
      folderLoading: false,
      folderError: null,
    });
  } catch (error) {
    if (seq !== folderScanSeq) return;
    setState({
      ...state,
      folderLoading: false,
      folderEntries: [],
      folderSkippedCount: 0,
      folderError: error instanceof Error ? error.message : "Failed to scan script folder",
    });
  }
}

function refresh() {
  const current = ++revision;
  return readCustomThreeScriptState().then(({ record, folderDirectory }) => {
    if (revision !== current) return;
    const folderChanged = folderDirectory !== state.folderDirectory;
    setRecord(record, folderDirectory);
    if (folderDirectory && (folderChanged || state.folderEntries.length === 0)) {
      void scanFolder(folderDirectory);
    }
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

  const setFolderDirectory = useCallback(async (directory: string | null) => {
    if (!state.hydrated || state.busy) return;
    revision++;
    setState({ ...state, busy: true, folderError: null, storageError: null });
    try {
      const saved = await saveCustomThreeFolder(directory);
      setState({
        ...state,
        busy: false,
        folderDirectory: saved,
        ...(saved === null ? { folderEntries: [], folderSkippedCount: 0, folderLoading: false, folderError: null } : {}),
      });
      channel?.postMessage(null);
      if (saved) await scanFolder(saved);
    } catch (error) {
      setStorageError(error);
    }
  }, []);

  const refreshFolder = useCallback(async () => {
    if (!state.folderDirectory) return;
    await scanFolder(state.folderDirectory);
  }, []);

  const selectFolderTheme = useCallback(async (fileName: string) => {
    const directory = state.folderDirectory;
    if (!directory || !state.hydrated || state.busy) return;
    revision++;
    setState({ ...state, busy: true, folderError: null, storageError: null });
    try {
      const response = await fetch("/api/backgrounds/custom-scripts", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directory, fileName }),
      });
      const data = await response.json() as {
        directory?: string;
        fileName?: string;
        title?: string;
        source?: string;
        error?: string;
      };
      if (!response.ok || typeof data.source !== "string" || typeof data.fileName !== "string") {
        setState({
          ...state,
          busy: false,
          folderError: data.error || `HTTP ${response.status}`,
        });
        return;
      }
      const next = await saveCustomThreeFolderScript({
        name: data.fileName,
        source: data.source,
        directory: data.directory || directory,
        title: data.title,
        enabled: true,
      });
      setRecord(next, data.directory || directory);
      channel?.postMessage(null);
    } catch (error) {
      if (error instanceof CustomThreeScriptError) {
        setStorageError(error);
      } else {
        setState({
          ...state,
          busy: false,
          folderError: error instanceof Error ? error.message : "Failed to load selected theme",
        });
      }
    } finally {
      if (needsRefresh) {
        needsRefresh = false;
        void refresh();
      }
    }
  }, []);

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
    title: record?.title ?? null,
    sourceDirectory: record?.sourceDirectory ?? null,
    bytes: record?.bytes ?? 0,
    source: record?.source ?? null,
    updatedAt: record?.updatedAt ?? 0,
    importFile,
    setEnabled,
    removeScript,
    setFolderDirectory,
    refreshFolder,
    selectFolderTheme,
    downloadSampleTemplate,
  };
}
