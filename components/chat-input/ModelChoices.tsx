"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { ModelProviderIcon } from "../ModelProviderIcon";
import type { ModelOption } from "./shared";

const PROVIDER_PREFERENCE_KEY = "piora:model-picker-provider-expansion:v1";
const MODEL_ROW_SELECTOR = 'button[role="menuitem"], button[role="menuitemradio"]';

// Only strip a gateway envelope on a raw ID. Preserve explicit display names
// and model family/version suffixes that distinguish neighboring deployments.
function choiceLabel(option: ModelOption) {
  if (option.name && option.name !== option.modelId) return option.name;
  return option.modelId.replace(/^maas-(.+)-codeagent$/i, "$1");
}

function readProviderExpansion(): Map<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PROVIDER_PREFERENCE_KEY) ?? "null");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      return new Map(Object.entries(saved).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
    }
  } catch { /* Keep the picker usable without browser storage. */ }
  return new Map();
}

export interface ModelProviderGroup {
  provider: string;
  options: ModelOption[];
}

interface ModelChoicesProps {
  groups: ModelProviderGroup[];
  model?: Pick<ModelOption, "provider" | "modelId"> | null;
  showFilter: boolean;
  filter: string;
  onFilterChange: (filter: string) => void;
  onSelectModel: (provider: string, modelId: string, isActive: boolean, fromKeyboard: boolean) => void;
}

export function ModelChoices({ groups, model, showFilter, filter, onFilterChange, onSelectModel }: ModelChoicesProps) {
  const { t } = useI18n();
  const [providerExpansion, setProviderExpansion] = useState(readProviderExpansion);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const isFiltering = Boolean(filter.trim());

  function setExpanded(provider: string, expanded: boolean) {
    const next = new Map(providerExpansion).set(provider, expanded);
    setProviderExpansion(next);
    try { localStorage.setItem(PROVIDER_PREFERENCE_KEY, JSON.stringify(Object.fromEntries(next))); }
    catch { /* Expansion still works for the open picker. */ }
  }

  function navigateModels(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(MODEL_ROW_SELECTOR));
    const index = rows.findIndex(row => row === event.target);
    if (index < 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    rows[(index + step + rows.length) % rows.length].focus();
  }

  return <>
    {showFilter ? (
      <div className="model-settings-search">
        <AliIcon name="search" size={13} />
        <input
          value={filter}
          onChange={event => onFilterChange(event.target.value)}
          onKeyDown={event => {
            if (event.key !== "ArrowDown" || event.altKey || event.ctrlKey || event.metaKey) return;
            const first = listRef.current?.querySelector<HTMLButtonElement>(MODEL_ROW_SELECTOR);
            if (!first) return;
            event.preventDefault();
            first.focus();
          }}
          placeholder={t("chat.filterModels")}
          aria-label={t("chat.filterModels")}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
    ) : null}
    <div ref={listRef} className="model-settings-list" onKeyDown={navigateModels}>
      {groups.length === 0 ? (
        <div className="model-settings-empty">{isFiltering ? t("chat.noMatchingModels") : t("chat.noModels")}</div>
      ) : groups.map(({ provider, options }, index) => {
        const providerName = options[0]?.providerName ?? provider;
        const expanded = isFiltering || (providerExpansion.get(provider) ?? false);
        const isCurrent = provider === model?.provider;
        const nameId = `${id}-provider-${index}`;
        const optionsId = `${nameId}-models`;
        return (
          <div key={provider}>
            {isFiltering ? (
              <div id={nameId} className="model-settings-provider" aria-current={isCurrent || undefined} title={providerName}>{providerName}</div>
            ) : (
              <button
                id={nameId}
                type="button"
                className="model-settings-provider model-settings-provider-toggle"
                role="menuitem"
                aria-current={isCurrent || undefined}
                aria-expanded={expanded}
                aria-controls={optionsId}
                title={providerName}
                onClick={() => setExpanded(provider, !expanded)}
                onKeyDown={event => {
                  if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
                  event.preventDefault();
                  const next = event.key === "ArrowRight";
                  if (next !== expanded) setExpanded(provider, next);
                }}
              >
                <AliIcon name={expanded ? "chevron-down" : "chevron-right"} size={13} />
                <span>{providerName}</span>
              </button>
            )}
            <div id={optionsId} className="model-settings-provider-models" role="group" aria-labelledby={nameId} hidden={!expanded}>
              {expanded && options.map((option) => {
                const isActive = isCurrent && option.modelId === model?.modelId;
                const label = choiceLabel(option);
                return (
                  <button
                    key={option.modelId}
                    type="button"
                    className={`model-settings-choice${isActive ? " is-active" : ""}`}
                    onClick={event => onSelectModel(option.provider, option.modelId, isActive, event.detail === 0)}
                    role="menuitemradio"
                    aria-checked={isActive}
                    title={option.modelId}
                  >
                    <ModelProviderIcon
                      className="model-settings-choice-icon"
                      provider={option.provider}
                      modelId={option.modelId}
                      modelName={option.name}
                      size={15}
                    />
                    <span className="model-settings-choice-label">{label}</span>
                    {isActive ? <AliIcon name="check" size={11} /> : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  </>;
}
