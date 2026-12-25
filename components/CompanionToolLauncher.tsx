"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { AliIcon, type AliIconName } from "./AliIcon";
import { useI18n } from "@/hooks/useI18n";
import type { QuickAccessController } from "@/hooks/useQuickAccess";
import type { QuickAccessEntry } from "@/desktop/src/quick-access-types";
import { quickAccessIsShortcut, quickAccessName, quickAccessScore } from "@/lib/quick-access";
import { QuickAccessHome, QuickAccessNotice } from "./QuickAccess";
import styles from "./CompanionToolLauncher.module.css";

export interface PocketTool { id: string; icon: AliIconName; label: string; description: string; keywords: string }
type Entry = { id: string; name: string; kind: "app" | "setting" | "tool" | "file" | "folder"; keywords: string; description: string; icon?: AliIconName; location?: QuickAccessEntry };
const RECENT_KEY = "pi-pocket-launcher-recent";
export function CompanionToolLauncher({ tools, searchRef, onOpen, quickAccess }: { tools: PocketTool[]; searchRef: RefObject<HTMLInputElement | null>; onOpen: (id: string) => void; quickAccess: QuickAccessController }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [apps, setApps] = useState<Entry[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [available, setAvailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [active, setActive] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const mounted = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const load = useCallback(async (refresh = false) => {
    const bridge = window.piDesktop?.launcher;
    if (!bridge) { if (refresh) setStatus(t("pocketLauncher.upgrade")); return; }
    setLoading(true); setStatus("");
    try {
      const result = await bridge.list(refresh);
      if (!mounted.current) return;
      setAvailable(result.supported); setApps(result.items); setStatus(result.warning);
    } catch { if (mounted.current) setStatus(t("pocketLauncher.unavailable")); }
    finally { if (mounted.current) setLoading(false); }
  }, [t]);
  useEffect(() => {
    mounted.current = true;
    try { const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); if (Array.isArray(value)) setRecent(value.filter((id): id is string => typeof id === "string").slice(0, 12)); } catch { /* Recents are optional. */ }
    void load();
    return () => { mounted.current = false; };
  }, [load]);
  const entries: Entry[] = [...tools.map((tool): Entry => ({ ...tool, name: tool.label, kind: "tool" })), ...apps, ...quickAccess.items.map((item): Entry => ({
    id: `location:${item.id}`, name: quickAccessName(item, t), kind: item.kind, keywords: item.path,
    description: item.path, icon: item.kind === "folder" ? "folder" : quickAccessIsShortcut(item) ? "external-link" : "file", location: item,
  }))];
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const score = (entry: Entry) => {
    if (entry.location) return quickAccessScore(entry.location, query, entry.name);
    const name = entry.name.toLocaleLowerCase();
    const text = `${name} ${entry.keywords.toLocaleLowerCase()}`;
    if (!terms.every((term) => text.includes(term))) return -1;
    return (name === query.trim().toLowerCase() ? 1000 : terms.length && name.startsWith(terms[0]) ? 500 : 0) + (recent.includes(entry.id) ? 100 - recent.indexOf(entry.id) : 0) + (entry.kind === "tool" ? 10 : 0);
  };
  const results = entries.map((entry) => ({ entry, score: score(entry) })).filter(({ entry, score }) => score >= 0 && (terms.length || !entry.location && (entry.kind === "tool" || recent.includes(entry.id))))
    // Saved locations always lead matching apps, settings and tools, even when unpinned.
    .sort((a, b) => Number(Boolean(b.entry.location)) - Number(Boolean(a.entry.location)) || b.score - a.score).slice(0, 40).map(({ entry }) => entry);
  const selected = Math.min(active, Math.max(0, results.length - 1));
  const open = async (entry: Entry) => {
    if (opening || quickAccess.busy) return;
    setOpening(entry.id); setStatus("");
    try {
      if (entry.location) {
        if (!await quickAccess.open(entry.location)) return;
      } else if (entry.kind !== "tool") await window.piDesktop?.launcher?.open(entry.id);
      const next = [entry.id, ...recent.filter((id) => id !== entry.id)].slice(0, 12);
      setRecent(next);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* Launching is independent of localStorage. */ }
      if (entry.kind === "tool") onOpen(entry.id);
      else if (!entry.location) setStatus(t("pocketLauncher.opened", { name: entry.name }));
    } catch (cause) { setStatus(cause instanceof Error ? cause.message : t("pocketLauncher.failed")); }
    finally { setOpening(null); }
  };
  return <div className={styles.launcher}>
    <div className={styles.search}><AliIcon name="search" size={20} /><input ref={searchRef} role="combobox" aria-label={t("quickAccess.launcherLabel")} aria-controls="pocket-launcher-results" aria-expanded={results.length > 0} aria-autocomplete="list" aria-activedescendant={results.length ? `launcher-result-${selected}` : undefined} placeholder={t("quickAccess.launcherSearch")} value={query} onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter" && results[selected]) { event.preventDefault(); void open(results[selected]); }
      if (["ArrowDown", "ArrowUp"].includes(event.key) && results.length) {
        event.preventDefault(); const next = (selected + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length; setActive(next);
        listRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
      }
      if (event.key === "Escape") { setQuery(""); setActive(0); }
    }} /><kbd>↵</kbd></div>
    <QuickAccessNotice controller={quickAccess} />
    {!terms.length ? <QuickAccessHome controller={quickAccess} onViewAll={() => onOpen("quick-access")} /> : null}
    <div className={styles.caption}><span>{query ? t("pocketLauncher.results", { count: results.length === 40 ? "40+" : results.length }) : recent.length ? t("pocketLauncher.recent") : t("pocketLauncher.favorites")}</span><button type="button" aria-label={t("pocketLauncher.refreshApps")} disabled={loading} onClick={() => void load(true)}>{loading ? t("pocketLauncher.indexing") : t("pocketLauncher.refresh")}</button></div>
    <div id="pocket-launcher-results" ref={listRef} className={styles.results} role="listbox" aria-label={t("pocketLauncher.toolsApps")}>{results.map((entry, index) => <div key={entry.id} id={`launcher-result-${index}`} role="option" aria-selected={selected === index}>
      <button type="button" className={styles.result} disabled={opening !== null || quickAccess.busy} title={entry.location?.path} onPointerMove={() => setActive(index)} onFocus={() => setActive(index)} onClick={() => void open(entry)}>
        <span className={styles.icon}><AliIcon name={entry.icon ?? (entry.kind === "setting" ? "setting" : "appstore-add")} size={20} /></span>
        <span className={styles.label}><b>{entry.name}</b><small>{entry.description}{entry.location && entry.location.availability !== "available" ? ` · ${t(`quickAccess.${entry.location.availability}`)}` : ""}</small></span>
        <span className={styles.kind}>{entry.location ? t(`quickAccess.${quickAccessIsShortcut(entry.location) ? "shortcut" : entry.kind}`) : entry.kind === "tool" ? t("pocketLauncher.tool") : entry.kind === "setting" ? t("pocketLauncher.settings") : t("pocketLauncher.app")}</span><AliIcon name="arrowright" size={14} />
      </button>
    </div>)}</div>
    {!results.length ? <div className={styles.empty}>{t("pocketLauncher.empty")}</div> : null}
    <footer className={styles.footer}><span role="status" title={status}>{status || (loading ? t("pocketLauncher.loading") : available ? t("pocketLauncher.keys") : t("pocketLauncher.windows"))}</span></footer>
  </div>;
}
