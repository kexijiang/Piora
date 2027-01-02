"use client";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SkillInfo, SkillInstallInfo, SkillInstallScope, SkillUpdateResult } from "@/lib/api-types";
import type { CatalogPage, CatalogSkill, SkillDetail, SkillSource } from "@/lib/skill-sources/types";
import { AliIcon } from "../AliIcon";
import { LazyMarkdownBody } from "../LazyMarkdownBody";
import { SkillsRequestError, skillsRequest } from "./client";
import { updateSkillWithConfirmation } from "./update-skill";
import {
  formatSkillRequestError,
  formatSkillVersion,
  hasOtherScopeInstall,
  matchInstalledSkill,
  type ManagedInstallSummary,
} from "./skill-ui-helpers";
import styles from "./Skills.module.css";

interface Props {
  sources: SkillSource[];
  installed: SkillInfo[];
  managedInstalls?: ManagedInstallSummary[];
  updates: Record<string, SkillUpdateResult>;
  cwd: string;
  onInstalled: () => Promise<void>;
  onUpdated: (install: SkillInstallInfo, name?: string) => Promise<void>;
  onCheckUpdate: (install: SkillInstallInfo) => Promise<SkillUpdateResult | undefined>;
  onConfigureSource: (id: string | null) => void;
}

export function SkillDiscovery({
  sources,
  installed,
  managedInstalls,
  updates,
  cwd,
  onInstalled,
  onUpdated,
  onCheckUpdate,
  onConfigureSource,
}: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState(""), [submitted, setSubmitted] = useState(""), [sourceId, setSourceId] = useState("");
  const [pages, setPages] = useState<Record<string, CatalogPage>>({}), [loading, setLoading] = useState<Set<string>>(new Set());
  const [generation, setGeneration] = useState(0), epoch = useRef(0);
  const [category, setCategory] = useState("");
  const [sortByCalls, setSortByCalls] = useState(false);
  const refreshedGeneration = useRef(0);
  const [selection, setSelection] = useState<CatalogSkill | null>(null), [detail, setDetail] = useState<SkillDetail | null>(null);
  const [detailError, setDetailError] = useState<{ error: unknown; tooLarge?: boolean } | null>(null);
  const [scope, setScope] = useState<SkillInstallScope>("global"), [installing, setInstalling] = useState(false);
  useEffect(() => {
    const controller = new AbortController(), current = ++epoch.current;
    const refresh = generation !== refreshedGeneration.current;
    refreshedGeneration.current = generation;
    const selected = sourceId ? sources.filter(s => s.id === sourceId) : sources;
    setPages({}); setCategory(""); setLoading(new Set(selected.map(s => s.id)));
    for (const source of selected) {
      void skillsRequest<{ pages: CatalogPage[] }>("/search", { catalog: true, sourceId: source.id, query: submitted, refresh }, "POST", controller.signal).then(data => {
        if (epoch.current === current) setPages(p => ({ ...p, [source.id]: data.pages[0] }));
      }).catch(e => {
        if (!controller.signal.aborted && epoch.current === current) setPages(p => ({ ...p, [source.id]: { sourceId: source.id, state: "error", items: [], error: String(e.message || e) } }));
      }).finally(() => { if (epoch.current === current) setLoading(p => { const next = new Set(p); next.delete(source.id); return next; }); });
    }
    return () => { controller.abort(); epoch.current = current + 1; };
  }, [sources, sourceId, submitted, generation]);
  useEffect(() => {
    setDetail(null); setDetailError(null);
    if (!selection) return;
    const controller = new AbortController();
    void skillsRequest<{ detail: SkillDetail }>("/detail", { sourceId: selection.sourceId, skillId: selection.id }, "POST", controller.signal)
      .then(data => { if (!controller.signal.aborted) setDetail(data.detail); })
      .catch(error => {
        if (!controller.signal.aborted) setDetailError({
          error,
          tooLarge: error instanceof SkillsRequestError && error.code === "size",
        });
      });
    return () => controller.abort();
  }, [selection]);
  async function more(id: string) {
    const cursor = pages[id]?.nextCursor, current = epoch.current;
    if (!cursor) return;
    setLoading(p => new Set(p).add(id));
    try {
      const data = await skillsRequest<{ pages: CatalogPage[] }>("/search", { sourceId: id, query: submitted, cursor });
      if (current === epoch.current) setPages(p => ({ ...p, [id]: { ...data.pages[0], items: [...p[id].items, ...data.pages[0].items.filter(item => !p[id].items.some(old => old.id === item.id))] } }));
    } catch (e) { if (current === epoch.current) setPages(p => ({ ...p, [id]: { ...p[id], state: "error", error: String(e) } })); }
    finally { if (current === epoch.current) setLoading(p => { const next = new Set(p); next.delete(id); return next; }); }
  }
  async function installOrUpdate() {
    if (!detail) return;
    const match = matchInstalledSkill(detail, installed, managedInstalls, updates, scope);
    if (match.kind === "pinned" || match.kind === "source-unavailable" || match.kind === "conflict") return;
    setInstalling(true); setDetailError(null);
    try {
      if (match.kind === "updatable") {
        if (!await updateSkillWithConfirmation(match.install, detail.name, cwd, t, detail)) return;
        await onUpdated(match.install, detail.name);
      } else {
        await skillsRequest("/install", { sourceId: detail.sourceId, skillId: detail.id, scope, cwd: cwd || undefined, version: detail.version });
        await onInstalled();
      }
    } catch (e) {
      setDetailError({ error: e });
    } finally {
      setInstalling(false);
    }
  }
  async function checkDetailUpdate(install: SkillInstallInfo) {
    setInstalling(true); setDetailError(null);
    try {
      await onCheckUpdate(install);
    } catch (e) {
      setDetailError({ error: e });
    } finally {
      setInstalling(false);
    }
  }
  if (selection) {
    const source = sources.find(item => item.id === selection.sourceId);
    const originalUrl = detail?.url || selection.url;
    const publisher = detail?.publisher || selection.publisher;
    const version = detail?.version || selection.version;
    const description = detail?.description || selection.description;
    const match = detail ? matchInstalledSkill(detail, installed, managedInstalls, updates, scope) : matchInstalledSkill(selection, installed, managedInstalls, updates, scope);
    const primaryDisabled = installing || match.kind === "pinned" || match.kind === "source-unavailable" || match.kind === "conflict";
    const primaryLabel = installing
      ? t("skills.busy")
      : match.kind === "updatable"
        ? (match.localModified ? t("skills.overwrite") : match.hasUpdate ? t("skills.update") : t("skills.reinstall"))
        : match.kind === "pinned"
          ? t("skills.pinned")
          : match.kind === "source-unavailable"
            ? t("skills.updateUnsupported")
            : match.kind === "conflict"
              ? t("skills.installedBadge")
              : t("skills.install");
    return <div className={styles.detail}>
      <div className={styles.row}><button disabled={installing} onClick={() => setSelection(null)}>{t("skills.discover")}</button><h3>{selection.name}</h3></div>
      <div className={styles.row}>
        <span className={styles.badge}>{source?.name}</span>
        {publisher && <span>{t("skills.publisher")}: {publisher}</span>}
        {match.kind === "updatable" && match.currentVersion && (
          <span>{t("skills.currentVersion")}: <code title={match.currentVersion}>{formatSkillVersion(match.currentVersion)}</code></span>
        )}
        {version && <span>{match.kind === "updatable" ? t("skills.latestVersion") : t("skills.version")}: <code title={version}>{formatSkillVersion(version)}</code></span>}
        {match.kind === "updatable" && match.hasUpdate && <span className={`${styles.badge} ${styles.updateBadge}`}>{t("skills.update-available")}</span>}
        {(detail?.pinned || match.kind === "pinned") && <span className={styles.badge}>{t("skills.pinned")}</span>}
      </div>
      {description && <p>{description}</p>}
      {detailError && <p className={styles.error} role="alert">{detailError.tooLarge ? t("skills.descriptionTooLarge") : formatSkillRequestError(detailError.error, t)}</p>}
      {originalUrl && /^https?:\/\//.test(originalUrl) && <a href={originalUrl} target="_blank" rel="noreferrer">{t("skills.original")}</a>}
      {!detail && !detailError && <p role="status">{t("skills.loading")}</p>}
      {detail && <>
        <div className={styles.row}>
          <select aria-label={t("skills.global")} value={scope} disabled={installing} onChange={e => setScope(e.target.value as SkillInstallScope)}>
            <option value="global">{t("skills.global")}</option>
            <option value="project" disabled={!cwd}>{t("skills.project")}</option>
          </select>
          <button className={match.kind === "updatable" && match.localModified ? styles.overwrite : styles.primary} disabled={primaryDisabled} onClick={() => void installOrUpdate()}>{primaryLabel}</button>
          {match.kind === "updatable" && match.install.canCheckForUpdates && (
            <button type="button" disabled={installing} onClick={() => void checkDetailUpdate(match.install)}>{t("skills.check")}</button>
          )}
        </div>
        {!cwd && <span className={styles.muted}>{t("skills.noProject")}</span>}
        {match.kind === "updatable" && match.localModified && <p className={styles.warning}>{t("skills.localModified")}</p>}
        {match.kind === "pinned" && <p className={styles.muted}>{t("skills.updateUnavailablePinned")}</p>}
        {match.kind === "source-unavailable" && <p className={styles.muted}>{t("skills.updateUnavailableSource")}</p>}
        {match.kind === "conflict" && (
          <p className={styles.warning}>
            {match.localOnly
              ? t("skills.conflictLocalSkill")
              : t("skills.conflictSameScope", { source: match.sourceName || t("skills.source") })}
          </p>
        )}
        {hasOtherScopeInstall(detail.name, installed, managedInstalls, scope) && <p className={styles.muted}>{t("skills.shadow")}</p>}
        <section className={styles.detailCard}>
          <h3>SKILL.md</h3>
          <div className={styles.detailMarkdown}>
            <LazyMarkdownBody>{detail.readme}</LazyMarkdownBody>
          </div>
        </section>
        {detail.requirements && (
          <section className={styles.detailCard}>
            <h3>{t("skills.requirements")}</h3>
            <pre>{detail.requirements}</pre>
          </section>
        )}
        <section className={styles.detailCard}>
          <h3>{t("skills.files")} ({detail.files.length})</h3>
          <ul className={styles.fileList}>
            {detail.files.map(file => (
              <li key={file}>
                <AliIcon name="file" size={12} />
                <span>{file}</span>
              </li>
            ))}
          </ul>
        </section>
      </>}
    </div>;
  }
  const loaded = Object.values(pages).flatMap(page => page.items);
  const categories = [...new Set(loaded.flatMap(item => item.category ? [item.category] : []))].sort();
  const canSortByCalls = loaded.some(item => item.calls !== undefined);
  return <>
    <form className={styles.toolbar} onSubmit={e => { e.preventDefault(); setSubmitted(query.trim()); }}>
      <input
        aria-label={t("skills.search")}
        placeholder={t("skills.search")}
        value={query}
        maxLength={500}
        onChange={e => {
          const next = e.target.value;
          setQuery(next);
          if (!next.trim() && submitted !== "") setSubmitted("");
        }}
      />
      {(query || submitted) && <button type="button" onClick={() => { setQuery(""); setSubmitted(""); }}>{t("skills.clearSearch")}</button>}
      <select aria-label={t("skills.source")} value={sourceId} onChange={e => setSourceId(e.target.value)}><option value="">{t("skills.allSources")}</option>{sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      {canSortByCalls && <select aria-label={t("skills.sort")} value={sortByCalls ? "calls" : "default"} onChange={e => setSortByCalls(e.target.value === "calls")}>
        <option value="default">{t("skills.sort.default")}</option>
        <option value="calls">{t("skills.sort.calls")}</option>
      </select>}
      {categories.length > 0 && <select aria-label={t("skills.allCategories")} value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">{t("skills.allCategories")}</option>
        {categories.map(name => <option key={name} value={name}>{name}</option>)}
      </select>}
      <button className={styles.primary}>{t("skills.search")}</button><button type="button" onClick={() => { setSubmitted(query.trim()); setGeneration(n => n + 1); }}>{t("skills.refresh")}</button>
      <button type="button" onClick={() => onConfigureSource(null)}>{t("skills.addSource")}</button>
    </form>
    {(sourceId ? sources.filter(s => s.id === sourceId) : sources).map(source => {
      const page = pages[source.id];
      const items = page?.items.filter(item => !category || item.category === category) ?? [];
      if (sortByCalls && canSortByCalls) items.sort((a, b) => (b.calls ?? -1) - (a.calls ?? -1));
      return <section className={styles.group} key={source.id} aria-label={source.name}>
        <h3>{source.name}</h3>{loading.has(source.id) && <p role="status" className={styles.muted}>{t("skills.loading")}</p>}
        {page && page.state !== "ready" && <div className={styles.row}>
          {page.state !== "auth-required" && <p className={page.state === "error" ? styles.error : styles.muted}>{t(`skills.${page.state}`)}{page.error ? ` · ${page.error}` : ""}</p>}
          <button type="button" onClick={() => onConfigureSource(source.id)}>{t(page.state === "auth-required" ? "skills.auth-required" : "skills.configure")}</button>
        </div>}
        {page?.fetchedAt && <p className={styles.muted}>{page.stale ? `${t("skills.cached")} · ` : ""}{t("skills.updatedAt")}: {new Date(page.fetchedAt).toLocaleString()}</p>}
        {page?.state === "ready" && !items.length && <p className={styles.muted}>{t("skills.empty")}</p>}
        <div className={styles.catalogGrid}>{items.map(item => {
          const match = matchInstalledSkill(item, installed, managedInstalls, updates);
          return <button key={item.id} type="button" className={styles.cardButton} onClick={() => setSelection(item)}>
            <AliIcon name="file" size={19} strokeWidth={1.7} />
            <span className={styles.catalogCopy}>
              <span className={styles.catalogTitle}>
                <strong>{item.name.trim() || item.id}</strong>
                {item.category && <span className={styles.badge}>{item.category}</span>}
              </span>
              {item.description && <span className={styles.description}>{item.description}</span>}
            </span>
            <span className={styles.catalogPublisher}>
              {item.publisher}
              {match.kind === "updatable" && match.hasUpdate ? (
                <span className={`${styles.badge} ${styles.updateBadge}`}>{t("skills.update-available")}</span>
              ) : (match.kind === "updatable" || match.kind === "pinned" || match.kind === "source-unavailable") ? (
                <span className={styles.badge}>{t("skills.installedBadge")}</span>
              ) : null}
            </span>
            <AliIcon name="chevron-right" size={16} strokeWidth={1.7} />
          </button>;
        })}</div>{page?.nextCursor && (page.state === "ready" || page.stale) && <button disabled={loading.has(source.id)} onClick={() => void more(source.id)}>{t("skills.more")}</button>}
      </section>;
    })}
  </>;
}
