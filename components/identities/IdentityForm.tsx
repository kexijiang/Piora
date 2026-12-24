"use client";
import { useEffect, useState } from "react";
import { fetchModelCatalog, MODEL_PROVIDER_NAMES_CHANGED, modelProviderDisplayName, type ModelCatalogEntry } from "@/lib/model-catalog-client";
import { identityTones, type Identity, type IdentityDraft, type IdentityModel } from "@/lib/identities/types";
import type { RoomMember } from "@/lib/room-types";
import { useIdentityText } from "./labels";
import { IdentityAvatar } from "./IdentityAvatar";
import { AliIcon } from "../AliIcon";
import styles from "./IdentityPanel.module.css";

type ProfileDraft = IdentityDraft & { sessionModel?: true };

function ModelField({ cwd, model, local, sessionModel, change }: {
  cwd: string; model?: IdentityModel; local: boolean; sessionModel?: true;
  change: (value?: IdentityModel, sessionModel?: true) => void;
}) {
  const t = useIdentityText();
  const [list, setList] = useState<ModelCatalogEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    const onProviderNamesChanged = () => setReloadKey((value) => value + 1);
    window.addEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
    return () => window.removeEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetchModelCatalog({ cwd: cwd || undefined, forceRefresh: reloadKey > 0, signal: controller.signal }).then(res => {
      if (!controller.signal.aborted) setList(res.modelList ?? []);
    }).catch(() => {}).finally(() => { if (!controller.signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, [cwd, reloadKey]);
  const key = sessionModel ? "session" : model ? JSON.stringify([model.provider, model.modelId]) : "";
  return <label className={styles.field}>{t("model")}
    <select value={key} onChange={e => {
      const item = list.find(m => JSON.stringify([m.provider, m.id]) === e.target.value);
      change(item && { provider: item.provider, modelId: item.id }, e.target.value === "session" ? true : undefined);
    }}>
      <option value="">{t(local ? "follow" : "auto")}</option>
      {local && <option value="session">{t("auto")}</option>}
      {model && !list.some(m => m.provider === model.provider && m.id === model.modelId) && <option value={key}>
        {modelProviderDisplayName({ provider: model.provider }, list)} / {model.modelId} {loaded ? "(" + t("unavailable") + ")" : ""}
      </option>}
      {list.map(m => <option key={JSON.stringify([m.provider, m.id])} value={JSON.stringify([m.provider, m.id])}>
        {m.providerName ?? m.provider} / {m.name || m.id}
      </option>)}
    </select>
  </label>;
}

export function IdentityForm({ draft, set, person, member, cwd, disabledGlobally }: {
  draft: ProfileDraft; set: (draft: ProfileDraft) => void; person?: Identity; member?: RoomMember; cwd: string; disabledGlobally: boolean;
}) {
  const t = useIdentityText();
  const [advanced, setAdvanced] = useState(!!member || !!draft.model);
  return <>
    {!member && <div role="group" className={styles.tones} aria-label={t("avatar")}>
      {identityTones.map(tone => <button key={tone} type="button" aria-pressed={tone === draft.tone}
        aria-label={t(tone)} onClick={() => set({ ...draft, tone })}>
        <IdentityAvatar tone={tone} size={38}/>
      </button>)}
    </div>}
    <label className={styles.field}>{t(member ? "nickname" : "name")}
      <input maxLength={60} required={!member} autoComplete="off" placeholder={member ? person?.name : t("nameHint")}
        value={draft.name} onChange={e => set({ ...draft, name: e.target.value })} />
    </label>
    <label className={styles.field}><span>{t(member ? "addition" : "specialty")} <small>{t("optional")}</small></span>
      <textarea maxLength={1600} rows={3} value={draft.specialty} placeholder={member ? person?.specialty || t("specialtyHint") : t("specialtyHint")}
        onChange={e => set({ ...draft, specialty: e.target.value })} />
    </label>
    {!member && <button type="button" className={styles.more} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
      {t("more")}<AliIcon name={advanced ? "chevron-down" : "chevron-right"} size={14}/></button>}
    {advanced && <ModelField model={draft.model} local={!!member} sessionModel={draft.sessionModel} cwd={cwd}
      change={(model, sessionModel) => set({ ...draft, model, sessionModel })}/>}
    {advanced && !member && <label className={styles.switchRow}>
      <span>{t("learning")}<small>{t("learningHint")}</small></span>
      <input type="checkbox" checked={draft.learning !== false} onChange={e => set({ ...draft, learning: e.target.checked })}/>
    </label>}
    {advanced && !member && <label className={styles.switchRow}>
      <span>{t("teaming")}<small>{t(disabledGlobally ? "teamingOff" : "teamingHint")}</small></span>
      <input type="checkbox" disabled={disabledGlobally} checked={!disabledGlobally && draft.autonomous !== false}
        onChange={e => set({ ...draft, autonomous: e.target.checked })}/>
    </label>}
    {person && <p className={styles.hint}>{t(member ? "groupHint" : "changeAll")}</p>}
  </>;
}
