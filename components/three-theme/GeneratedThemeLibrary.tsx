"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useCustomThreeScript } from "@/hooks/useCustomThreeScript";
import { listGeneratedThemes, removeGeneratedTheme, type InstalledTheme } from "@/lib/three-wallpaper/generated/storage";
import { downloadGeneratedTheme, useInstalledTheme, usePosterUrl } from "./useInstalledTheme";
import styles from "./GeneratedThemes.module.css";

function Thumbnail({ poster }: { poster: Blob }) {
  const url = usePosterUrl(poster);
  return <span aria-hidden="true" className={styles.thumbnail} style={{ backgroundImage: url ? `url("${url}")` : undefined }} />;
}

export function GeneratedThemeLibrary() {
  const { t } = useI18n();
  const { active, apply, restore, disabled, reducedMotion } = useInstalledTheme();
  const { runtimeStatus } = useCustomThreeScript();
  const [items, setItems] = useState<InstalledTheme[]>([]);
  const [confirm, setConfirm] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let disposed = false;
    void listGeneratedThemes().then(records => {
      if (!disposed) setItems(records);
    }, () => { if (!disposed) setError(true); });
    return () => { disposed = true; };
  }, [active?.id]);

  const remove = async (item: InstalledTheme) => {
    setError(false);
    setRemoving(true);
    try {
      await removeGeneratedTheme(item.id);
      if (active?.id === item.id) restore();
      setItems(current => current.filter(it => it.id !== item.id));
      setConfirm(undefined);
    } catch { setError(true); }
    finally { setRemoving(false); }
  };

  return <section className={styles.library} data-theme-library>
    <h4>{t("themeMaker.library")}</h4>
    <p>{t("themeMaker.hint")}</p>
    {items.map(item => {
      const selected = item.id === active?.id;
      return <div className={styles.row} data-theme-item={item.id} data-active={selected} key={item.id}>
        <Thumbnail poster={item.poster} />
        <div className={styles.identity}>
          <strong>{item.title}</strong>
          <span>{t(selected ? "themeMaker.applied" : item.mode === "dark" ? "themeMaker.dark" : "themeMaker.light")}</span>
        </div>
        <div className={styles.actions}>
          {confirm === item.id ? <>
            <button type="button" disabled={removing} onClick={() => setConfirm(undefined)}>{t("themeMaker.cancel")}</button>
            <button type="button" className={styles.danger} disabled={disabled || removing} onClick={() => void remove(item)}>{t("themeMaker.confirmRemove")}</button>
          </> : <>
            <button type="button" disabled={removing} onClick={() => setConfirm(item.id)}>{t("themeMaker.remove")}</button>
            <button type="button" onClick={() => downloadGeneratedTheme(item)}>{t("themeMaker.export")}</button>
            <button type="button" className={styles.primary} disabled={disabled || removing} onClick={() => selected ? restore() : apply(item)}>
              {t(selected ? "themeMaker.restore" : "themeMaker.use")}
            </button>
          </>}
        </div>
      </div>;
    })}
    {active && reducedMotion && <p>{t("themeMaker.reduced")}</p>}
    {error && <p role="alert" className={styles.error}>{t("themeMaker.storageError")}</p>}
    {active && (runtimeStatus === "error" || runtimeStatus === "unsupported") && <p role="alert" className={styles.error}>{t("themeMaker.still")}</p>}
  </section>;
}
