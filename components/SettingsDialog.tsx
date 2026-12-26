"use client";
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { filterSettingsSearchItems, normalizeSettingsKey, SETTINGS_GROUPS, type SettingsKey } from "@/lib/settings-search";
import { AliIcon } from "./AliIcon";
import { BrowserSettings } from "./BrowserSettings";
import { LaboratorySettings } from "./LaboratorySettings";
import { NetworkProxySettings } from "./NetworkProxySettings";
import { ConversationSettingsPage } from "./settings/ConversationSettingsPage";
import { CapabilityCenter } from "./settings/CapabilityCenter";
import { DataSettingsPage } from "./settings/DataSettingsPage";
import { GeneralSettingsPage } from "./settings/GeneralSettingsPage";
import { PromptsSettingsPage } from "./settings/PromptsSettingsPage";
import styles from "./SettingsDialog.module.css";

interface Props {
  open: boolean;
  onClose: () => void;
  activeKey: SettingsKey;
  focusedItemId?: string;
  onActiveKeyChange: (key: SettingsKey, focusedItemId?: string) => void;
  onOpenOnboarding?: () => void;
  modelCwd?: string;
  sections?: Partial<Record<SettingsKey, ReactNode>>;
  conversation: {
    sessionId?: string;
    systemPrompt: string | null;
    onSystemPromptSaved: () => void;
    notificationEnabled: boolean;
    notificationCapability: "desktop" | "browser" | "unsupported";
    onNotificationToggle: () => void | Promise<void>;
  };
  desktop: {
    available: boolean;
  };
}

export type { SettingsKey } from "@/lib/settings-search";

interface SettingsEntry {
  key: SettingsKey;
  labelKey: string;
  icon: ReactNode;
}

function entryInGroup(entry: SettingsEntry, group: typeof SETTINGS_GROUPS[number]): boolean {
  return group.pages.some((page) => page.key === entry.key);
}

const SETTINGS_NAV_DEFAULT_WIDTH = 252;
const SETTINGS_NAV_MAX_WIDTH = 400;
const SETTINGS_CONTENT_MIN_WIDTH = 520;

function getSettingsNavigationMaxWidth() {
  return typeof window === "undefined" ? SETTINGS_NAV_MAX_WIDTH : window.innerWidth - SETTINGS_CONTENT_MIN_WIDTH;
}

function SettingsWorkspace({ showDirectory, navigation, children }: {
  showDirectory: boolean;
  navigation: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const navigationId = useId();
  const navigationRef = useRef<HTMLElement>(null);
  const widthRef = useRef(SETTINGS_NAV_DEFAULT_WIDTH);
  const getCurrentWidth = useCallback(() => navigationRef.current?.getBoundingClientRect().width ?? widthRef.current, []);
  const resizeLabel = t("layout.resizeSidebar");
  const resizer = useResizablePanel({
    ariaLabel: resizeLabel,
    cssVariable: "--settings-nav-width",
    defaultWidth: SETTINGS_NAV_DEFAULT_WIDTH,
    followDefaultWidth: true,
    getCurrentWidth,
    getMaxWidth: getSettingsNavigationMaxWidth,
    growthDirection: "right",
    maxWidth: SETTINGS_NAV_MAX_WIDTH,
    minWidth: 192,
    storageKey: "pi-settings-sidebar-width",
    widthRef,
  });

  return (
    <div ref={resizer.panelRef} className={styles.workspace} data-directory={showDirectory}>
      <nav ref={navigationRef} id={navigationId} className={`${styles.navigation} settings-navigation`} aria-label={t("settings.navigation")}>
        {navigation}
      </nav>
      <div
        {...resizer.separatorProps}
        aria-controls={navigationId}
        className={`panel-resize-handle ${styles.navResizeHandle}${resizer.isResizing ? " is-resizing" : ""}`}
        title={`${resizeLabel}. ${t("layout.resizeHint")}`}
      />
      {children}
    </div>
  );
}

export function SettingsDialog({
  open,
  onClose,
  activeKey: requestedKey,
  focusedItemId,
  onActiveKeyChange,
  onOpenOnboarding,
  modelCwd,
  sections = {},
  conversation,
  desktop,
}: Props) {
  const { t } = useI18n();
  const normalizedKey = normalizeSettingsKey(requestedKey);
  const activeKey = normalizedKey === "data" && !desktop.available ? "general" : normalizedKey;
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const navSearchRef = useRef<HTMLInputElement>(null);
  const directoryId = useId();
  const [showDirectory, setShowDirectory] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [targetItem, setTargetItem] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focusedItemId) setTargetItem({ id: focusedItemId });
    else if (requestedKey === "modelRuntime") setTargetItem({ id: "models.fallback" });
    else setTargetItem(null);
  }, [focusedItemId, open, requestedKey]);
  useEffect(() => {
    if (!open || searchQuery || !targetItem || targetItem.id === activeKey || targetItem.id.startsWith("browser.page.")) return;
    const root = dialogRef.current;
    if (!root) return;
    let cleanupHighlight: (() => void) | undefined;
    const locate = () => {
      const target = [...root.querySelectorAll<HTMLElement>("[data-settings-id]")]
        .find((element) => element.dataset.settingsId === targetItem.id);
      if (!target) return false;
      const hiddenPanel = target.closest<HTMLElement>('[role="tabpanel"][hidden]');
      if (hiddenPanel) {
        const tab = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          .find(element => element.getAttribute("aria-controls") === hiddenPanel.id);
        tab?.click();
        return false;
      }
      for (let ancestor: HTMLElement | null = target; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
      }
      target.scrollIntoView({ block: "center", behavior: "instant" });
      const oldTabIndex = target.getAttribute("tabindex");
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.dataset.settingsHighlighted = "true";
      cleanupHighlight = () => {
        delete target.dataset.settingsHighlighted;
        if (oldTabIndex === null) target.removeAttribute("tabindex");
        else target.setAttribute("tabindex", oldTabIndex);
      };
      return true;
    };
    const observer = new MutationObserver(() => { if (locate()) observer.disconnect(); });
    if (!locate()) observer.observe(root, { childList: true, attributes: true, attributeFilter: ["hidden"], subtree: true });
    const timeout = window.setTimeout(() => { observer.disconnect(); cleanupHighlight?.(); }, 8_000);
    return () => { observer.disconnect(); window.clearTimeout(timeout); cleanupHighlight?.(); };
  }, [activeKey, open, searchQuery, targetItem]);
  const deferredSearchQuery = useDeferredValue(searchQuery);
  useFocusTrap(dialogRef, open, { onEscape: onClose });

  const detailEntries = useMemo<SettingsEntry[]>(() => SETTINGS_GROUPS.flatMap((group) => group.pages.map((page) => ({
    key: page.key,
    labelKey: page.labelKey,
    icon: <AliIcon name={page.icon} data-settings-icon={page.icon} size={18} strokeWidth={1.7} />,
  }))), []);

  const availableEntries = useMemo(() => detailEntries.filter((entry) => entry.key === "data" || entry.key === "browser" ? desktop.available : (
    ["general", "network", "conversation", "prompts", "laboratory", "capabilities"].includes(entry.key)
    || sections[entry.key] !== undefined
  )), [desktop.available, detailEntries, sections]);

  useEffect(() => {
    if (!open) {
      setSearchQuery("");
      setShowDirectory(false);
    }
  }, [open]);

  const normalizedSearch = deferredSearchQuery.trim().toLocaleLowerCase();
  const searchItems = useMemo(() => filterSettingsSearchItems(normalizedSearch, t, { hasProject: Boolean(modelCwd), hasDesktop: desktop.available, limit: 100 })
    .filter((item) => availableEntries.some((entry) => entry.key === item.section)),
  [availableEntries, desktop.available, modelCwd, normalizedSearch, t]);
  if (!open || typeof document === "undefined") return null;

  const activeEntry = availableEntries.find((entry) => entry.key === activeKey) ?? availableEntries[0] ?? detailEntries[0]!;
  const searching = searchQuery.trim().length > 0;
  const sectionContent = searching ? undefined : sections[activeKey];
  const embedded = Boolean(sectionContent) && activeKey !== "shell" && activeKey !== "archived";
  const selectEntry = (entry: SettingsEntry) => {
    setTargetItem(null);
    setSearchQuery("");
    setShowDirectory(false);
    onActiveKeyChange(entry.key);
    if (showDirectory) requestAnimationFrame(() => contentRef.current?.focus({ preventScroll: true }));
  };

  return createPortal(
    <div
      className={`${styles.backdrop} settings-backdrop${desktop.available ? ` ${styles.desktopBackdrop}` : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={t("sidebar.settings")}
    >
      <div ref={dialogRef} className={`${styles.dialog} settings-dialog`}>
        <SettingsWorkspace showDirectory={showDirectory} navigation={<>
            <div className={styles.navHeader}>
            <button
              className={styles.backButton}
              type="button"
              onClick={onClose}
              title={t("settings.back")}
              aria-label={t("settings.back")}
            >
              <AliIcon name="arrowleft" size={17} strokeWidth={1.7} />
              <span className={styles.backLabel}>{t("settings.back")}</span>
            </button>
            <button type="button" className={styles.directoryButton} aria-controls={directoryId}
              aria-label={t("settings.directory")} title={t("settings.directory")}
              aria-expanded={showDirectory} onClick={() => { setSearchQuery(""); setShowDirectory((value) => !value); }}>
              <AliIcon name="layers" size={16} strokeWidth={1.7} />
              <span>{t("settings.directory")}</span>
            </button>
            <label className={styles.navSearch}>
              <AliIcon name="search" size={16} strokeWidth={1.7} />
              <input ref={navSearchRef} value={searchQuery} onChange={(event) => { setSearchQuery(event.target.value); setShowDirectory(false); }} placeholder={t("settings.searchPlaceholder")} aria-label={t("settings.searchPlaceholder")} />
            </label>
            </div>
            <div className={styles.desktopGroups} id={directoryId}>
            {SETTINGS_GROUPS.map((group) => {
              const entries = availableEntries.filter((entry) => entryInGroup(entry, group));
              if (entries.length === 0) return null;
              return <div className={styles.navGroup} key={group.labelKey}>
                <div className={styles.navGroupLabel}>{t(group.labelKey)}</div>
                <div className={styles.navGroupItems}>{entries.map((entry) => (
                  <button
                    className={styles.navItem}
                    type="button"
                    key={entry.key}
                    data-testid={`settings-${entry.key}`}
                    aria-current={activeEntry.key === entry.key ? "page" : undefined}
                    onClick={() => selectEntry(entry)}
                  >
                    <span className={styles.navIcon}>{entry.icon}</span>
                    <span>{t(entry.labelKey)}</span>
                  </button>
                ))}</div>
              </div>;
            })}
            </div>
        </>}>

          <main ref={contentRef} tabIndex={-1} className={`${styles.content} settings-content`} data-settings-page={searching ? "search" : activeEntry.key}>
            <div key={searching ? "search" : activeEntry.key} className={`${styles.contentBody}${embedded ? ` ${styles.contentBodyEmbedded}` : ""}`}>
            <div className={`${styles.contentCanvas} settings-embedded-section`} data-embedded={embedded}>
            <div className={styles.tabPanel}>
            {searching ? (
              <>
                <div className={styles.contentHeading}>
                  <h2>{t("settings.searchTitle")}</h2>
                </div>
                <div className={`${styles.navSearch} ${styles.contentSearch}`}>
                  <AliIcon name="search" size={18} strokeWidth={1.7} />
                  <input value={searchQuery} onChange={(event) => {
                    const query = event.target.value;
                    setSearchQuery(query);
                    if (!query.trim()) navSearchRef.current?.focus();
                  }} aria-label={t("settings.searchTitle")} />
                  <button type="button" className={styles.clearSearch} aria-label={t("settings.searchClear")} onClick={() => {
                    setSearchQuery("");
                    navSearchRef.current?.focus();
                  }}>
                    <AliIcon name="close" size={16} strokeWidth={1.7} />
                  </button>
                </div>
                {searchItems.length > 0 ? <section className={styles.searchResults} aria-label={t("settings.searchResults")}>
                  {searchItems.map((entry) => {
                    const section = availableEntries.find((candidate) => candidate.key === entry.section);
                    const group = section && SETTINGS_GROUPS.find((candidate) => entryInGroup(section, candidate));
                    return (
                      <button className={styles.settingRow} type="button" key={entry.id} onClick={() => { setSearchQuery(""); setTargetItem({ id: entry.id }); onActiveKeyChange(entry.section, entry.id); }}>
                        <span className={styles.rowIcon}>{section?.icon}</span>
                        <span className={styles.rowCopy}>
                          <span className={styles.rowTitle}>{t(entry.labelKey)}</span>
                          {section && group && <span className={styles.rowDescription}>{t(group.labelKey)} / {t(section.labelKey)}</span>}
                        </span>
                        <AliIcon name="chevron-right" size={16} strokeWidth={1.7} />
                      </button>
                    );
                  })}
                </section> : <div className={styles.searchEmpty} role="status">{t("settings.searchEmpty")}</div>}
              </>
            ) : <>
              {activeEntry.key === "browser" ? <BrowserSettings requestedPage={targetItem?.id} /> : activeEntry.key === "general" ? (
                <GeneralSettingsPage desktop={desktop.available} onOpenOnboarding={onOpenOnboarding} />
              ) : activeKey === "laboratory" ? <LaboratorySettings cwd={modelCwd} /> : activeKey === "data" ? (
                <DataSettingsPage open={open} desktopAvailable={desktop.available} />
              ) : activeKey === "network" ? (
                <div data-settings-id="general.proxy"><NetworkProxySettings /></div>
              ) : activeKey === "capabilities" ? (
                <CapabilityCenter key={modelCwd ?? ""} cwd={modelCwd} sessionId={conversation.sessionId}
                  onManage={key => onActiveKeyChange(key)} />
              ) : activeKey === "conversation" ? (
                <ConversationSettingsPage
                  modelCwd={modelCwd}
                  focusedItemId={targetItem?.id}
                  notificationEnabled={conversation.notificationEnabled}
                  notificationCapability={conversation.notificationCapability}
                  onNotificationToggle={conversation.onNotificationToggle}
                  onOpenModelRuntime={sections.models !== undefined ? () => {
                    setSearchQuery("");
                    setTargetItem({ id: "models.fallback" });
                    onActiveKeyChange("models", "models.fallback");
                  } : undefined}
                />
              ) : activeKey === "prompts" ? (
                <PromptsSettingsPage
                  open={open}
                  modelCwd={modelCwd}
                  sessionId={conversation.sessionId}
                  systemPrompt={conversation.systemPrompt}
                  onSystemPromptSaved={conversation.onSystemPromptSaved}
                />
              ) : sectionContent ? (
              sectionContent
              ) : (
              <div className={styles.contentHeading}>
                <h2>{t(activeEntry.labelKey)}</h2>
              </div>
              )}
            </>}
            </div>
            </div>
            </div>
          </main>
        </SettingsWorkspace>
      </div>
    </div>,
    document.body,
  );
}
