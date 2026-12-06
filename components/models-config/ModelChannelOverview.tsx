"use client";

import { useId, type ReactNode } from "react";
import { AliIcon } from "../AliIcon";
import styles from "../ModelsExperience.module.css";
import { SettingsRow } from "../settings/SettingsPrimitives";
import controls from "../settings/SettingsPrimitives.module.css";

export function ModelChannelOverview({ heading, status, actions, defaultLabel, placeholder, defaultId, models, disabled, onSelectModel }: {
  heading: ReactNode;
  status?: string;
  actions?: ReactNode;
  defaultLabel: string;
  placeholder: string;
  defaultId?: string;
  models: readonly { id: string; name?: string; enabled: boolean }[];
  disabled: boolean;
  onSelectModel: (id: string) => void;
}) {
  const selectId = useId();
  const choices = models.filter((model) => model.enabled);
  const selected = choices.find((model) => model.id === defaultId);

  return (
    <>
      <header className={styles.channelHeading}>
        {heading}
        {status && <span className={styles.channelStatus}><AliIcon name="check-circle" size={16} strokeWidth={1.7} />{status}</span>}
        {actions && <div className={styles.channelActions}>{actions}</div>}
      </header>
      <div className={styles.channelDefault}>
        <SettingsRow title={<label htmlFor={selectId}>{defaultLabel}</label>}>
          <select id={selectId} className={controls.select} value={selected?.id ?? ""} disabled={disabled || !choices.length}
            onChange={(event) => onSelectModel(event.target.value)}>
            <option value="" disabled>{placeholder}</option>
            {choices.map((model) => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
          </select>
        </SettingsRow>
      </div>
    </>
  );
}
