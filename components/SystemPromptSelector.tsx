"use client";

import { createPortal } from "react-dom";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { useI18n } from "@/hooks/useI18n";
import { systemPromptDefaultForProject, systemPromptProjectKey } from "@/lib/system-prompt-types";
import type {
  SessionSystemPromptBinding,
  SystemPromptSelection,
} from "@/lib/system-prompt-types";
import { getSystemPromptCatalog, getServerSystemPromptCatalog, subscribeSystemPromptCatalog } from "@/lib/system-prompt-client";
import { AliIcon } from "./AliIcon";
import styles from "./SystemPromptSelector.module.css";

interface Props {
  selection: SystemPromptSelection;
  binding?: SessionSystemPromptBinding | null;
  sessionId?: string;
  projectRoot?: string | null;
  disabled?: boolean;
  onChange: (selection: SystemPromptSelection) => void | Promise<void>;
}

interface PopupPosition {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  maxHeight: number;
}

const DEFAULT_VALUE = "__default__";
const SNAPSHOT_VALUE = "__snapshot__";

export function SystemPromptSelector({ selection, binding, sessionId, projectRoot, disabled = false, onChange }: Props) {
  const { t } = useI18n();
  const popupId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const catalog = useSyncExternalStore(subscribeSystemPromptCatalog, getSystemPromptCatalog, getServerSystemPromptCatalog);
  const loading = catalog === null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [previewId, setPreviewId] = useState(DEFAULT_VALUE);
  const [position, setPosition] = useState<PopupPosition | null>(null);
  const [savedPrompt, setSavedPrompt] = useState<{ key: string; text: string | null } | null>(null);

  useEffect(() => {
    if (catalog?.selectorVisible === false) setOpen(false);
  }, [catalog?.selectorVisible]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportMargin = 8;
    const availableWidth = Math.max(240, window.innerWidth - viewportMargin * 2);
    const width = Math.min(420, Math.max(330, rect.width), availableWidth);
    const left = Math.min(
      Math.max(viewportMargin, rect.left),
      Math.max(viewportMargin, window.innerWidth - width - viewportMargin),
    );
    const spaceBelow = window.innerHeight - rect.bottom - viewportMargin;
    const spaceAbove = rect.top - viewportMargin;
    const useAbove = spaceBelow < 260 && spaceAbove > spaceBelow;
    const availableHeight = useAbove ? spaceAbove - 6 : spaceBelow - 6;
    setPosition({
      left,
      ...(useAbove
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
      width,
      maxHeight: Math.max(120, Math.min(520, availableHeight)),
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    updatePosition();
    const reposition = () => updatePosition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !position) return;
    searchRef.current?.focus();
  }, [open, position]);

  const defaultId = catalog ? systemPromptDefaultForProject(catalog, projectRoot) ?? null : null;
  const defaultTemplate = catalog?.templates.find((template) => template.id === defaultId);
  const defaultName = defaultTemplate?.name ?? t("system.piDefault");
  const projectDefault = projectRoot && catalog?.projectDefaults?.[systemPromptProjectKey(projectRoot)];
  const defaultSubtitle = defaultTemplate
    ? [t(projectDefault ? "system.projectDefaults" : "system.defaultPreset"), t(defaultTemplate.applyMode === "append" ? "system.applyMode.badgeAppend" : "system.applyMode.badgeReplace")].join(" · ")
    : t("system.defaultPreset");
  // A saved default is a snapshot. A later project/global change only
  // affects the first row, never the checkmark of an existing conversation.
  const selectedId = selection.mode === "template" ? selection.templateId
    : binding?.source === "default" ? binding.templateId : defaultId;
  const selectedTemplate = catalog?.templates.find(template => template.id === selectedId);
  const selectedName = binding && binding.templateId === selectedId ? binding.templateName ?? t("system.piDefault")
    : selectedTemplate?.name ?? (selectedId ? t("system.snapshot") : t("system.piDefault"));
  const defaultRowSelected = selectedId === defaultId;
  const selectedValue = defaultRowSelected ? DEFAULT_VALUE : selectedId ?? SNAPSHOT_VALUE;
  const label = selection.mode === "template" ? selectedName
    : !defaultRowSelected ? t("system.previousDefaultOption", { name: selectedName })
    : defaultTemplate ? t("system.defaultOption", { name: selectedName }) : defaultName;
  const unavailableSnapshot = !defaultRowSelected && !selectedTemplate;
  const snapshotKey = sessionId && binding?.promptDeferred ? sessionId + ":" + binding.revision : null;
  const bindingRevision = binding?.revision;
  useEffect(() => {
    if (!open || !unavailableSnapshot || !snapshotKey || !sessionId || savedPrompt?.key === snapshotKey) return;
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/sessions/" + encodeURIComponent(sessionId) + "/system-prompt", {
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const body = await response.json() as { binding?: SessionSystemPromptBinding };
        if (!request.signal.aborted) setSavedPrompt({ key: snapshotKey, text: body.binding?.revision === bindingRevision ? body.binding?.prompt ?? null : null });
      } catch {
        if (!request.signal.aborted) setSavedPrompt({ key: snapshotKey, text: null });
      }
    })();
    return () => request.abort();
  }, [bindingRevision, open, savedPrompt?.key, sessionId, snapshotKey, unavailableSnapshot]);
  const snapshotPrompt = snapshotKey && savedPrompt?.key === snapshotKey ? savedPrompt.text : binding?.prompt;
  const snapshotDisplay = selectedId === null ? t("system.piDefaultDescription") : snapshotPrompt || (snapshotKey
    ? t(savedPrompt?.key === snapshotKey ? "system.snapshotLoadFailed" : "system.snapshotLoading")
    : t("system.emptyTemplate"));
  const isDisabled = disabled || loading;
  const matches = (name: string, prompt: string) => `${name} ${prompt}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const templates = catalog?.templates.filter(template => template.id !== defaultTemplate?.id && matches(template.name, template.prompt)) ?? [];
  const showDefault = matches(defaultName, [defaultSubtitle, defaultTemplate?.prompt ?? ""].join(" "));
  const previewTemplate = catalog?.templates.find(template => template.id === previewId);
  const previewName = previewId === DEFAULT_VALUE ? defaultName : previewTemplate?.name ?? selectedName;
  const previewText = previewId === DEFAULT_VALUE ? defaultTemplate?.prompt || t("system.piDefaultDescription") : previewTemplate?.prompt || snapshotDisplay;

  const select = (next: SystemPromptSelection) => {
    setOpen(false);
    void onChange(next);
    triggerRef.current?.focus();
  };

  if (!catalog || !catalog.selectorVisible) return null;

  const popupStyle: CSSProperties | undefined = position ? {
    left: position.left,
    top: position.top,
    bottom: position.bottom,
    width: position.width,
    maxHeight: position.maxHeight,
  } : undefined;

  const popup = open && position && typeof document !== "undefined" ? createPortal(
    <div
      ref={popupRef}
      className={styles.popup}
      style={popupStyle}
    >
      <div className={styles.popupHeader}>
        <span>
          <strong>{t("system.selectorTitle")}</strong>
          <small>{t("system.selectorSubtitle")}</small>
        </span>
        <button type="button" aria-label={t("chat.close")} onClick={() => setOpen(false)}>
          <AliIcon name="close" size={14} />
        </button>
      </div>
      <label className={styles.search}>
        <AliIcon name="search" size={14} />
        <input ref={searchRef} type="search" value={query} placeholder={t("system.searchTemplates")} aria-label={t("system.searchTemplates")}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key !== "ArrowDown") return;
            event.preventDefault(); popupRef.current?.querySelector<HTMLElement>('[role="option"]')?.focus();
          }} />
      </label>
      <div
        id={popupId}
        className={styles.optionList}
        role="listbox"
        aria-label={t("system.selectTemplate")}
        onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const options = Array.from(popupRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
          if (!options.length) return;
          event.preventDefault();
          const currentIndex = Math.max(0, options.indexOf(document.activeElement as HTMLElement));
          const nextIndex = event.key === "Home"
            ? 0
            : event.key === "End"
              ? options.length - 1
              : event.key === "ArrowDown"
                ? (currentIndex + 1) % options.length
                : (currentIndex - 1 + options.length) % options.length;
          options[nextIndex]?.focus();
        }}
      >
        {showDefault ? <button
          type="button"
          role="option"
          aria-selected={defaultRowSelected}
          onClick={() => select({ mode: "default" })}
          onFocus={() => setPreviewId(DEFAULT_VALUE)} onMouseEnter={() => setPreviewId(DEFAULT_VALUE)}
        >
          <span className={styles.optionIcon}><AliIcon name="setting" size={15} /></span>
          <span className={styles.optionCopy}>
            <strong>{defaultName}</strong>
            <small>{defaultSubtitle}</small>
          </span>
          {defaultRowSelected ? <AliIcon name="check" size={15} /> : null}
        </button> : null}
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            role="option"
            aria-selected={selectedValue === template.id}
            onClick={() => select({ mode: "template", templateId: template.id })}
            onFocus={() => setPreviewId(template.id)} onMouseEnter={() => setPreviewId(template.id)}
          >
            <span className={styles.optionIcon}><AliIcon name="file" size={15} /></span>
            <span className={styles.optionCopy}>
              <strong>{template.name}</strong>
              <small>[{t(template.applyMode === "append" ? "system.applyMode.badgeAppend" : "system.applyMode.badgeReplace")}] {template.prompt.replace(/\s+/g, " ").slice(0, 120) || t("system.emptyTemplate")}</small>
            </span>
            {selectedValue === template.id ? <AliIcon name="check" size={15} /> : null}
          </button>
        ))}
        {unavailableSnapshot && matches(selectedName, snapshotPrompt ?? "") ? (
          <button type="button" role="option" aria-selected="true" onClick={() => setOpen(false)}
            onFocus={() => setPreviewId(selectedValue)} onMouseEnter={() => setPreviewId(selectedValue)}>
            <span className={styles.optionIcon}><AliIcon name="archive" size={15} /></span>
            <span className={styles.optionCopy}>
              <strong>{selectedName}</strong>
              <small>{snapshotDisplay}</small>
            </span>
            <AliIcon name="check" size={15} />
          </button>
        ) : null}
        {!showDefault && templates.length === 0 && !(unavailableSnapshot && matches(selectedName, snapshotPrompt ?? "")) ? <p className={styles.empty}>{t("system.noMatchingTemplates")}</p> : null}
      </div>
      <details className={styles.preview}>
        <summary>{t("system.previewTemplate")}</summary>
        <strong>{previewName}</strong>
        <pre>{previewText}</pre>
      </details>
    </div>,
    document.body,
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.control}
        title={t("system.selectorDescription")}
        disabled={isDisabled}
        aria-label={t("system.selectTemplate")}
        aria-haspopup="listbox"
        aria-controls={open ? popupId : undefined}
        aria-expanded={open}
        onClick={() => { setQuery(""); setPreviewId(selectedValue); setOpen((current) => !current); }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setQuery("");
          setPreviewId(selectedValue);
          setOpen(true);
        }}
      >
        <AliIcon name="file" size={13} />
        <span className={styles.prefix}>{t("system.promptShort")}</span><span aria-hidden="true">·</span>
        <span className={styles.visualLabel}>{label}</span>
        <span className={styles.caret} data-open={open || undefined}>
          <AliIcon name="chevron-right" size={11} />
        </span>
      </button>
      {popup}
    </>
  );
}
