"use client";
import { brandText, APP_DISPLAY_NAME } from "@/lib/branding";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { useCompletionNotification } from "@/hooks/useCompletionNotification";
import {
  getCompanionFocusRemainingSeconds,
  pauseCompanionFocusTimer,
  resetCompanionFocusTimer,
  selectCompanionFocusPhase,
  startCompanionFocusTimer,
  updateCompanionFocusDuration,
} from "@/lib/companion-focus-timer";
import {
  COMPANION_RUNTIME_POLL_INTERVAL_MS,
  createCompanionRuntimeChannel,
  fetchCompanionRuntimeState,
  publishCompanionRuntimeState,
  saveCompanionRuntimeState,
} from "@/lib/companion-runtime-client";
import type { ModelsData } from "@/lib/models-cache";
import { modelProviderDisplayName } from "@/lib/model-catalog-client";
import type { CompanionFocusTimerPhase, CompanionRuntimeState } from "@/lib/companion-runtime";
import {
  type CompanionInteractionModel,
} from "@/lib/companion-store";
import { CompanionToolLauncher } from "./CompanionToolLauncher";
import { QuickAccess } from "./QuickAccess";
import { useQuickAccess } from "@/hooks/useQuickAccess";
import { useI18n } from "@/hooks/useI18n";
import { CompanionTodoList } from "./CompanionTodoList";
import { CompanionStorageSettings } from "./CompanionStorageSettings";
import { AliIcon, type AliIconName } from "./AliIcon";
import styles from "./CompanionPanel.module.css";
import { CompanionTransferStation } from "./CompanionTransferStation";
import { useTransferStation } from "@/hooks/useTransferStation";

type Translate = ReturnType<typeof useI18n>["t"];
function LoadingTool({ label }: { label: string }) {
  const { t } = useI18n();
  return <p role="status">{t(label)}</p>;
}

const JsonWorkbench = dynamic(() => import("./JsonWorkbench").then((module) => module.JsonWorkbench), { loading: () => <LoadingTool label="pocketPanel.openingJson" /> });
const ClipboardWorkbench = dynamic(() => import("./ClipboardWorkbench").then((module) => module.ClipboardWorkbench), { loading: () => <LoadingTool label="pocketPanel.openingClipboard" /> });
type Tab = "home" | "quick-access" | "json" | "clipboard" | "tasks" | "focus" | "library" | "memory" | "mind";
const getTools = (t: Translate): Array<{ id: Tab; icon: AliIconName; label: string; description: string; keywords: string }> => [
  { id: "clipboard", icon: "copy", label: t("pocketPanel.clipboard"), description: t("pocketPanel.clipboardHint"), keywords: t("pocketPanel.clipboardSearch") },
  { id: "json", icon: "code", label: t("pocketPanel.json"), description: t("pocketPanel.jsonHint"), keywords: t("pocketPanel.jsonSearch") },
  { id: "tasks", icon: "check-circle", label: t("pocketPanel.todoList"), description: t("pocketPanel.todoHint"), keywords: t("pocketPanel.todoSearch") },
  { id: "focus", icon: "timer", label: t("pocketPanel.timer"), description: t("pocketPanel.timerHint"), keywords: t("pocketPanel.timerSearch") },
  { id: "library", icon: "archive", label: t("pocketPanel.transfer"), description: t("pocketPanel.transferHint"), keywords: t("pocketPanel.transferSearch") },
];

function emptyRuntimeState(t: Translate): CompanionRuntimeState {
  return {
    version: 3,
    updatedAt: 0,
    migratedFromLocalStorage: false,
    settings: {
      interactionModel: null,
      shareWorkContext: true,
      autonomyLevel: "balanced",
      autonomyPaused: false,
      personality: t("pocketPanel.personalityDefault"),
      quietHours: { enabled: false, start: "22:30", end: "08:00" },
      allowMovement: true,
      movementArea: "screen",
      allowProactiveSpeech: true,
    },
    todos: [],
    focusTimer: {
      phase: "focus",
      status: "idle",
      durations: { focus: 25 * 60, "short-break": 5 * 60, "long-break": 15 * 60 },
      longBreakEvery: 4,
      autoStartNextPhase: false,
      petReminderEnabled: true,
      durationSeconds: 25 * 60,
      remainingSeconds: 25 * 60,
      startedAt: null,
      endsAt: null,
      linkedTodoId: null,
      completedFocusSessions: 0,
    },
    library: [],
    memories: [],
    mind: { mood: "calm", lastDecision: null, decisionHistory: [], nextWakeAt: null },
  };
}

function formatTime(t: Translate, locale: string, value: number | null | undefined): string {
  return value ? new Date(value).toLocaleString(locale, { hour12: false }) : t("pocketPanel.notScheduled");
}

function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

const getPhaseLabels = (t: Translate): Record<CompanionFocusTimerPhase, string> => ({
  focus: t("pocketPanel.focus"),
  "short-break": t("pocketPanel.shortBreak"),
  "long-break": t("pocketPanel.longBreak"),
});

function modelValue(model: CompanionInteractionModel | null): string {
  return model ? JSON.stringify(model) : "";
}

function parseModelValue(value: string): CompanionInteractionModel | null {
  if (!value) return null;
  const parsed = JSON.parse(value) as Partial<CompanionInteractionModel>;
  return typeof parsed.provider === "string" && typeof parsed.modelId === "string"
    ? { provider: parsed.provider, modelId: parsed.modelId }
    : null;
}

export function CompanionPanel() {
  const { t, locale } = useI18n();
  const phaseLabels = getPhaseLabels(t);
  const quickAccess = useQuickAccess();
  const [tab, setTab] = useState<Tab>("home");
  const [jsonOpened, setJsonOpened] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const navigate = useCallback((next: Tab) => { setTab(next); if (next === "json") setJsonOpened(true); }, []);
  useEffect(() => window.piDesktop?.onMenuAction?.((action) => { if (action === "clipboard-history") navigate("clipboard"); }), [navigate]);
  useEffect(() => { if (new URLSearchParams(window.location.search).get("tool") === "clipboard") navigate("clipboard"); }, [navigate]);
  const [state, setState] = useState<CompanionRuntimeState>(() => emptyRuntimeState(t));
  const [models, setModels] = useState<ModelsData | null>(null);
  const [modelsError, setModelsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [runtimeError, setRuntimeError] = useState("");
  const runtimeLoadedRef = useRef(false);
  const mutationPendingRef = useRef(false);
  const [modelDraft, setModelDraft] = useState("");
  const [modelSaveStatus, setModelSaveStatus] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [personalityDraft, setPersonalityDraft] = useState("");
  const [personalityDirty, setPersonalityDirty] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const completedTimerEndRef = useRef<number | null>(null);
  const runtimeChannelRef = useRef<BroadcastChannel | null>(null);
  const stateRef = useRef(state);
  const { notifyCompletion } = useCompletionNotification();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target instanceof Element && event.target.closest(".pocket-markdown-editor, dialog[open]")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); navigate("home");
        requestAnimationFrame(() => searchRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  const transfer = useTransferStation(true);

  const applyState = useCallback((next: CompanionRuntimeState) => {
    if (next.updatedAt < stateRef.current.updatedAt) return false;
    runtimeLoadedRef.current = true;
    setRuntimeError("");
    stateRef.current = next;
    setState(next);
    return true;
  }, []);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const next = await fetchCompanionRuntimeState({ signal });
    if (applyState(next)) publishCompanionRuntimeState(runtimeChannelRef.current, next);
  }, [applyState]);

  useEffect(() => {
    const controller = new AbortController();
    let refreshPending = false;
    const refreshIfVisible = async () => {
      if (document.visibilityState === "hidden" || refreshPending) return;
      refreshPending = true;
      try {
        await refresh(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted) setRuntimeError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        refreshPending = false;
      }
    };
    const channel = createCompanionRuntimeChannel(applyState);
    runtimeChannelRef.current = channel;
    void refreshIfVisible();
    const pollTimer = window.setInterval(() => void refreshIfVisible(), COMPANION_RUNTIME_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      controller.abort();
      window.clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      if (runtimeChannelRef.current === channel) runtimeChannelRef.current = null;
      channel?.close();
    };
  }, [applyState, refresh]);

  useEffect(() => {
    if (tab !== "mind") return;
    const controller = new AbortController();
    void fetch("/api/models", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<ModelsData>;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setModels(data);
        setModelsError(data.modelError ?? "");
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setModelsError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [tab]);

  const mutate = useCallback(async (update: (current: CompanionRuntimeState) => CompanionRuntimeState) => {
    if (mutationPendingRef.current) return false;
    if (!runtimeLoadedRef.current) { setError(t("pocketPanel.notLoaded")); return false; }
    mutationPendingRef.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await saveCompanionRuntimeState(update(stateRef.current));
      if (applyState(next)) publishCompanionRuntimeState(runtimeChannelRef.current, next);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      mutationPendingRef.current = false;
      setBusy(false);
    }
  }, [applyState, t]);

  const savedModelValue = modelValue(state.settings.interactionModel);
  useEffect(() => {
    if (modelSaveStatus === "dirty" || modelSaveStatus === "saving") return;
    setModelDraft(savedModelValue);
  }, [modelSaveStatus, savedModelValue]);

  const saveModel = useCallback(async () => {
    let interactionModel: CompanionInteractionModel | null;
    try {
      interactionModel = parseModelValue(modelDraft);
    } catch {
      setError(t("pocketPanel.invalidModel"));
      return;
    }
    setModelSaveStatus("saving");
    const saved = await mutate((current) => ({
      ...current,
      settings: { ...current.settings, interactionModel },
    }));
    setModelSaveStatus(saved ? "saved" : "dirty");
  }, [modelDraft, mutate, t]);

  useEffect(() => {
    if (!personalityDirty) setPersonalityDraft(state.settings.personality);
  }, [personalityDirty, state.settings.personality]);

  const savePersonalityDraft = useCallback(async () => {
    if (!personalityDirty) return;
    const personality = personalityDraft;
    const saved = await mutate((current) => ({
      ...current,
      settings: { ...current.settings, personality },
    }));
    if (saved) setPersonalityDirty(false);
  }, [mutate, personalityDirty, personalityDraft]);

  useEffect(() => {
    if (state.focusTimer.status !== "running") return;
    const updateClock = () => setClock(Date.now());
    updateClock();
    const timer = setInterval(updateClock, 1_000);
    return () => clearInterval(timer);
  }, [state.focusTimer.status, state.focusTimer.endsAt]);

  useEffect(() => {
    const timer = state.focusTimer;
    if (timer.status !== "running" || timer.endsAt === null || timer.endsAt > clock) return;
    if (completedTimerEndRef.current === timer.endsAt) return;
    completedTimerEndRef.current = timer.endsAt;
    const completedPhase = timer.phase;
    const linkedTask = state.todos.find((item) => item.id === timer.linkedTodoId)?.text;
    void (async () => {
      try {
        const response = await fetch("/api/companion/focus-timer/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        const payload = await response.json().catch(() => null) as {
          completed?: boolean;
          state?: CompanionRuntimeState;
          error?: string;
        } | null;
        if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`);
        if (payload?.state) applyState(payload.state);
        if (payload?.completed) {
          void notifyCompletion(linkedTask || (completedPhase === "focus" ? t("pocketPanel.focusDone") : t("pocketPanel.breakDone")));
        }
      } catch (cause) {
        completedTimerEndRef.current = null;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
  }, [applyState, clock, notifyCompletion, state.focusTimer, state.todos, t]);

  const saveJsonResult = (result: { content: string; language: string; title: string }) => transfer.mutate("POST", { ...result, kind: "code" }, true);

  const addMemory = async () => {
    const text = memoryDraft.trim();
    if (busy || !text) return;
    const now = Date.now();
    const saved = await mutate((current) => ({
      ...current,
      memories: [{ id: `memory:${crypto.randomUUID()}`, text, source: "user", createdAt: now, updatedAt: now }, ...current.memories],
    }));
    if (saved) setMemoryDraft("");
  };

  const activeTasks = useMemo(() => state.todos.filter((item) => !item.completed), [state.todos]);
  const focusRemainingSeconds = getCompanionFocusRemainingSeconds(state.focusTimer, clock);
  const tabs: Array<{ id: Tab; icon: AliIconName; label: string }> = [
    { id: "home", icon: "home", label: t("pocketPanel.tools") },
    { id: "quick-access", icon: "folder-open", label: t("quickAccess.title") },
    { id: "json", icon: "code", label: "JSON" },
    { id: "clipboard", icon: "copy", label: t("pocketPanel.clipboard") },
    { id: "tasks", icon: "check-circle", label: t("pocketPanel.todos") },
    { id: "focus", icon: "timer", label: t("pocketPanel.focus") },
    { id: "library", icon: "archive", label: t("pocketPanel.transfer") },
    { id: "memory", icon: "brain", label: t("pocketPanel.memories") },
    { id: "mind", icon: "setting", label: t("pocketPanel.settings") },
  ];
  useEffect(() => {
    document.getElementById(`cabin-tab-${tab}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tab]);

  return (
    <main className={`${styles.panel} companion-panel-root`} aria-busy={busy || quickAccess.busy}>
      <div className={styles.workspace}>
      <header className={styles.topbar}>
        <div className={styles.brand}><Image className={styles.brandMark} src="/icons/icon-192.png" width={34} height={34} alt={brandText("Piora")} unoptimized /><span>{t("pocketPanel.title")}<small>{APP_DISPLAY_NAME.toUpperCase()} POCKET</small></span></div>
        <button className={styles.searchButton} type="button" onClick={() => { navigate("home"); requestAnimationFrame(() => searchRef.current?.focus()); }} aria-label={t("pocketPanel.search")}><AliIcon name="search" size={15} /><kbd>Ctrl K</kbd></button>
        <nav className={styles.tabs} role="tablist" aria-orientation="horizontal" aria-label={t("pocketPanel.navigation")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = tabs.findIndex((item) => item.id === tab);
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          navigate(tabs[next].id); document.getElementById(`cabin-tab-${tabs[next].id}`)?.focus();
        }}>
          {tabs.map(({ id, icon, label }) => <button type="button" role="tab" id={`cabin-tab-${id}`} title={label} aria-label={label} aria-controls="cabin-content" tabIndex={tab === id ? 0 : -1} key={id} aria-selected={tab === id} data-active={tab === id} onClick={() => navigate(id)}><AliIcon name={icon} size={18} /><span>{label}</span>{id === "tasks" && activeTasks.length > 0 ? <small>{activeTasks.length}</small> : null}</button>)}
        </nav>
      </header>
      {error || (runtimeError && tab !== "json") ? <div className={styles.error} role="alert"><span>{error || runtimeError}</span>{error ? <button type="button" onClick={() => setError("")} aria-label={t("pocketPanel.dismissError")}>×</button> : <button type="button" onClick={() => void refresh().catch((cause: unknown) => setRuntimeError(cause instanceof Error ? cause.message : String(cause)))}>{t("pocketPanel.retry")}</button>}</div> : null}
      <section id="cabin-content" className={styles.content} data-tool={tab} role="tabpanel" aria-labelledby={`cabin-tab-${tab}`}>
        {tab === "home" ? <div className={styles.home}>
          <div className={styles.welcome}><h1>{t("pocketPanel.tagline")}</h1><p>{t("pocketPanel.find")}</p></div>
          <CompanionToolLauncher tools={[{ id: "quick-access", icon: "folder-open", label: t("quickAccess.title"), description: t("quickAccess.description"), keywords: t("pocketPanel.quickSearch") }, ...getTools(t)]} searchRef={searchRef} onOpen={(id) => navigate(id as Tab)} quickAccess={quickAccess} />
          <button type="button" className={styles.todayStrip} onClick={() => navigate(state.focusTimer.status === "running" ? "focus" : "tasks")}><span className={styles.statusDot} /><span>{state.focusTimer.status === "running" ? t("pocketPanel.focusing", { time: formatCountdown(focusRemainingSeconds) }) : activeTasks.length ? t("pocketPanel.today", { count: activeTasks.length }) : t("pocketPanel.noTasks")}</span><AliIcon name="chevron-right" size={16} /></button>
        </div> : null}
        {tab === "quick-access" ? <QuickAccess controller={quickAccess} /> : null}
        {jsonOpened ? <div className={styles.jsonPane} hidden={tab !== "json"}><JsonWorkbench busy={transfer.pending} library={transfer.items} onSaveResult={saveJsonResult} /></div> : null}
        <div hidden={tab !== "tasks"}>
          <CompanionTodoList todos={state.todos} busy={busy} onChange={(update) => mutate((current) => ({ ...current, todos: update(current.todos) }))} />
        </div>

        {tab === "focus" ? <>
          <div className={styles.pageHeading}><div><h1>{t("pocketPanel.focus")}</h1><p>{t("pocketPanel.takeBreak")}</p></div></div>
          <article className={styles.timerCard}>
            <div className={styles.phaseTabs}>{(["focus", "short-break", "long-break"] as const).map((phase) => <button key={phase} data-active={state.focusTimer.phase === phase} disabled={state.focusTimer.status === "running"} onClick={() => void mutate((current) => ({ ...current, focusTimer: selectCompanionFocusPhase(current.focusTimer, phase) }))}>{phaseLabels[phase]}</button>)}</div>
            <span className={styles.timerLabel}>{phaseLabels[state.focusTimer.phase]}</span>
            <strong className={styles.timerValue}>{formatCountdown(focusRemainingSeconds)}</strong>
            <small>{t("pocketPanel.progress", { count: state.focusTimer.completedFocusSessions, interval: state.focusTimer.longBreakEvery })}</small>
            <label className={styles.timerTask}>{t("pocketPanel.linkTodo")}<select value={state.focusTimer.linkedTodoId ?? ""} onChange={(event) => void mutate((current) => ({ ...current, focusTimer: { ...current.focusTimer, linkedTodoId: event.target.value || null } }))}><option value="">{t("pocketPanel.noTodo")}</option>{activeTasks.map((task) => <option key={task.id} value={task.id}>{task.text}</option>)}</select></label>
            <div className={styles.timerActions}>
              {state.focusTimer.status === "running"
                ? <button className={styles.primary} onClick={() => void mutate((current) => ({ ...current, focusTimer: pauseCompanionFocusTimer(current.focusTimer) }))}>{t("pocketPanel.pause")}</button>
                : <button className={styles.primary} onClick={() => void mutate((current) => ({ ...current, focusTimer: startCompanionFocusTimer(current.focusTimer) }))}>{state.focusTimer.status === "paused" ? t("pocketPanel.resume") : t("pocketPanel.start")}</button>}
              <button onClick={() => void mutate((current) => ({ ...current, focusTimer: resetCompanionFocusTimer(current.focusTimer) }))}>{t("pocketPanel.reset")}</button>
            </div>
            <details className={styles.timerSettings} aria-label={t("pocketPanel.timerSettings")}>
              <summary>{t("pocketPanel.reminderSettings")}</summary>
              <div className={styles.timerSettingsGrid}>
                {(["focus", "short-break", "long-break"] as const).map((phase) => <label key={phase}>
                  <span>{phaseLabels[phase]}</span>
                  <span className={styles.numberInput}><input type="number" min="1" max="240" step="1" value={Math.round(state.focusTimer.durations[phase] / 60)} disabled={state.focusTimer.status === "running" && state.focusTimer.phase === phase} onChange={(event) => { const minutes = Number(event.target.value); if (!Number.isFinite(minutes)) return; void mutate((current) => ({ ...current, focusTimer: updateCompanionFocusDuration(current.focusTimer, phase, minutes * 60) })); }} /><small>{t("pocketPanel.minutes")}</small></span>
                </label>)}
                <label>
                  <span>{t("pocketPanel.interval")}</span>
                  <span className={styles.numberInput}><input type="number" min="1" max="12" step="1" value={state.focusTimer.longBreakEvery} onChange={(event) => { const value = Number(event.target.value); if (!Number.isFinite(value)) return; void mutate((current) => ({ ...current, focusTimer: { ...current.focusTimer, longBreakEvery: Math.max(1, Math.min(12, Math.round(value))) } })); }} /><small>{t("pocketPanel.rounds")}</small></span>
                </label>
              </div>
              <label className={styles.toggle}><input type="checkbox" checked={state.focusTimer.autoStartNextPhase} onChange={() => void mutate((current) => ({ ...current, focusTimer: { ...current.focusTimer, autoStartNextPhase: !current.focusTimer.autoStartNextPhase } }))} />{t("pocketPanel.autoStart")}</label>
              <label className={styles.toggle}><input type="checkbox" checked={state.focusTimer.petReminderEnabled} onChange={() => void mutate((current) => ({ ...current, focusTimer: { ...current.focusTimer, petReminderEnabled: !current.focusTimer.petReminderEnabled } }))} />{t("pocketPanel.petReminder")}</label>
            </details>
          </article>
        </> : null}

        <div className={styles.libraryPane} hidden={tab !== "library"}><CompanionTransferStation {...transfer} /></div>
        <div hidden={tab !== "clipboard"} inert={tab !== "clipboard"}><ClipboardWorkbench visible={tab === "clipboard"} onSave={async (entry) => { await transfer.write("POST", { title: entry.title, content: entry.content, ...(entry.kind === "image" ? { kind: "image" } : { language: "markdown" }) }); }} /></div>

        {tab === "memory" ? <>
          <div className={styles.pageHeading}><div><h1>{t("pocketPanel.memories")}</h1><p>{t("pocketPanel.memoryTitle")}</p></div></div>
          <p className={styles.hint}>{t("pocketPanel.memoryHint")}</p>
          <div className={styles.composer}><input value={memoryDraft} onChange={(event) => setMemoryDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void addMemory(); }} placeholder={t("pocketPanel.memoryExample")} /><button type="button" disabled={busy || !memoryDraft.trim()} onClick={() => void addMemory()}>{t("pocketPanel.remember")}</button></div>
          <div className={styles.list}>{state.memories.map((item) => <article className={styles.row} key={item.id}><div><b>{item.text}</b><small>{formatTime(t, locale, item.updatedAt)}</small></div><button className={styles.danger} onClick={() => void mutate((current) => ({ ...current, memories: current.memories.filter((memory) => memory.id !== item.id) }))}>{t("pocketPanel.forget")}</button></article>)}</div>
          {!state.memories.length ? <div className={styles.empty}><AliIcon name="brain" size={32} /><b>{t("pocketPanel.emptyMemory")}</b><p>{t("pocketPanel.emptyMemoryHint")}</p></div> : null}
        </> : null}

        {tab === "mind" ? <div className={styles.settings}>
          <div className={styles.pageHeading}><div><h1>{t("pocketPanel.settings")}</h1><p>{t("pocketPanel.settingsHint")}</p></div></div>
          <label>
            {t("pocketPanel.model")}
            <div className={styles.modelSaveRow}>
              <select
                value={modelDraft}
                disabled={busy}
                onChange={(event) => {
                  setModelDraft(event.target.value);
                  setModelSaveStatus(event.target.value === savedModelValue ? "idle" : "dirty");
                }}
              >
                <option value="">{t("pocketPanel.selectModel")}</option>
                {(() => {
                  let selected: CompanionInteractionModel | null = null;
                  try { selected = parseModelValue(modelDraft); } catch { /* invalid drafts are reported when saved */ }
                  return selected && !models?.modelList.some((model) => model.provider === selected?.provider && model.id === selected?.modelId)
                    ? <option value={modelDraft}>{modelProviderDisplayName(selected, models?.modelList)} · {selected.modelId}{t("pocketPanel.unavailable")}</option>
                    : null;
                })()}
                {models?.modelList.map((model) => <option key={`${model.provider}:${model.id}`} value={JSON.stringify({ provider: model.provider, modelId: model.id })}>{modelProviderDisplayName(model)} · {model.name || model.id}</option>)}
              </select>
              <button
                type="button"
                className={styles.primary}
                disabled={busy || modelSaveStatus !== "dirty" || modelDraft === savedModelValue}
                onClick={() => void saveModel()}
              >
                {modelSaveStatus === "saving" ? t("pocketPanel.saving") : t("pocketPanel.saveModel")}
              </button>
            </div>
            {modelsError ? <small className={styles.modelError} role="alert">{t("pocketPanel.modelsError", { error: modelsError })}</small> : null}
            <small className={styles.saveStatus} role="status" aria-live="polite">
              {modelSaveStatus === "saved" ? t("pocketPanel.modelSaved") : modelSaveStatus === "dirty" ? t("pocketPanel.changed") : t("pocketPanel.changeHint")}
            </small>
          </label>
          <label>{t("pocketPanel.autonomy")}<select aria-label={t("pocketPanel.autonomy")} value={state.settings.autonomyLevel} onChange={(event) => void mutate((current) => ({ ...current, settings: { ...current.settings, autonomyLevel: event.target.value as "quiet" | "balanced" | "active" } }))}><option value="quiet">{t("pocketPanel.quiet")}</option><option value="balanced">{t("pocketPanel.balanced")}</option><option value="active">{t("pocketPanel.active")}</option></select></label>
          <label>{t("pocketPanel.personality")}<textarea aria-label={t("pocketPanel.personality")} value={personalityDraft} onChange={(event) => { setPersonalityDraft(event.target.value); setPersonalityDirty(true); }} onBlur={() => void savePersonalityDraft()} /></label>
          <label className={styles.toggle}><input type="checkbox" checked={!state.settings.autonomyPaused} onChange={() => void mutate((current) => ({ ...current, settings: { ...current.settings, autonomyPaused: !current.settings.autonomyPaused } }))} />{t("pocketPanel.observe")}</label>
          <label className={styles.toggle}><input type="checkbox" checked={state.settings.shareWorkContext} onChange={() => void mutate((current) => ({ ...current, settings: { ...current.settings, shareWorkContext: !current.settings.shareWorkContext } }))} />{t("pocketPanel.context")}</label>
          <label className={styles.toggle}><input type="checkbox" checked={state.settings.allowProactiveSpeech} onChange={() => void mutate((current) => ({ ...current, settings: { ...current.settings, allowProactiveSpeech: !current.settings.allowProactiveSpeech } }))} />{t("pocketPanel.speak")}</label>
          <label className={styles.toggle}><input type="checkbox" checked={state.settings.allowMovement} onChange={() => void mutate((current) => ({ ...current, settings: { ...current.settings, allowMovement: !current.settings.allowMovement } }))} />{t("pocketPanel.wander")}</label>
          <p className={styles.hint}>{t("pocketPanel.wanderHint")}</p>
          <label>{t("pocketPanel.area")}<select aria-label={t("pocketPanel.area")} value={state.settings.movementArea} onChange={(event) => void mutate((current) => ({ ...current, settings: { ...current.settings, movementArea: event.target.value === "bottom-right" ? "bottom-right" : "screen" } }))}><option value="screen">{t("pocketPanel.fullScreen")}</option><option value="bottom-right">{t("pocketPanel.bottomRight")}</option></select></label>
          <p className={styles.hint}>{t("pocketPanel.areaHint")}</p>
          <label className={styles.toggle}><input type="checkbox" checked={state.settings.quietHours.enabled} onChange={() => void mutate((current) => ({ ...current, settings: { ...current.settings, quietHours: { ...current.settings.quietHours, enabled: !current.settings.quietHours.enabled } } }))} />{t("pocketPanel.quietHours")}</label>
          {state.settings.quietHours.enabled ? <div className={styles.quietHours}><label>{t("pocketPanel.start")}<input type="time" value={state.settings.quietHours.start} onChange={(event) => void mutate((current) => ({ ...current, settings: { ...current.settings, quietHours: { ...current.settings.quietHours, start: event.target.value } } }))} /></label><span>{t("pocketPanel.to")}</span><label>{t("pocketPanel.end")}<input type="time" value={state.settings.quietHours.end} onChange={(event) => void mutate((current) => ({ ...current, settings: { ...current.settings, quietHours: { ...current.settings.quietHours, end: event.target.value } } }))} /></label></div> : null}
          <article className={styles.card}><b>{t("pocketPanel.privacy")}</b><p>{t("pocketPanel.privacyHint")}</p></article>
          <CompanionStorageSettings scope="library" compact />
          <CompanionStorageSettings scope="json" compact />
          <details className={styles.disclosure}><summary>{t("pocketPanel.otherStorage")}</summary><CompanionStorageSettings compact /></details>
        </div> : null}
      </section>
      </div>
    </main>
  );
}
