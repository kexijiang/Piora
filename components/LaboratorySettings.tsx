"use client";

import { useId } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useLaboratorySettings } from "@/hooks/useLaboratorySettings";
import { useSideChatSettings } from "@/hooks/useSideChatSettings";
import { SettingsPage, SettingsRow, SettingsSection, SettingsSwitch } from "./settings/SettingsPrimitives";
import primitiveStyles from "./settings/SettingsPrimitives.module.css";
import { SubagentSettings } from "./SubagentSettings";
import { SSHPreferences } from "./workspace/ssh-v2/SSHPreferences";

export function LaboratorySettings({ cwd }: { cwd?: string }) {
  const { t } = useI18n();
  const settings = useLaboratorySettings();
  const sideChat = useSideChatSettings();
  const descriptionId = useId();
  const sideChatDescriptionId = useId();
  const turnFlowDescriptionId = useId();
  const previewDescriptionId = useId();
  const sshDescriptionId = useId();
  const designDescriptionId = useId();
  const intelligentUiDescriptionId = useId();

  return (
    <SettingsPage title={t("laboratory.title")}>
      <p className={primitiveStyles.rowDescription} style={{ margin: "0 2px" }}>{t("laboratory.description")}</p>
      <SettingsSection title={t("settings.section.experimentalFeatures")}>
        <SettingsRow
          title={t("laboratory.planGoal")}
          description={t("laboratory.planGoalDescription")}
          settingsId="laboratory.planGoal"
          descriptionId={descriptionId}
        >
          <SettingsSwitch
            checked={settings.planGoalEnabled}
            label={t("laboratory.planGoal")}
            describedBy={descriptionId}
            busy={settings.saving}
            testId="laboratory-plan-goal-toggle"
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setPlanGoalEnabled(!settings.planGoalEnabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title={t("laboratory.turnFlow")}
          description={t("laboratory.turnFlowDescription")}
          settingsId="laboratory.turnFlow"
          descriptionId={turnFlowDescriptionId}
        >
          <SettingsSwitch
            checked={settings.turnFlowEnabled}
            label={t("laboratory.turnFlow")}
            describedBy={turnFlowDescriptionId}
            busy={settings.saving}
            testId="laboratory-turn-flow-toggle"
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setTurnFlowEnabled(!settings.turnFlowEnabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title={t("browserPreview.setting")}
          description={t("browserPreview.settingDescription")}
          settingsId="laboratory.browserPreview"
          descriptionId={previewDescriptionId}
        >
          <SettingsSwitch
            checked={settings.browserPreviewEnabled}
            label={t("browserPreview.setting")}
            describedBy={previewDescriptionId}
            busy={settings.saving}
            testId="laboratory-browser-preview-toggle"
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setBrowserPreviewEnabled(!settings.browserPreviewEnabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title={t("ssh.lab")}
          description={t("ssh.labDescription")}
          settingsId="laboratory.sshWorkbench"
          descriptionId={sshDescriptionId}
        >
          <SettingsSwitch
            checked={settings.sshWorkbenchEnabled}
            label={t("ssh.lab")}
            describedBy={sshDescriptionId}
            busy={settings.saving}
            testId="laboratory-ssh-workbench-toggle"
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setSSHWorkbenchEnabled(!settings.sshWorkbenchEnabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title={t("workspace.design")}
          description={t("laboratory.designToHarmonyDescription")}
          settingsId="laboratory.designToHarmony"
          descriptionId={designDescriptionId}
        >
          <SettingsSwitch
            checked={settings.designToHarmonyEnabled}
            label={t("workspace.design")}
            describedBy={designDescriptionId}
            busy={settings.saving}
            testId="laboratory-design-to-harmony-toggle"
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setDesignToHarmonyEnabled(!settings.designToHarmonyEnabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title={t("laboratory.sideChat")}
          description={t("laboratory.sideChatDescription")}
          settingsId="laboratory.sideChat"
          descriptionId={sideChatDescriptionId}
        >
          <SettingsSwitch
            checked={sideChat.enabled}
            label={t("laboratory.sideChat")}
            describedBy={sideChatDescriptionId}
            busy={sideChat.saving}
            testId="laboratory-side-chat-toggle"
            disabled={sideChat.loading || sideChat.saving}
            onToggle={() => { void sideChat.setEnabled(!sideChat.enabled); }}
          />
        </SettingsRow>
        <SettingsRow
          title="Intelligent UI"
          description={t("intelligentUi.settingDescription")}
          settingsId="laboratory.intelligentUi"
          descriptionId={intelligentUiDescriptionId}
        >
          <SettingsSwitch
            checked={settings.intelligentUiEnabled}
            label="Intelligent UI"
            describedBy={intelligentUiDescriptionId}
            busy={settings.saving}
            disabled={settings.loading || settings.saving}
            onToggle={() => { void settings.setIntelligentUiEnabled(!settings.intelligentUiEnabled); }}
          />
        </SettingsRow>
      </SettingsSection>

      {settings.sshWorkbenchEnabled && <SettingsSection title={t("ssh.lab")}>
        <SSHPreferences />
      </SettingsSection>}

      <SettingsSection title={t("settings.section.subagent")}>
        <SubagentSettings cwd={cwd} />
      </SettingsSection>

      {settings.error ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className={primitiveStyles.statusError}>{t("laboratory.error")} {settings.error}</span>
          <button type="button" className={primitiveStyles.button} onClick={() => { void settings.refresh(); }}>
            {t("workflow.refresh")}
          </button>
        </div>
      ) : null}
      {sideChat.error ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className={primitiveStyles.statusError}>{t("laboratory.sideChatError")} {sideChat.error}</span>
          <button type="button" className={primitiveStyles.button} onClick={() => { void sideChat.refresh(); }}>
            {t("workflow.refresh")}
          </button>
        </div>
      ) : null}
    </SettingsPage>
  );
}
