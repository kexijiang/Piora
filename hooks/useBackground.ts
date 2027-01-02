"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { subscribeTheme, type Theme } from "./useTheme";
import { applyThemeColors, withThemeColor, type ColorChannel, type ThemePalette, COLOR_CHANNELS } from "@/lib/appearance/theme-colors";
import {
  BACKGROUND_PREFERENCE_STORAGE_KEY,
  BACKGROUND_PRESETS,
  DEFAULT_BACKGROUND_PREFERENCE,
  getBackgroundPreset,
  readStoredBackgroundPreference,
  serializeBackgroundPreference,
  type BackgroundPreference,
} from "@/lib/backgrounds";
import {
  BackgroundStorageError,
  deleteCustomBackground,
  readCustomBackground,
  saveCustomBackground,
  validateCustomBackgroundFile,
  type BackgroundStorageErrorCode,
  type StoredCustomBackground,
} from "@/lib/background-storage";
import { readGeneratedTheme, type InstalledTheme } from "@/lib/three-wallpaper/generated/storage";

const CUSTOM_BACKGROUND_FALLBACK =
  "radial-gradient(circle at 78% 20%, rgba(96, 165, 250, 0.24), transparent 28%), linear-gradient(140deg, #172033, #24324a)";

export interface BackgroundState {
  preference: BackgroundPreference;
  hydrated: boolean;
  busy: boolean;
  hasStoredCustom: boolean;
  customName: string | null;
  generated?: InstalledTheme;
  error: BackgroundStorageErrorCode | null;
}

const SERVER_STATE: BackgroundState = Object.freeze({
  preference: { ...DEFAULT_BACKGROUND_PREFERENCE },
  hydrated: false,
  busy: false,
  hasStoredCustom: false,
  customName: null,
  error: null,
});

let state: BackgroundState = SERVER_STATE;
let storedCustom: StoredCustomBackground | null = null;
let customObjectUrl: string | null = null;
let generatedObjectUrl: string | null = null;
let hydratePromise: Promise<void> | null = null;
let operationRevision = 0;
let storageListenerAttached = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function setState(next: BackgroundState): void {
  if (next.preference.source !== "generated" && generatedObjectUrl) replaceGeneratedUrl(null);
  state = next.preference.source !== "generated" && next.generated ? { ...next, generated: undefined } : next;
  applyBackgroundToDocument(next.preference);
  emit();
}

function escapeCssUrl(value: string): string {
  return value.replace(/(["\\\n\r\f])/g, "\\$1");
}

function applyBackgroundToDocument(preference: BackgroundPreference): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  applyThemeColors(root, preference);
  const preset = preference.source === "builtin" ? getBackgroundPreset(preference.presetId) : undefined;
  const artworkUrl = preference.source === "custom" ? customObjectUrl : preference.source === "generated" ? generatedObjectUrl : null;
  const customAvailable = Boolean(artworkUrl);
  const active = Boolean(preset) || customAvailable;

  if (!active) {
    delete root.dataset.appBackgroundActive;
    delete root.dataset.appBackgroundSource;
    delete root.dataset.appBackgroundPreset;
    root.style.removeProperty("--app-background-image");
    root.style.removeProperty("--app-background-fallback");
    root.style.removeProperty("--app-background-overlay");
    root.style.removeProperty("--app-background-sidebar-overlay");
    root.style.removeProperty("--app-background-file-panel-overlay");
    root.style.removeProperty("--app-background-blur");
    return;
  }

  root.dataset.appBackgroundActive = "true";
  root.dataset.appBackgroundSource = preference.source;
  if (preset) root.dataset.appBackgroundPreset = preset.id;
  else delete root.dataset.appBackgroundPreset;

  // Planned slots intentionally use only their color-study fallback. Changing
  // the manifest status to "available" activates the fixed local asset path.
  const imageUrl = preset?.artworkStatus === "available"
    ? preset.asset
    : customAvailable
      ? artworkUrl
      : null;
  root.style.setProperty(
    "--app-background-image",
    imageUrl ? `url("${escapeCssUrl(imageUrl)}")` : "none",
  );
  root.style.setProperty("--app-background-fallback", preset?.fallback ?? CUSTOM_BACKGROUND_FALLBACK);
  root.style.setProperty("--app-background-overlay", `${preference.overlay}%`);
  root.style.setProperty("--app-background-sidebar-overlay", `${preference.sidebarOverlay}%`);
  root.style.setProperty("--app-background-file-panel-overlay", `${preference.filePanelOverlay}%`);
  root.style.setProperty("--app-background-blur", `${preference.blur}px`);
}

function readPreference(): BackgroundPreference {
  try {
    return readStoredBackgroundPreference(localStorage);
  } catch {
    return { ...DEFAULT_BACKGROUND_PREFERENCE };
  }
}

function persistPreference(preference: BackgroundPreference): void {
  try {
    localStorage.setItem(BACKGROUND_PREFERENCE_STORAGE_KEY, serializeBackgroundPreference(preference));
  } catch {
    // Preferences still apply for the current browser session.
  }
}

function replaceGeneratedUrl(poster: Blob | null) {
  if (generatedObjectUrl) URL.revokeObjectURL(generatedObjectUrl);
  generatedObjectUrl = poster ? URL.createObjectURL(poster) : null;
}

function replaceCustomObjectUrl(record: StoredCustomBackground | null): void {
  if (record && storedCustom === record && customObjectUrl) return;
  storedCustom = record;
  if (customObjectUrl) URL.revokeObjectURL(customObjectUrl);
  customObjectUrl = record ? URL.createObjectURL(record.blob) : null;
}

async function hydrateBackground(force = false): Promise<void> {
  if (!force && state.hydrated) return;
  if (hydratePromise && !force) return hydratePromise;
  // A newer storage event can start a second IndexedDB read before the
  // previous one finishes. Only the latest operation may replace live URLs.
  const startingRevision = ++operationRevision;
  const task = (async () => {
    const preference = readPreference();
    const [custom, generated] = await Promise.all([
      readCustomBackground(),
      preference.source === "generated" && preference.presetId ? readGeneratedTheme(preference.presetId) : null,
    ]);
    if (startingRevision !== operationRevision) return;

    replaceCustomObjectUrl(custom);
    replaceGeneratedUrl(generated?.poster ?? null);
    const missingCustom = (preference.source === "custom" && !custom) || (preference.source === "generated" && !generated);
    let effectivePreference = missingCustom
      ? { ...preference, source: "none" as const, presetId: null }
      : preference;
    const staleKittyOverride = effectivePreference.themeColors?.["character-kitty-sakura-desk"]?.accent === "#f297b4";
    if (staleKittyOverride) {
      effectivePreference = withThemeColor(effectivePreference, "character-kitty-sakura-desk", null);
    }
    if (missingCustom || staleKittyOverride) persistPreference(effectivePreference);
    setState({
      preference: effectivePreference,
      hydrated: true,
      busy: false,
      hasStoredCustom: Boolean(custom),
      customName: custom?.name ?? null,
      generated: generated ?? undefined,
      error: missingCustom ? "missing-custom" : null,
    });
  })().catch(() => {
    if (startingRevision !== operationRevision) return;
    setState({
      ...state,
      preference: readPreference(),
      hydrated: true,
      busy: false,
      error: "storage-unavailable",
    });
  }).finally(() => {
    if (hydratePromise === task) hydratePromise = null;
  });
  hydratePromise = task;
  return task;
}

function attachStorageListener(): void {
  if (storageListenerAttached || typeof window === "undefined") return;
  storageListenerAttached = true;
  subscribeTheme(() => {
    if (state.hydrated) applyThemeColors(document.documentElement, state.preference);
  });
  window.addEventListener("storage", (event) => {
    if (event.key === BACKGROUND_PREFERENCE_STORAGE_KEY) void hydrateBackground(true);
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  attachStorageListener();
  return () => listeners.delete(listener);
}

function getSnapshot(): BackgroundState {
  return state;
}

function getServerSnapshot(): BackgroundState {
  return SERVER_STATE;
}

function commitPreference(preference: BackgroundPreference, error: BackgroundStorageErrorCode | null = null): void {
  operationRevision += 1;
  persistPreference(preference);
  setState({ ...state, preference, hydrated: true, busy: false, error });
}

function errorCode(error: unknown): BackgroundStorageErrorCode {
  return error instanceof BackgroundStorageError ? error.code : "storage-unavailable";
}

function activateBackground(
  preference: BackgroundPreference,
  source: "builtin" | "custom",
  presetId: string | null,
): BackgroundPreference {
  return {
    ...preference,
    source,
    presetId,
    ...(preference.source === "none" ? {
      sidebarOverlay: DEFAULT_BACKGROUND_PREFERENCE.sidebarOverlay,
      filePanelOverlay: DEFAULT_BACKGROUND_PREFERENCE.filePanelOverlay,
    } : {}),
  };
}

export function useBackground() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    void hydrateBackground();
  }, []);

  const setNone = useCallback((options: Partial<Pick<BackgroundPreference, "overlay" | "blur" | "sidebarOverlay" | "filePanelOverlay">> = {}) => {
    commitPreference({ ...snapshot.preference, ...options, themeColors: state.preference.themeColors, source: "none", presetId: null });
  }, [snapshot.preference]);

  const applyGeneratedTheme = useCallback((record: InstalledTheme, saved?: BackgroundPreference) => {
    const preference: BackgroundPreference = {
      ...(saved ?? { ...state.preference, overlay: 36, blur: 0 }),
      themeColors: state.preference.themeColors,
      source: "generated", presetId: record.id,
    };
    operationRevision += 1;
    replaceGeneratedUrl(record.poster);
    persistPreference(preference);
    setState({ ...state, preference, generated: record, hydrated: true, busy: false, error: null });
  }, []);

  const setBuiltin = useCallback((presetId: string) => {
    if (!getBackgroundPreset(presetId)) return;
    commitPreference(activateBackground(snapshot.preference, "builtin", presetId));
  }, [snapshot.preference]);

  const applyBuiltinPreset = useCallback((
    presetId: string,
    options: {
      overlay?: number;
      blur?: number;
      sidebarOverlay?: number;
      filePanelOverlay?: number;
    } = {},
  ) => {
    if (!getBackgroundPreset(presetId)) return;
    let nextBase = activateBackground(snapshot.preference, "builtin", presetId);
    if (presetId === "character-kitty-sakura-desk") {
      nextBase = withThemeColor(nextBase, "character-kitty-sakura-desk", null);
    }
    commitPreference({
      ...nextBase,
      overlay: Math.min(90, Math.max(0, Math.round(options.overlay ?? snapshot.preference.overlay))),
      blur: Math.min(24, Math.max(0, Math.round(options.blur ?? snapshot.preference.blur))),
      sidebarOverlay: Math.min(90, Math.max(0, Math.round(options.sidebarOverlay ?? snapshot.preference.sidebarOverlay))),
      filePanelOverlay: Math.min(90, Math.max(0, Math.round(options.filePanelOverlay ?? snapshot.preference.filePanelOverlay))),
    });
  }, [snapshot.preference]);

  const selectStoredCustom = useCallback(async (options: {
    theme?: Theme;
    colors?: ThemePalette;
    overlay?: number;
    blur?: number;
    sidebarOverlay?: number;
    filePanelOverlay?: number;
  } = {}) => {
    const revision = ++operationRevision;
    setState({ ...state, busy: true, error: null });
    try {
      const record = storedCustom ?? await readCustomBackground();
      if (!record) throw new BackgroundStorageError("missing-custom", "No saved custom background exists");
      if (revision !== operationRevision) return;
      replaceCustomObjectUrl(record);
      let basePreference = activateBackground(state.preference, "custom", null);
      if (options.theme && "colors" in options) {
        basePreference = withThemeColor(basePreference, options.theme, null);
        if (options.colors) for (const channel of COLOR_CHANNELS) {
          basePreference = withThemeColor(basePreference, options.theme, { channel, color: options.colors[channel] });
        }
      }
      const preference = {
        ...basePreference,
        overlay: Math.min(90, Math.max(0, Math.round(options.overlay ?? basePreference.overlay))),
        blur: Math.min(24, Math.max(0, Math.round(options.blur ?? basePreference.blur))),
        sidebarOverlay: Math.min(90, Math.max(0, Math.round(options.sidebarOverlay ?? basePreference.sidebarOverlay))),
        filePanelOverlay: Math.min(90, Math.max(0, Math.round(options.filePanelOverlay ?? basePreference.filePanelOverlay))),
      };
      persistPreference(preference);
      setState({
        preference,
        hydrated: true,
        busy: false,
        hasStoredCustom: true,
        customName: record.name,
        error: null,
      });
    } catch (error) {
      if (revision !== operationRevision) return;
      setState({ ...state, busy: false, error: errorCode(error) });
    }
  }, []);

  const uploadCustom = useCallback(async (file: File) => {
    const revision = ++operationRevision;
    setState({ ...state, busy: true, error: null });
    try {
      const validated = await validateCustomBackgroundFile(file);
      const record: StoredCustomBackground = {
        blob: validated.blob,
        mime: validated.mime,
        name: file.name.slice(0, 160) || "Local background",
        updatedAt: Date.now(),
      };
      if (revision !== operationRevision) return;
      await saveCustomBackground(record);
      if (revision !== operationRevision) return;
      replaceCustomObjectUrl(record);
      const preference = activateBackground(state.preference, "custom", null);
      persistPreference(preference);
      setState({
        preference,
        hydrated: true,
        busy: false,
        hasStoredCustom: true,
        customName: record.name,
        error: null,
      });
      return record.blob;
    } catch (error) {
      if (revision !== operationRevision) return;
      setState({ ...state, busy: false, error: errorCode(error) });
    }
  }, []);

  const setOverlay = useCallback((overlay: number) => {
    commitPreference({
      ...snapshot.preference,
      overlay: Math.min(90, Math.max(0, Math.round(overlay))),
    });
  }, [snapshot.preference]);

  const setThemeColor = useCallback((theme: Theme, change: { channel: ColorChannel; color: string } | null) => {
    if (!state.hydrated || state.busy) return;
    commitPreference(withThemeColor(state.preference, theme, change));
  }, []);

  const setSidebarOverlay = useCallback((sidebarOverlay: number) => {
    commitPreference({
      ...snapshot.preference,
      sidebarOverlay: Math.min(90, Math.max(0, Math.round(sidebarOverlay))),
    });
  }, [snapshot.preference]);

  const setFilePanelOverlay = useCallback((filePanelOverlay: number) => {
    commitPreference({
      ...snapshot.preference,
      filePanelOverlay: Math.min(90, Math.max(0, Math.round(filePanelOverlay))),
    });
  }, [snapshot.preference]);

  const setBlur = useCallback((blur: number) => {
    commitPreference({
      ...snapshot.preference,
      blur: Math.min(24, Math.max(0, Math.round(blur))),
    });
  }, [snapshot.preference]);

  const setMotionEnabled = useCallback((motionEnabled: boolean) => {
    commitPreference({ ...snapshot.preference, motionEnabled });
  }, [snapshot.preference]);

  const setAgentReactiveEnabled = useCallback((agentReactiveEnabled: boolean) => {
    commitPreference({ ...snapshot.preference, agentReactiveEnabled });
  }, [snapshot.preference]);

  const setPerformanceEnabled = useCallback((performanceEnabled: boolean) => {
    commitPreference({ ...snapshot.preference, performanceEnabled });
  }, [snapshot.preference]);

  const reset = useCallback(async () => {
    operationRevision += 1;
    replaceCustomObjectUrl(null);
    try {
      localStorage.removeItem(BACKGROUND_PREFERENCE_STORAGE_KEY);
    } catch {
      // Reset still applies in memory.
    }
    setState({ ...SERVER_STATE, hydrated: true });
    await deleteCustomBackground();
  }, []);

  return {
    ...snapshot,
    customPreviewUrl: snapshot.hasStoredCustom ? customObjectUrl : null,
    customArtwork: snapshot.hasStoredCustom ? storedCustom?.blob : undefined,
    generatedPreviewUrl: snapshot.generated ? generatedObjectUrl : null,
    applyGeneratedTheme,
    presets: BACKGROUND_PRESETS,
    setNone,
    setBuiltin,
    applyBuiltinPreset,
    selectStoredCustom,
    uploadCustom,
    setThemeColor,
    setOverlay,
    setSidebarOverlay,
    setFilePanelOverlay,
    setBlur,
    setMotionEnabled,
    setAgentReactiveEnabled,
    setPerformanceEnabled,
    reset,
  };
}
