"use client";
import { APP_DISPLAY_NAME } from "@/lib/branding";
import { APP_BRAND } from "@/lib/branding";

import { useId, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SessionProjectGroup } from "@/lib/session-project-groups";
import { AliIcon } from "../AliIcon";
import styles from "../SessionSidebar.module.css";

interface Props {
  onOpenConversationSearch?: () => void;
  primaryActionRef: RefObject<HTMLButtonElement | null>;
  onOpenSettings?: () => void;
  activityView: boolean;
  activityShortcut?: string;
  onToggleActivity: () => void;
  selectedCwd: string | null;
  selectedCwdProp?: string | null;
  projectGroups: SessionProjectGroup[];
  handleNewSessionInProject: (cwd: string) => void;
  onRequestNewSession?: () => void;
  handleDefaultCwd: () => Promise<void>;
}

export function SidebarNavigation(props: Props) {
  const { t } = useI18n();
  const activityDescriptionId = useId();
  const activityLabel = t("commands.activityView");
  const activityActionLabel = props.activityView ? t("activity.returnToChats") : activityLabel;
  const { onOpenConversationSearch, primaryActionRef, onOpenSettings, selectedCwd, selectedCwdProp, projectGroups, handleNewSessionInProject, onRequestNewSession, handleDefaultCwd } = props;
  return <>
      <div className={styles.brandRow}>
        <button type="button" className={styles.brandButton} aria-label={t("sidebar.appMenu")}>
          {APP_BRAND.id === "piora" && <span className={styles.brandMark} aria-hidden="true" />}
          <span>{APP_DISPLAY_NAME}</span>
        </button>
        <div className={styles.brandActions}>
          <button
            type="button"
            className={styles.iconButton}
            onClick={() => onOpenSettings?.()}
            title={t("sidebar.settings")}
            aria-label={t("sidebar.settings")}
          >
            <AliIcon name="setting" size={15} />
          </button>
          <button
            type="button"
            className={`${styles.iconButton} ${styles.activityButton}`}
            aria-label={activityLabel}
            aria-describedby={props.activityView ? activityDescriptionId : undefined}
            aria-pressed={props.activityView}
            title={props.activityShortcut ? `${activityActionLabel} (${props.activityShortcut})` : activityActionLabel}
            onClick={() => props.onToggleActivity()}
          >
            <AliIcon name="list-filter" size={17} />
          </button>
          {props.activityView && <span id={activityDescriptionId} className="sr-only">{activityActionLabel}</span>}
          {onOpenConversationSearch && (
            <button
              type="button"
              className={styles.iconButton}
              onClick={onOpenConversationSearch}
              title={t("sidebar.searchChats")}
              aria-label={t("sidebar.searchChats")}
            >
              <AliIcon name="search" size={16} />
            </button>
          )}
        </div>
      </div>

      <nav className={styles.primaryNav} aria-label={t("sidebar.primaryNavigation")}>
        <button
          ref={primaryActionRef}
          type="button"
          className={styles.navButton}
          onClick={() => {
            if (onRequestNewSession) {
              onRequestNewSession();
              return;
            }
            const cwd = selectedCwd ?? selectedCwdProp ?? projectGroups[0]?.preferredCwd;
            if (cwd) handleNewSessionInProject(cwd);
            else void handleDefaultCwd();
          }}
        >
          <AliIcon name="compose" size={16} />
          <span>{t("sidebar.newChat")}</span>
        </button>
      </nav>
  </>;
}
