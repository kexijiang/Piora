"use client";

import { useI18n } from "@/hooks/useI18n";
import { useChatColumnFill } from "@/hooks/useChatColumnFill";
import { useLiveOutputAutoScrollPreference } from "@/hooks/useLiveOutputAutoScrollPreference";
import { runningSendCopy, runningSendHelpKey, runningSendModes, type RunningSendMode, useRunningSendMode } from "@/hooks/useRunningSendMode";
import { AnswerLinkSettings } from "../AnswerLinkSettings";
import { ReplySuggestionsSettings } from "../ReplySuggestionsSettings";
import { RunningStatusSettings } from "../RunningStatusSettings";
import { ToolApprovalSettings } from "../ToolApprovalSettings";
import { InputPredictionSettings } from "./InputPredictionSettings";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "./SettingsPrimitives";
import primitiveStyles from "./SettingsPrimitives.module.css";

interface Props {
  modelCwd?: string;
  focusedItemId?: string;
  notificationEnabled: boolean;
  notificationCapability: "desktop" | "browser" | "unsupported";
  onNotificationToggle: () => void | Promise<void>;
  onOpenModelRuntime?: () => void;
}

export function ConversationSettingsPage({
  modelCwd,
  notificationEnabled,
  notificationCapability,
  onNotificationToggle,
  onOpenModelRuntime,
}: Props) {
  const { t } = useI18n();
  const { fill, setFill } = useChatColumnFill();
  const {
    mode: runningSendMode,
    setMode: setRunningSendMode,
    preserveBackground: interruptPreserveBackground,
    setPreserveBackground: setInterruptPreserveBackground,
  } = useRunningSendMode();
  const { enabled: autoScrollEnabled, setEnabled: setAutoScrollEnabled } = useLiveOutputAutoScrollPreference();

  return (
    <SettingsPage
      title={t("settings.conversation")}
    >
      <SettingsSection title={t("settings.section.interaction")}>
        <SettingsRow
          title={t("settings.chatColumnMargins")}
          description={t("settings.chatColumnMarginsDescription")}
          settingsId="conversation.chatColumnMargins"
          descriptionId="chat-column-margins-desc"
        >
          <SettingsSwitch
            checked={!fill}
            label={t("settings.chatColumnMargins")}
            describedBy="chat-column-margins-desc"
            onToggle={() => setFill(!fill)}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.liveOutputAutoScroll")}
          settingsId="conversation.autoScroll"
        >
          <SettingsSwitch
            checked={autoScrollEnabled}
            label={t("settings.liveOutputAutoScroll")}
            onToggle={() => setAutoScrollEnabled(!autoScrollEnabled)}
          />
        </SettingsRow>

        <SettingsRow
          title={t("taskControls.notifications")}
          description={
            notificationCapability === "unsupported"
              ? t("taskControls.notificationsUnsupported")
              : undefined
          }
          settingsId="conversation.notifications"
          descriptionId="conversation-notifications-desc"
        >
          <SettingsSwitch
            checked={notificationEnabled}
            disabled={notificationCapability === "unsupported"}
            label={t("taskControls.notifications")}
            describedBy={notificationCapability === "unsupported" ? "conversation-notifications-desc" : undefined}
            onToggle={() => void onNotificationToggle()}
          />
        </SettingsRow>

        <SettingsRow
          title={t("settings.runningSendMode")}
          description={t(runningSendHelpKey(runningSendMode, interruptPreserveBackground))}
          settingsId="conversation.runningSendMode"
          titleId="running-send-mode-label"
          descriptionId="running-send-mode-desc"
        >
          <select
            className={primitiveStyles.select}
            value={runningSendMode}
            aria-labelledby="running-send-mode-label"
            aria-describedby="running-send-mode-desc"
            title={t("settings.runningSendModeHelp")}
            onChange={event => setRunningSendMode(event.target.value as RunningSendMode)}
          >
            {runningSendModes.map(mode => <option key={mode} value={mode}>{t(runningSendCopy[mode].label)}</option>)}
          </select>
        </SettingsRow>

        <SettingsRow
          title={t("settings.interruptPreserveBackground")}
          description={t("settings.interruptPreserveBackgroundHelp")}
          settingsId="conversation.interruptPreserveBackground"
          descriptionId="interrupt-preserve-background-desc"
        >
          <SettingsSwitch
            checked={interruptPreserveBackground}
            label={t("settings.interruptPreserveBackground")}
            describedBy="interrupt-preserve-background-desc"
            onToggle={() => setInterruptPreserveBackground(!interruptPreserveBackground)}
          />
        </SettingsRow>

        <AnswerLinkSettings inline />
      </SettingsSection>

      <SettingsSection title={t("settings.section.assistance")}>
        <InputPredictionSettings key={modelCwd} cwd={modelCwd} />
        <ReplySuggestionsSettings cwd={modelCwd} compact />
        <RunningStatusSettings cwd={modelCwd} compact />
      </SettingsSection>

      <SettingsSection title={t("settings.section.execution")}>
        <ToolApprovalSettings inline />
        {onOpenModelRuntime && (
          <SettingsRow
            title={t("settings.tab.modelRuntime")}
            description={t("settings.page.modelRuntimeDescription")}
            settingsId="conversation.modelRuntimeLink"
          >
            <button
              type="button"
              className={primitiveStyles.button}
              onClick={onOpenModelRuntime}
            >
              {t("settings.page.models")}
            </button>
          </SettingsRow>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}
