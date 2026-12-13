"use client";
import { APP_DISPLAY_NAME } from "@/lib/branding";
import { APP_BRAND } from "@/lib/branding";

import type { Dispatch, RefObject, SetStateAction } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getProjectLabel, type SessionProjectGroup } from "@/lib/session-project-groups";
import { AliIcon } from "../AliIcon";
import { StudioButton } from "../studio/entrance";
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
  pinnedProjectGroups: SessionProjectGroup[];
  projectAliases: Record<string, string>;
  setSelectedCwd: Dispatch<SetStateAction<string | null>>;
  setCollapsedProjectKeys: Dispatch<SetStateAction<Set<string>>>;
  handleNewSessionInProject: (cwd: string) => void;
  onRequestNewSession?: () => void;
  handleDefaultCwd: () => Promise<void>;
  togglePinnedProject: (root: string) => void;
}

export function SidebarNavigation(props: Props) {
  const { t } = useI18n();
  const activityLabel = t("commands.activityView");
  const activityActionLabel = props.activityView ? t("activity.returnToChats") : activityLabel;
  const { onOpenConversationSearch, primaryActionRef, onOpenSettings, selectedCwd, selectedCwdProp, projectGroups, pinnedProjectGroups, projectAliases, setSelectedCwd, setCollapsedProjectKeys, handleNewSessionInProject, onRequestNewSession, handleDefaultCwd, togglePinnedProject } = props;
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
            aria-description={props.activityView ? activityActionLabel : undefined}
            aria-pressed={props.activityView}
            title={props.activityShortcut ? `${activityActionLabel} (${props.activityShortcut})` : activityActionLabel}
            onClick={() => props.onToggleActivity()}
          >
            <AliIcon name="list-filter" size={17} />
          </button>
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
        <StudioButton className={styles.navButton} groups={projectGroups} />
      </nav>

      {pinnedProjectGroups.length > 0 && (
        <div hidden={props.activityView}>
          <div className={styles.sectionLabel}>{t("sidebar.pinned")}</div>
          <div className={styles.pinnedList}>
            {pinnedProjectGroups.map((group) => (
              <div className={styles.pinnedRow} key={group.projectRoot}>
                <button
                  type="button"
                  className={styles.pinnedMain}
                  title={group.projectRoot}
                  onClick={() => {
                    setSelectedCwd(group.preferredCwd);
                    setCollapsedProjectKeys((previous) => {
                      const next = new Set(previous);
                      next.delete(group.key);
                      return next;
                    });
                  }}
                >
                  <AliIcon name="folder" size={15} />
                  <span className={styles.ellipsis}>{projectAliases[group.projectRoot] ?? getProjectLabel(group.projectRoot)}</span>
                </button>
                <button
                  type="button"
                  className={`${styles.rowAction} ${styles.pinnedUnpin}`}
                  onClick={() => togglePinnedProject(group.projectRoot)}
                  title={t("sidebar.unpinProject")}
                  aria-label={t("sidebar.unpinProject")}
                >
                  <AliIcon name="pushpin" size={13} style={{ color: "var(--accent)" }} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
  </>;
}
