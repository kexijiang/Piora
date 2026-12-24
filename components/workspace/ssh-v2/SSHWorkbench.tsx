"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SSHSessionSummary } from "@/lib/ssh/types";
import { AliIcon } from "../../AliIcon";
import { SSHConnectionDialog } from "../SSHConnectionDialog";
import legacy from "../SSHPanel.module.css";
import { SSHFileDesk } from "./SSHFileDesk";
import { SSHOperations } from "./SSHOperations";
import { SSHTerminalPane } from "./SSHTerminalPane";
import { useSSHTabs } from "./useSSHTabs";
import { workbenchCopy } from "./workbench-copy";
import styles from "./SSHWorkbench.module.css";

type Tool = "files" | "operations";

function tabLabel(item: SSHSessionSummary, sessions: SSHSessionSummary[]) {
  const name = item.hostName || `${item.host}:${item.port}`;
  const sameName = sessions.filter(s => (s.hostName || `${s.host}:${s.port}`) === name);
  return sameName.length > 1 ? `${name} · ${sameName.indexOf(item) + 1}` : name;
}

function SessionFiles({ scope, item, dirty }: {
  scope: string; item: SSHSessionSummary; dirty: RefObject<Set<string>>;
}) {
  const onDirtyChange = useCallback((changed: boolean) => {
    if (changed) dirty.current.add(item.id);
    else dirty.current.delete(item.id);
  }, [item.id, dirty]);
  return <SSHFileDesk scope={scope} session={item} onDirtyChange={onDirtyChange} />;
}

/** Scope changes discard open editors, subscriptions and pending UI actions together. */
export function SSHWorkbench({ agentSessionId }: { agentSessionId?: string | null }) {
  const scope = agentSessionId || "manual";
  return <Workbench key={scope} scope={scope} />;
}

function Workbench({ scope }: { scope: string }) {
  const { locale, t } = useI18n();
  const copy = workbenchCopy[locale];
  const tabs = useSSHTabs(scope);
  const { active, sessions, columns, adding } = tabs;
  const [tool, setTool] = useState<Tool | null>(null);
  const [zoom, setZoom] = useState<"tools" | "terminal" | null>(null);
  const [visited, setVisited] = useState(new Set<string>());
  const [wide, setWide] = useState(false);
  const [ratio, setRatio] = useState({ wide: 57, narrow: 48 });
  const root = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const dirty = useRef(new Set<string>());
  useEffect(() => {
    if (!root.current) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 910));
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active?.id, adding]);
  useEffect(() => {
    if (!active || adding || tool !== "files") return;
    setVisited(previous => previous.has(active.id) ? previous : new Set(previous).add(active.id));
  }, [active, adding, tool]);

  const share = wide ? ratio.wide : ratio.narrow;
  const resize = (value: number) => setRatio(old => ({ ...old, [wide ? "wide" : "narrow"]: Math.max(25, Math.min(75, value)) }));
  const paneOpen = !!tool && zoom !== "terminal";
  const toggle = (next: Tool) => {
    const closing = tool === next && paneOpen;
    setTool(closing ? null : next);
    if (closing || zoom === "terminal") setZoom(null);
  };
  const split = columns.length > 1;
  const splitLabel = split ? copy.single : copy.split;
  return <section ref={root} aria-label="SSH" className={styles.workbench} lang={locale}>
    <header className={styles.top}>
      <nav className={styles.tabs} aria-label={t("ssh.hostTabs")}>
        {sessions.map(item => {
          const label = tabLabel(item, sessions);
          const current = !adding && active?.id === item.id;
          const closeLabel = `${t("ssh.closeTab")} · ${label}`;
          return <div key={item.id} className={styles.tab} data-active={current}>
            <button ref={current ? activeTab : undefined} className={styles.select} aria-current={current ? "page" : undefined}
              title={`${item.username}@${item.host}:${item.port} · ${t(item.connected ? "ssh.connected" : "ssh.offline")}`}
              onClick={() => tabs.choose(item.id)}>
              <span className={styles.dot} data-ready={item.connected} />
              <span>{label}</span>
              {item.busy || item.transfers ? <AliIcon name={item.busy ? "activity" : "sync"} size={14} /> : null}
            </button>
            <button className={styles.icon} aria-label={closeLabel} title={item.transfers ? copy.transfer : closeLabel}
              disabled={!!tabs.pending[item.id] || !!item.transfers || item.busy} onClick={() => {
                if (dirty.current.has(item.id) && !window.confirm(copy.discard)) return;
                void tabs.act(item, "delete");
              }}><AliIcon name="close" size={14} /></button>
          </div>;
        })}
      </nav>
      <button className={styles.btn} title={t("ssh.addHost")} aria-label={t("ssh.addHost")} aria-pressed={adding}
        onClick={() => { tabs.add(); setZoom(null); }}><AliIcon name="plus" size={16} /><span>{t("ssh.addHost")}</span></button>
    </header>
    {(tabs.error || tabs.loadFailed) && <div className={styles.error} role="alert">
      <span>{tabs.error || t("ssh.restoreError")}</span>
      {tabs.error ? <button className={styles.icon} aria-label={copy.dismiss} onClick={tabs.clearError}><AliIcon name="close" size={15} /></button>
        : <button className={styles.btn} onClick={tabs.retry}>{t("ssh.retry")}</button>}
    </div>}
    {!tabs.loaded && !tabs.loadFailed && <div className={styles.state} role="status">{t("ssh.restoring")}</div>}
    {tabs.loaded && adding && <div className={legacy.root}>
      <SSHConnectionDialog agentSessionId={scope === "manual" ? undefined : scope} onConnected={snapshot => tabs.open(snapshot)} />
    </div>}
    {active && !adding && <div className={styles.toolbar}>
      <button className={styles.btn} title={copy.duplicateHint} aria-label={copy.duplicate}
        disabled={!active.connected || !!tabs.pending[active.id]} onClick={() => void tabs.act(active, "duplicate")}>
        <AliIcon name="terminal-prompt" size={15} /><span>{copy.duplicate}</span>
      </button>
      <button className={styles.btn} aria-pressed={split} aria-label={splitLabel} title={sessions.length === 1 ? copy.splitOne : splitLabel}
        disabled={sessions.length === 1 && (!active.connected || !!tabs.pending[active.id])} onClick={() => { setZoom(null); tabs.split(); }}>
        <AliIcon name="layout" size={15} /><span>{splitLabel}</span>
      </button>
      <span className={styles.spacer} />
      <button className={styles.btn} title={t("ssh.files")} aria-label={t("ssh.files")}
        aria-expanded={tool === "files" && paneOpen} onClick={() => toggle("files")}>
        <AliIcon name="folder-open" size={15} /><span>{t("ssh.fileToggle")}</span>
      </button>
      <button className={styles.btn} title={copy.toolsHint} aria-label={copy.tools}
        aria-expanded={tool === "operations" && paneOpen} onClick={() => toggle("operations")}>
        <AliIcon name="sliders" size={15} /><span>{copy.tools}</span>
      </button>
    </div>}
    <div className={styles.area} ref={area} hidden={!active || adding} data-tools={paneOpen} data-zoom={zoom}
      data-wide={wide} style={{ "--ssh-share": `${share}%` } as CSSProperties}>
      {!adding && <div className={styles.viewport} hidden={zoom === "tools"}>
        <div className={styles.terminals} data-split={split && zoom !== "terminal"}>
          {columns.map(id => {
            const item = sessions.find(s => s.id === id);
            if (!item || (zoom === "terminal" && item !== active)) return null;
            return <SSHTerminalPane key={id} scope={scope} session={item} label={tabLabel(item, sessions)}
              active={item === active} pending={tabs.pending[id]} activate={() => { if (item !== active) tabs.choose(id); }}
              maximized={zoom === "terminal"} maximize={() => { tabs.choose(id); setZoom(zoom === "terminal" ? null : "terminal"); }}
              act={action => void tabs.act(item, action)} />;
          })}
        </div>
      </div>}
      {paneOpen && !zoom && <div className={styles.grip} role="separator" tabIndex={0}
        aria-label={copy.resizeTool} aria-orientation={wide ? "vertical" : "horizontal"}
        aria-valuemin={25} aria-valuemax={75} aria-valuenow={Math.round(share)}
        onKeyDown={e => {
          const delta = (["ArrowUp", "ArrowLeft"].includes(e.key) ? -4 : ["ArrowDown", "ArrowRight"].includes(e.key) ? 4 : 0);
          if (!delta && e.key !== "Home" && e.key !== "End") return;
          e.preventDefault();
          resize(e.key === "Home" ? 25 : e.key === "End" ? 75 : share + delta);
        }}
        onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); } }}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !area.current) return;
          const rect = area.current.getBoundingClientRect();
          resize(100 * (wide ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height));
        }}
        onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }} />}
      <aside className={styles.dock} hidden={!paneOpen}>
        <header className={styles.dockHead}>
          <strong>{tool === "files" ? t("ssh.files") : copy.tools}</strong>
          <span>{active && tabLabel(active, sessions)}</span>
          <button className={styles.icon} title={zoom === "tools" ? copy.restore : copy.zoomTool}
            aria-label={zoom === "tools" ? copy.restore : copy.zoomTool} onClick={() => setZoom(zoom === "tools" ? null : "tools")}>
            <AliIcon name={zoom === "tools" ? "fullscreen-exit" : "fullscreen"} size={14} />
          </button>
          <button className={styles.icon} title={copy.hideTool} aria-label={copy.hideTool} onClick={() => { setTool(null); setZoom(null); }}><AliIcon name="close" size={15} /></button>
        </header>
        {/* Keep per-host transfers and unsaved editor buffers across tab switches. */}
        {sessions.map(item => visited.has(item.id) && <div key={item.id} className={styles.slot} hidden={item !== active || tool !== "files"}>
          <SessionFiles scope={scope} item={item} dirty={dirty} />
        </div>)}
        {active && !adding && tool === "operations" && paneOpen && <div className={styles.slot} key={active.id}>
          <SSHOperations scope={scope} session={active} />
        </div>}
      </aside>
    </div>
  </section>;
}
