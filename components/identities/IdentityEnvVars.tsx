"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AliIcon } from "../AliIcon";
import {
  identityEnvAction,
  loadIdentityEnv,
  type EnvScope,
  type IdentityEnvSnapshot,
  type MaskedEnvEntry,
} from "./client";
import { useIdentityText } from "./labels";
import styles from "./IdentityPanel.module.css";

interface EditableRow {
  localId: string;
  key: string;
  value: string;
  secret: boolean;
  enabled: boolean;
  description: string;
  hasSavedSecret: boolean;
  dirtyValue: boolean;
  revealed: boolean;
}

function toEditableRows(entries: MaskedEnvEntry[]): EditableRow[] {
  return entries.map((entry, index) => ({
    localId: `${entry.key}-${index}`,
    key: entry.key,
    value: entry.secret ? "" : entry.value,
    secret: entry.secret,
    enabled: entry.enabled,
    description: entry.description ?? "",
    hasSavedSecret: entry.secret && entry.hasValue,
    dirtyValue: !entry.secret,
    revealed: false,
  }));
}

let nextLocalRow = 1;
function blankRow(): EditableRow {
  return {
    localId: `new-${nextLocalRow++}`,
    key: "",
    value: "",
    secret: false,
    enabled: true,
    description: "",
    hasSavedSecret: false,
    dirtyValue: true,
    revealed: false,
  };
}

export function IdentityEnvVars({ identityId, cwd }: { identityId: string; cwd?: string }) {
  const t = useIdentityText();
  const [scope, setScope] = useState<EnvScope>("identity");
  const [snapshot, setSnapshot] = useState<IdentityEnvSnapshot | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);

  // Inline panels: system env import & dotenv/JSON import-export
  const [systemOpen, setSystemOpen] = useState(false);
  const [systemKeys, setSystemKeys] = useState<Array<{ key: string; sensitive: boolean }>>([]);
  const [systemFilter, setSystemFilter] = useState("");
  const [selectedSystemKeys, setSelectedSystemKeys] = useState<string[]>([]);

  const [ioOpen, setIoOpen] = useState(false);
  const [ioText, setIoText] = useState("");

  const syncFromSnapshot = useCallback((next: IdentityEnvSnapshot, activeScope: EnvScope) => {
    setSnapshot(next);
    const list = activeScope === "workspace" ? next.workspaceEntries : next.identityEntries;
    setRows(toEditableRows(list));
    setDirty(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setNotice("");
    loadIdentityEnv(identityId, cwd || undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        const effectiveScope: EnvScope = scope === "workspace" && !data.workspaceRoot ? "identity" : scope;
        if (effectiveScope !== scope) setScope(effectiveScope);
        syncFromSnapshot(data, effectiveScope);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t("error"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [cwd, identityId]); // eslint-disable-line react-hooks/exhaustive-deps

  function switchScope(nextScope: EnvScope) {
    if (nextScope === scope || !snapshot) return;
    if (nextScope === "workspace" && !snapshot.workspaceRoot) return;
    setScope(nextScope);
    setError("");
    setNotice("");
    const list = nextScope === "workspace" ? snapshot.workspaceEntries : snapshot.identityEntries;
    setRows(toEditableRows(list));
    setDirty(false);
  }

  function updateRow(localId: string, patch: Partial<EditableRow>) {
    setRows((current) => current.map((row) => (row.localId === localId ? { ...row, ...patch } : row)));
    setDirty(true);
    setError("");
  }

  function removeRow(localId: string) {
    setRows((current) => current.filter((row) => row.localId !== localId));
    setDirty(true);
    setError("");
  }

  async function revealRow(row: EditableRow) {
    if (row.revealed) {
      updateRow(row.localId, {
        revealed: false,
        ...(row.hasSavedSecret && !row.dirtyValue ? { value: "" } : {}),
      });
      return;
    }
    if (!row.hasSavedSecret || row.dirtyValue) {
      setRows((current) => current.map((item) => (item.localId === row.localId ? { ...item, revealed: true } : item)));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const revealed = await identityEnvAction("reveal", {
        identityId,
        cwd: cwd || undefined,
        scope,
        key: row.key,
      });
      setRows((current) => current.map((item) =>
        item.localId === row.localId ? { ...item, value: revealed.value, revealed: true } : item,
      ));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function saveRows() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = rows
        .filter((row) => row.key.trim() || row.value.trim() || row.hasSavedSecret)
        .map((row) => ({
          key: row.key.trim(),
          value: row.value,
          secret: row.secret,
          enabled: row.enabled,
          description: row.description.trim() || undefined,
          keepExistingSecret: row.secret && row.hasSavedSecret && !row.dirtyValue,
        }));
      const updated = await identityEnvAction("save", {
        identityId,
        cwd: cwd || undefined,
        scope,
        entries: payload,
      });
      syncFromSnapshot(updated, scope);
      setNotice(t("envSaved"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function applyLive() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await identityEnvAction("apply", {
        identityId,
        cwd: cwd || undefined,
        scope,
      });
      syncFromSnapshot(result, scope);
      if (result.busyCount > 0) {
        setNotice(t("envAppliedBusy", { restarted: result.restartedCount, busy: result.busyCount }));
      } else if (result.restartedCount > 0) {
        setNotice(t("envAppliedRestarted", { count: result.restartedCount }));
      } else {
        setNotice(t("envAppliedNone"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function openSystemImport() {
    if (systemOpen) {
      setSystemOpen(false);
      return;
    }
    setIoOpen(false);
    setBusy(true);
    setError("");
    try {
      const result = await identityEnvAction("systemKeys", {});
      setSystemKeys(result.keys);
      setSelectedSystemKeys([]);
      setSystemFilter("");
      setSystemOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function commitSystemImport() {
    if (!selectedSystemKeys.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await identityEnvAction("importSystem", {
        identityId,
        cwd: cwd || undefined,
        scope,
        keys: selectedSystemKeys,
      });
      syncFromSnapshot(result, scope);
      setSystemOpen(false);
      setSelectedSystemKeys([]);
      setNotice(t("envImportDone", { count: result.importedCount }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function exportRedacted(format: "dotenv" | "json") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await identityEnvAction("export", {
        identityId,
        cwd: cwd || undefined,
        scope,
        format,
      });
      setIoText(result.content);
      setIoOpen(true);
      try {
        await navigator.clipboard?.writeText(result.content);
        setNotice(t("envCopied"));
      } catch {
        // Clipboard unavailable in some environments; text is shown in textarea.
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  async function commitTextImport() {
    if (!ioText.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await identityEnvAction("import", {
        identityId,
        cwd: cwd || undefined,
        scope,
        content: ioText,
        format: "auto",
      });
      syncFromSnapshot(result, scope);
      setIoOpen(false);
      setIoText("");
      setNotice(
        result.skippedRedactedCount > 0
          ? t("envImportDoneSkipped", { count: result.importedCount, skipped: result.skippedRedactedCount })
          : t("envImportDone", { count: result.importedCount }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t("error"));
    } finally {
      setBusy(false);
    }
  }

  const filteredSystemKeys = useMemo(() => {
    const needle = systemFilter.trim().toLowerCase();
    return systemKeys.filter((item) => !needle || item.key.toLowerCase().includes(needle)).slice(0, 60);
  }, [systemFilter, systemKeys]);

  const liveStats = snapshot?.liveSessions[scope] ?? { total: 0, idle: 0, busy: 0 };

  if (loading) return <div className={styles.empty} role="status">{t("loading")}</div>;

  return (
    <div className={styles.envPanel}>
      <p className={styles.hint}>{t("envPrecedence")}</p>

      <div className={styles.envTopBar}>
        <div className={styles.envScopeTabs} role="group" aria-label={t("applies")}>
          <button
            type="button"
            aria-pressed={scope === "identity"}
            disabled={busy}
            onClick={() => switchScope("identity")}
          >
            {t("envScopeIdentity")}
          </button>
          {snapshot?.workspaceRoot && (
            <button
              type="button"
              aria-pressed={scope === "workspace"}
              disabled={busy}
              title={snapshot.workspaceRoot}
              onClick={() => switchScope("workspace")}
            >
              {t("envScopeWorkspace")} · {snapshot.workspaceLabel}
            </button>
          )}
        </div>
        <div className={styles.envTools}>
          <button type="button" className={styles.link} disabled={busy} onClick={() => { setRows((prev) => [...prev, blankRow()]); setDirty(true); }}>
            <AliIcon name="plus" size={14} />{t("envAdd")}
          </button>
          <button type="button" className={styles.muted} disabled={busy} onClick={() => void openSystemImport()}>
            {t("envImportSystem")}
          </button>
          <button type="button" className={styles.muted} disabled={busy} onClick={() => { setSystemOpen(false); setIoOpen((v) => !v); }}>
            {t("envImportExport")}
          </button>
        </div>
      </div>

      {systemOpen && (
        <div className={styles.envSubPanel}>
          <p className={styles.hint}>{t("envImportSystemHint")}</p>
          <input
            type="search"
            className={styles.envInput}
            aria-label={t("envFilterSystem")}
            placeholder={t("envFilterSystem")}
            value={systemFilter}
            onChange={(e) => setSystemFilter(e.target.value)}
          />
          <div className={styles.envSystemList}>
            {filteredSystemKeys.map((item) => {
              const checked = selectedSystemKeys.includes(item.key);
              return (
                <label key={item.key} className={styles.envSystemItem}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setSelectedSystemKeys((prev) =>
                      checked ? prev.filter((k) => k !== item.key) : [...prev, item.key],
                    )}
                  />
                  <code>{item.key}</code>
                  {item.sensitive && <small>{t("envSecret")}</small>}
                </label>
              );
            })}
          </div>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => setSystemOpen(false)}>{t("cancel")}</button>
            <button type="button" className={styles.primary} disabled={busy || selectedSystemKeys.length === 0} onClick={() => void commitSystemImport()}>
              {t("envImportSelected")} ({selectedSystemKeys.length})
            </button>
          </div>
        </div>
      )}

      {ioOpen && (
        <div className={styles.envSubPanel}>
          <div className={styles.envTools}>
            <button type="button" className={styles.muted} disabled={busy} onClick={() => void exportRedacted("dotenv")}>
              <AliIcon name="download" size={14} />{t("envExportDotenv")}
            </button>
            <button type="button" className={styles.muted} disabled={busy} onClick={() => void exportRedacted("json")}>
              <AliIcon name="download" size={14} />{t("envExportJson")}
            </button>
          </div>
          <textarea
            className={styles.envTextarea}
            rows={5}
            placeholder={t("envImportPlaceholder")}
            aria-label={t("envImportExport")}
            value={ioText}
            onChange={(e) => setIoText(e.target.value)}
          />
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={() => setIoOpen(false)}>{t("cancel")}</button>
            <button type="button" className={styles.primary} disabled={busy || !ioText.trim()} onClick={() => void commitTextImport()}>
              <AliIcon name="upload" size={14} />{t("envImportApply")}
            </button>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className={styles.empty}>
          <strong>{t("envEmpty")}</strong>
          <small>{t("envEmptyHint")}</small>
        </div>
      ) : (
        <div className={styles.envRows}>
          {rows.map((row) => (
            <div key={row.localId} className={styles.envRow} data-disabled={!row.enabled || undefined}>
              <div className={styles.envRowMain}>
                <input
                  type="text"
                  className={styles.envInput}
                  aria-label={t("envKey")}
                  placeholder="KEY_NAME"
                  value={row.key}
                  disabled={busy}
                  onChange={(e) => updateRow(row.localId, { key: e.target.value })}
                />
                <input
                  type={row.secret && !row.revealed ? "password" : "text"}
                  className={styles.envInput}
                  aria-label={t("envValue")}
                  placeholder={row.secret && row.hasSavedSecret && !row.dirtyValue ? t("envSecretPlaceholder") : t("envValue")}
                  value={row.value}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(e) => updateRow(row.localId, { value: e.target.value, dirtyValue: true })}
                />
                {row.secret && (
                  <button
                    type="button"
                    className={styles.icon}
                    aria-label={row.revealed ? t("envHide") : t("envShow")}
                    title={row.revealed ? t("envHide") : t("envShow")}
                    disabled={busy}
                    onClick={() => void revealRow(row)}
                  >
                    <AliIcon name="eye" size={15} />
                  </button>
                )}
                <button
                  type="button"
                  className={styles.icon}
                  aria-label={`${t("envRemove")} ${row.key || ""}`.trim()}
                  title={t("envRemove")}
                  disabled={busy}
                  onClick={() => removeRow(row.localId)}
                >
                  <AliIcon name="delete" size={15} />
                </button>
              </div>
              <div className={styles.envRowMeta}>
                <label className={styles.envCheckbox}>
                  <input
                    type="checkbox"
                    checked={row.secret}
                    disabled={busy}
                    onChange={(e) => updateRow(row.localId, {
                      secret: e.target.checked,
                      revealed: false,
                    })}
                  />
                  <span>{t("envSecret")}</span>
                </label>
                <label className={styles.envCheckbox}>
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    disabled={busy}
                    onChange={(e) => updateRow(row.localId, { enabled: e.target.checked })}
                  />
                  <span>{t("envEnabled")}</span>
                </label>
                <input
                  type="text"
                  className={styles.envNoteInput}
                  aria-label={t("envNote")}
                  placeholder={t("envNote")}
                  value={row.description}
                  disabled={busy}
                  onChange={(e) => updateRow(row.localId, { description: e.target.value })}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {snapshot && snapshot.effective.length > 0 && (
        <details className={styles.envPreview}>
          <summary>{t("envEffective")} ({snapshot.effective.length})</summary>
          <div className={styles.envPreviewList}>
            {snapshot.effective.map((item) => (
              <div key={item.key} className={styles.envPreviewRow}>
                <code>{item.key}</code>
                <span className={styles.envPreviewVal}>{item.maskedValue}</span>
                <small>{item.source === "identity" ? t("envScopeIdentity") : t("envScopeWorkspace")}</small>
              </div>
            ))}
          </div>
        </details>
      )}

      {liveStats.total > 0 && (
        <small className={styles.hint}>
          {t("envLiveActive", { total: liveStats.total, idle: liveStats.idle, busy: liveStats.busy })}
        </small>
      )}

      {error && <div className={styles.error} role="alert" style={{ marginInline: 0 }}>{error}</div>}
      {notice && <div className={styles.envNotice} role="status">{notice}</div>}

      <div className={styles.envFooter}>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => void applyLive()}>
          <AliIcon name="reload" size={14} />{t("envApply")}
        </button>
        <button type="button" className={styles.primary} disabled={busy || !dirty} onClick={() => void saveRows()}>
          {busy ? t("working") : t("envSave")}
        </button>
      </div>
    </div>
  );
}
