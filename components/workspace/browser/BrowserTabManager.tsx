"use client";

import { useEffect, useRef, useState } from "react";
import type { DesktopBrowserAction, DesktopBrowserState } from "@/components/sidebar/sidebar-types";
import { AliIcon } from "@/components/AliIcon";
import { useI18n } from "@/hooks/useI18n";
import styles from "./BrowserTabManager.module.css";

const views = ["browser.tabsCurrent", "browser.tabsAll", "browser.tabsRecent"] as const;

export function BrowserTabManager({ state, act, dismiss }: {
  state: DesktopBrowserState;
  act: (action: DesktopBrowserAction) => Promise<boolean>;
  dismiss: () => void;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<typeof views[number]>("browser.tabsCurrent");
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { close.current?.focus(); }, []);
  const overview = state.tabOverview;
  if (!overview) return null;
  const { sessionId } = state;
  const recent = view === "browser.tabsRecent";
  const rows = recent ? overview.recent : state.tabs;
  const perform = async (action: DesktopBrowserAction, exit = false) => {
    if (busy) return;
    setBusy(true);
    setConfirm(undefined);
    try { if (await act(action) && exit) dismiss(); }
    finally { setBusy(false); }
  };
  return <section className={styles.manager} role="dialog" aria-label={t("browser.manageTabs")}
    onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); dismiss(); } }}>
    <div className={styles.heading}>
      <div><strong>{t("browser.manageTabs")}</strong>
        <p>{t("browser.tabSummary", { total: state.tabCount ?? state.tabs.length, live: overview.residentCount, limit: overview.residentLimit })}</p>
      </div>
      <button ref={close} type="button" aria-label={t("browser.tabsDone")} onClick={dismiss}><AliIcon name="close" size={16} /></button>
    </div>
    <div className={styles.views}>
      {views.map(key => <button key={key} type="button" aria-pressed={view === key}
        onClick={() => { setView(key); setConfirm(undefined); }}>{t(key)}</button>)}
    </div>
    <div className={styles.body}>
      {view === "browser.tabsAll" ? <>
        <p>{t("browser.tabsSafe")}</p>
        {overview.groups.map(group => {
          const label = group.sessionId === sessionId ? t("browser.tabsCurrent") :
            group.sessionId === "__piora_browser_manual__" ? t("browser.tabsManual") : group.label || group.sessionId.slice(0, 12);
          return <div className={styles.group} key={group.sessionId}>
            <div className={styles.title}><strong>{label}</strong>
              <p>{t("browser.tabsGroup", { total: group.total, sleeping: group.sleeping })}</p>
            </div>
            {confirm === group.sessionId && group.idle > 0 ? <>
              <button type="button" onClick={() => setConfirm(undefined)}>{t("browser.tabsCancel")}</button>
              <button type="button" className={styles.danger} disabled={busy}
                onClick={() => void perform({ action: "close_idle_tabs", sessionId: group.sessionId })}>
                {t("browser.tabsConfirm", { count: group.idle })}</button>
            </> : <>
              <button type="button" disabled={busy || !group.sleepable}
                onClick={() => void perform({ action: "sleep_tabs", sessionId: group.sessionId })}>{t("browser.tabsSleep")}</button>
              {group.idle > 0 && <button type="button" disabled={busy}
                onClick={() => setConfirm(group.sessionId)}>{t("browser.closeIdleTabs")}</button>}
            </>}
          </div>;
        })}
      </> : <>
        {!rows.length && <p>{t("browser.tabsEmpty")}</p>}
        {rows.map(tab => {
          const label = tab.title || (tab.url === "about:blank" ? t("browser.newTab") : tab.url);
          const pin = t(tab.pinned ? "browser.tabUnpin" : "browser.tabPin");
          return <div key={tab.id} className={styles.row} data-selected={tab.id === state.activeTabId}>
            <button className={styles.title} type="button" title={tab.url} disabled={busy}
              onClick={() => void perform({ action: recent ? "reopen_tab" : "switch_tab", tabId: tab.id, sessionId }, true)}>
              <strong>{label}</strong><span>{tab.unloaded ? t("browser.tabSleeping") : tab.url}</span>
            </button>
            {recent ? <button type="button" disabled={busy}
              onClick={() => void perform({ action: "reopen_tab", tabId: tab.id, sessionId }, true)}>{t("browser.tabReopen")}</button> :
              <button type="button" disabled={busy} title={pin} aria-label={pin} aria-pressed={!!tab.pinned}
                onClick={() => void perform({ action: "pin_tab", sessionId, tabId: tab.id, pinned: !tab.pinned })}>
                <AliIcon name="pushpin" size={15} /></button>}
          </div>;
        })}
        {recent && rows.length > 0 && <button type="button" disabled={busy}
          onClick={() => void perform({ action: "clear_recent", sessionId })}>{t("browser.tabsClear")}</button>}
      </>}
    </div>
  </section>;
}
