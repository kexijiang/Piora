"use client";

import React, { useCallback, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { ModelProviderIcon } from "../ModelProviderIcon";
import { ModelChoices, type ModelProviderGroup } from "./ModelChoices";
import {
  THINKING_LEVELS,
  THINKING_LEVEL_DESC_KEYS,
  THINKING_LEVEL_LABEL_KEYS,
  type ModelMenuSection,
  type ModelOption,
  type ThinkingLevel,
} from "./shared";

export interface ModelSettingsMenuProps {
  dropdownRef: React.RefObject<HTMLDivElement | null>;
  panelRef: React.RefObject<HTMLDivElement | null>;
  isMobile: boolean;
  isStreaming: boolean;
  isCompacting?: boolean;
  isAutoModelSelection?: boolean;
  model?: { provider: string; modelId: string } | null;
  currentName: string | null;
  modelOptions: ModelOption[];
  modelsByProvider: ModelProviderGroup[];
  showModelFilter: boolean;
  modelFilter: string;
  onModelFilterChange: (next: string) => void;
  dropdownOpen: boolean;
  menuSection: ModelMenuSection;
  onToggleDropdown: () => void;
  onCloseDropdown: () => void;
  onSelectSection: (section: ModelMenuSection) => void;
  onSelectModel: (provider: string, modelId: string, isActive: boolean) => void;
  activeThinkingLevel: ThinkingLevel;
  thinkingLevelLabel: string;
  availableThinkingLevels?: string[] | null;
  thinkingLevelMap?: Record<string, string | null> | null;
  onThinkingLevelChange?: (level: ThinkingLevel) => void;
  onCompact?: () => void;
  onAbortCompaction?: () => void;
}

export function ModelSettingsMenu({
  dropdownRef,
  panelRef,
  isMobile,
  isStreaming,
  isCompacting,
  isAutoModelSelection,
  model,
  currentName,
  modelOptions,
  modelsByProvider,
  showModelFilter,
  modelFilter,
  onModelFilterChange,
  dropdownOpen,
  menuSection,
  onToggleDropdown,
  onCloseDropdown,
  onSelectSection,
  onSelectModel,
  activeThinkingLevel,
  thinkingLevelLabel,
  availableThinkingLevels,
  thinkingLevelMap,
  onThinkingLevelChange,
  onCompact,
  onAbortCompaction,
}: ModelSettingsMenuProps) {
  const { t } = useI18n();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [dropdownRect, setDropdownRect] = React.useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    if (!dropdownOpen || !trigger) return;
    const measure = () => setDropdownRect(trigger.getBoundingClientRect());
    const observer = new ResizeObserver(measure);
    observer.observe(trigger);
    const workspace = trigger.closest(".workspace-main");
    if (workspace) observer.observe(workspace);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [dropdownOpen]);
  const focusOnOpen = useRef(false);
  const canChangeReasoning = Boolean(onThinkingLevelChange && !isAutoModelSelection);
  const section = canChangeReasoning && menuSection === "reasoning" ? "reasoning" : "models";
  const focusModelChoices = useCallback(() => {
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLInputElement>(".model-settings-search input")
      ?? panel?.querySelector<HTMLButtonElement>(".model-settings-list button");
    first?.focus();
  }, [panelRef]);

  useLayoutEffect(() => {
    if (!dropdownOpen || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    focusModelChoices();
  }, [dropdownOpen, focusModelChoices]);

  return (
    <div ref={dropdownRef} className="model-settings-control">
      <button
        ref={triggerRef}
        type="button"
        className={`model-settings-trigger${dropdownOpen ? " is-open" : ""}`}
        onClick={(event) => {
          focusOnOpen.current = !dropdownOpen && event.detail === 0;
          setDropdownRect(event.currentTarget.getBoundingClientRect());
          onToggleDropdown();
        }}
        disabled={isStreaming}
        aria-haspopup="menu"
        aria-expanded={dropdownOpen}
        aria-label={currentName ? t("chat.selectCurrentModel", { model: currentName }) : t("chat.selectModel")}
        title={dropdownOpen ? undefined : currentName ?? (modelOptions.length > 0 ? t("chat.selectModel") : t("chat.noModels"))}
      >
        <ModelProviderIcon
          provider={isAutoModelSelection ? undefined : model?.provider}
          modelId={isAutoModelSelection ? undefined : model?.modelId}
          modelName={currentName}
          size={14}
        />
        <span className="model-settings-trigger-label">
          {currentName ?? (modelOptions.length > 0 ? t("chat.selectModel") : t("chat.noModels"))}
        </span>
        {onThinkingLevelChange && !isAutoModelSelection ? (
          <span className="model-settings-trigger-reasoning">{thinkingLevelLabel}</span>
        ) : null}
      </button>
      {dropdownOpen && dropdownRect && (() => {
        const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
        const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
        const bottom = viewportHeight - dropdownRect.top + 7;
        const maxH = Math.max(160, Math.min(dropdownRect.top - 12, viewportHeight * 0.68));
        const desktopPanelWidth = Math.min(320, viewportWidth - 16);
        const desktopPanelLeft = Math.min(
          Math.max(8, dropdownRect.left),
          Math.max(8, viewportWidth - desktopPanelWidth - 8),
        );
        const panelPos: React.CSSProperties = isMobile
          ? { left: 8, right: 8, maxWidth: "calc(100vw - 16px)" }
          : { left: desktopPanelLeft, right: "auto", width: desktopPanelWidth };
        const selectableThinkingLevels = THINKING_LEVELS.filter((level) => (
          !availableThinkingLevels || level === "auto" || availableThinkingLevels.includes(level)
        ));

        const renderModelChoices = () => (
          <ModelChoices
            groups={modelsByProvider}
            model={isAutoModelSelection ? null : model}
            showFilter={showModelFilter}
            filter={modelFilter}
            onFilterChange={onModelFilterChange}
            onSelectModel={(provider, modelId, isActive, fromKeyboard) => {
              onSelectModel(provider, modelId, isActive);
              if (fromKeyboard) triggerRef.current?.focus();
            }}
          />
        );

        const renderReasoningChoices = () => (
          <div className="model-settings-list">
            {selectableThinkingLevels.map((level) => {
              const isActive = activeThinkingLevel === level;
              const mappedValue = level !== "auto" && thinkingLevelMap ? thinkingLevelMap[level] : undefined;
              return (
                <button
                  key={level}
                  type="button"
                  className={`model-settings-choice model-settings-reasoning-choice${isActive ? " is-active" : ""}`}
                  onClick={() => {
                    onCloseDropdown();
                    if (!isActive) onThinkingLevelChange?.(level);
                  }}
                  role="menuitemradio"
                  aria-checked={isActive}
                  title={t(THINKING_LEVEL_DESC_KEYS[level])}
                >
                  <span>{t(THINKING_LEVEL_LABEL_KEYS[level])}</span>
                  {mappedValue != null && mappedValue !== level ? <small>{mappedValue}</small> : null}
                  {isActive ? <AliIcon name="check" size={11} /> : null}
                </button>
              );
            })}
          </div>
        );

        return createPortal(
          <div
            ref={panelRef}
            className="model-settings-popover"
            style={{ position: "fixed", bottom, maxHeight: maxH, ...panelPos }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              onCloseDropdown();
              triggerRef.current?.focus();
            }}
          >
            <div className="model-settings-root">
              {canChangeReasoning && <div className="model-settings-tabs" role="group" aria-label={t("chat.selectModel")}>
                <button type="button" aria-pressed={section === "models"} onClick={() => onSelectSection("models")}>
                  {t("i18n.model")}
                </button>
                <button type="button" aria-pressed={section === "reasoning"} onClick={() => onSelectSection("reasoning")}>
                  {t("chat.reasoningEffort")}
                </button>
              </div>}
              <div className="model-settings-subview" role="menu" aria-label={section === "models" ? t("i18n.model") : t("chat.reasoningEffort")}>
                {section === "models" ? renderModelChoices() : renderReasoningChoices()}
              </div>
              {!isStreaming && onCompact ? (
                <div className="model-settings-footer">
                  {isCompacting ? (
                    <div className="model-settings-compaction" role="status" aria-live="polite">
                      <span className="model-settings-compaction-spinner" aria-hidden="true" />
                      <span className="model-settings-compaction-label">{t("chat.compacting")}</span>
                      <button
                        type="button"
                        className="model-settings-compaction-stop"
                        onClick={onAbortCompaction}
                        title={t("chat.stopCompaction")}
                        aria-label={t("chat.stopCompaction")}
                      >
                        <AliIcon name="stop" size={10} />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="model-settings-row"
                      onClick={() => {
                        onCloseDropdown();
                        onCompact();
                      }}
                      title={t("chat.compactContext")}
                    >
                      <span>{t("chat.compactContext")}</span>
                      <AliIcon name="shrink" size={12} />
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          </div>,
          document.body,
        );
      })()}
    </div>
  );
}
