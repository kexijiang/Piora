"use client";

import { useEffect, useId, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SessionInfo } from "@/lib/types";
import { ArchivedChatsSettings } from "../ArchivedChatsSettings";
import { TrashSettings } from "../TrashSettings";
import { SettingsPage, SettingsTabs } from "./SettingsPrimitives";

interface Props {
  initialTab?: "archived" | "trash";
  onChanged?: () => void;
  onSessionDeleted?: (session: SessionInfo, sessionIds?: string[]) => void;
}

export function ChatStorageSettingsPage({ initialTab = "archived", onChanged, onSessionDeleted }: Props) {
  const { t } = useI18n();
  const id = useId();
  const [tab, setTab] = useState<"archived" | "trash">(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  return (
    <SettingsPage title={t("settings.page.history")}>
        <SettingsTabs
          value={tab}
          label={t("settings.page.history")}
          options={[
            { value: "archived", label: t("archive.title"), id: `${id}-archived`, panelId: `${id}-panel` },
            { value: "trash", label: t("trash.title"), id: `${id}-trash`, panelId: `${id}-panel` },
          ]}
          onChange={setTab}
        />
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} data-settings-id={tab}>
        {tab === "trash" ? (
          <TrashSettings embedded onChanged={onChanged} />
        ) : (
          <ArchivedChatsSettings
            embedded
            onChanged={onChanged}
            onSessionDeleted={onSessionDeleted}
          />
        )}
      </div>
    </SettingsPage>
  );
}
