"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import type { CollaborationRoom, RoomMember } from "@/lib/room-types";
import type { SessionInfo } from "@/lib/types";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { announceProfileChange, announceProfileDelete } from "./profileChanges";
import { announceDirectModelChanges } from "@/hooks/useDirectModelChanges";
import { identityKey, identityTones, starterIdentities, type Identity, type IdentityDraft } from "@/lib/identities/types";
import { AliIcon } from "../AliIcon";
import { requestConfirmation } from "../ConfirmDialog";
import { DirectoryPicker } from "../DirectoryPicker";
import { actorOf, directory, identityAction } from "./client";
import { IdentityEnvVars } from "./IdentityEnvVars";
import { IdentityForm } from "./IdentityForm";
import { IdentitySchedule } from "./IdentitySchedule";
import { IdentityNotes } from "./IdentityNotes";
import { IdentityAvatar } from "./IdentityAvatar";
import { useIdentityText } from "./labels";
import styles from "./IdentityPanel.module.css";

export type IdentityView = "directory" | "group" | "invite";
interface Props {
  mode: IdentityView;
  cwd?: string | null;
  room?: CollaborationRoom;
  member?: RoomMember;
  directSession?: SessionInfo;
  showMemory?: boolean;
  close: () => void;
  onAdvanced?: () => void;
  onAutomation?: (id: string) => void;
  onRoom: (room: CollaborationRoom) => void;
  onDirect?: (session: SessionInfo) => void;
}
type Pickable = Identity | (IdentityDraft & { starter: string });
const blank = (): IdentityDraft => ({ name: "", specialty: "", tone: "ocean", learning: true });

type ProfileDraft = IdentityDraft & { sessionModel?: true };
function draftOf(person?: Identity, member?: RoomMember): ProfileDraft {
  if (member?.identity) {
    const o = member.identity.overrides;
    return { name: o.name ?? "", specialty: o.specialty ?? "", model: o.model, sessionModel: o.sessionModel, tone: member.identity.tone };
  }
  if (person) return { name: person.name, specialty: person.specialty, tone: person.tone, model: person.model, learning: person.learning, autonomous: person.autonomous };
  return blank();
}

function creationKey(signature: string) {
  const key = "piora-identity-room-submission";
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (saved?.signature === signature && typeof saved.id === "string") return saved.id as string;
  } catch { /* Ignore a damaged draft. */ }
  const id = crypto.randomUUID();
  try { localStorage.setItem(key, JSON.stringify({ id, signature })); } catch { /* In-memory retry below. */ }
  return id;
}

export function IdentityPanel({ mode, cwd: initial, room, member, directSession, showMemory, onAutomation, onAdvanced, onRoom, onDirect, close }: Props) {
  const { locale } = useI18n();
  const t = useIdentityText();
  const zh = locale === "zh-CN";
  const [cwd, setCwd] = useState(isProjectlessChatCwd(initial) ? "" : initial ?? "");
  const directId = directSession?.identity?.id;
  const [picker, setPicker] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [disabledGlobally, setDisabledGlobally] = useState(false);
  const [people, setPeople] = useState<Identity[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [group, setGroup] = useState(mode !== "directory");
  const [draft, setDraft] = useState<ProfileDraft | null>(() => member ? draftOf(undefined, member) : null);
  const [editorId, setEditorId] = useState<string | undefined>(member?.identity?.id ?? directId);
  const [tab, setTab] = useState<"profile" | "memory" | "env" | "scheduled">(showMemory ? "memory" : "profile");
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const submission = useRef<{ id: string; signature: string } | null>(null);
  const person = people.find(p => p.id === editorId);
  const actor = room ? actorOf(room) : undefined;
  const active = people.filter(p => !p.archived);
  const retired = people.filter(p => p.archived);
  const suggested = starterIdentities(zh).filter(p => !people.some(item => item.starter === p.starter));
  const existing = new Set(room?.members.map(m => m.identity?.id));
  const limit = Math.max(0, 12 - (room?.members.length ?? 0));
  const needle = query.toLocaleLowerCase().trim();
  const matches = (p: Pickable) => !needle || (p.name + " " + p.specialty).toLocaleLowerCase().includes(needle);
  const visible = (archived ? retired : active).filter(matches);
  const suggestions = archived ? [] : suggested.filter(matches);
  const newName = !archived && !visible.length && !suggestions.length && query.trim().length <= 60 ? query.trim() : "";
  const title = draft ? (member ? t("groupOnly") : person ? person.name : t("create"))
    : archived ? t("archived") : room ? t("invite") : group ? t("group") : t("directory");

  useEffect(() => {
    const controller = new AbortController();
    directory(controller.signal).then(({ identities: list, delegationDisabled }) => {
      if (controller.signal.aborted) return;
      if (directId) {
        const activePerson = list.find(p => p.id === directId);
        if (!activePerson) throw new Error("Missing profile");
        setDraft(draftOf(activePerson));
      }
      setDisabledGlobally(!!delegationDisabled);
      setPeople(list);
      setLoadFailed(false);
    }).catch(() => { if (!controller.signal.aborted) setLoadFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [retry, directId]);

  function back() {
    if (inFlight.current) return;
    setError(""); setTab("profile"); setArchiveConfirm(false);
    if (member || directId) return close();
    if (draft) { setDraft(null); setEditorId(undefined); }
    else if (archived) setArchived(false);
    else if (group && mode === "directory") setGroup(false);
    else return close();
    requestAnimationFrame(() => search.current?.focus());
  }
  useFocusTrap(dialog, !picker && !confirming, { initialFocus: search, onEscape: () => {
    if (query && !draft) { setQuery(""); search.current?.focus(); }
    else back();
  } });

  async function perform(job: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError("");
    try { await job(); }
    catch (e) { setError(e instanceof Error ? e.message : t("error")); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function openProfile(item?: Identity) {
    const tones = [...active, ...suggested].map(p => p.tone);
    const fresh = blank();
    fresh.name = newName;
    fresh.tone = identityTones.find(tone => !tones.includes(tone)) ?? identityTones[active.length % identityTones.length];
    setEditorId(item?.id); setDraft(item ? draftOf(item) : fresh); setError(""); setTab("profile"); setArchiveConfirm(false);
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>("input")?.focus());
  }
  function select(key: string) {
    setError("");
    setSelected(current => current.includes(key) ? current.filter(k => k !== key) : current.length < limit ? [...current, key] : current);
  }
  function browse(event: KeyboardEvent<HTMLElement>) {
    if (busy || loading || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>("[data-identity-row]:enabled") ?? []);
    const searching = event.currentTarget === search.current;
    if (searching && event.key === "Enter" && needle && !archived) {
      event.preventDefault();
      if (newName && (!group || selected.length < limit)) openProfile();
      else if (rows.length === 1 && visible.length + suggestions.length === 1) {
        rows[0].click();
        if (group) setQuery("");
      } else rows[0]?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = rows.findIndex(row => row === event.currentTarget);
      const next = searching ? event.key === "ArrowDown" ? 0 : rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
      (rows[next] ?? search.current)?.focus();
    }
  }
  const direct = (key: string, fresh = false) => perform(async () => {
    const { session } = await identityAction("direct", { key, cwd, locale, fresh });
    onDirect?.(session); close();
  });
  function selectWorkspace(path: string) {
    void perform(async () => {
      setWorkspaceError("");
      try {
        const response = await fetch("/api/cwd/validate", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd: path }),
        });
        const body = await response.json();
        if (!response.ok || !body.success || !body.cwd) throw new Error(body.error || t("error"));
        setCwd(body.cwd); setPicker(false);
      } catch (err) { setWorkspaceError(err instanceof Error ? err.message : t("error")); }
    });
  }
  function commit() {
    if (!selected.length || loading || loadFailed) return;
    void perform(async () => {
      const stableKeys = selected.map(key => {
        const starter = people.find(p => p.id === key)?.starter;
        return starter ? "starter:" + starter : key;
      });
      const signature = JSON.stringify([room?.id, cwd, stableKeys]);
      if (submission.current?.signature !== signature) submission.current = { id: creationKey(signature), signature };
      const { room: saved } = await identityAction(room ? "invite" : "createRoom", {
        actor, roomId: room?.id, cwd, keys: selected, locale, clientCreationId: submission.current.id,
      });
      try { localStorage.removeItem("piora-identity-room-submission"); } catch { /* No local draft. */ }
      onRoom(saved); close();
    });
  }
  function save() {
    if (!draft || (!member && !draft.name.trim())) return;
    void perform(async () => {
      if (member && room) {
        const { room: updated } = await identityAction("override", {
          roomId: room.id, actor, memberId: member.memberId, revision: member.profile.revision,
          overrides: { name: draft.name, specialty: draft.specialty, model: draft.model, sessionModel: draft.sessionModel },
        });
        onRoom(updated); close(); return;
      }
      const { identity, modelSessionIds } = await identityAction("save", { profile: draft, id: person?.id, revision: person?.revision });
      announceDirectModelChanges(modelSessionIds, identity.model);
      announceProfileChange(identity);
      if (directId) return close();
      setPeople([identity, ...people.filter(p => p.id !== identity.id)]);
      if (!person && group) select(identity.id);
      setQuery(""); setDraft(null); setEditorId(undefined);
      requestAnimationFrame(() => search.current?.focus());
    });
  }
  function archive(person: Identity) {
    void perform(async () => {
      const { identity } = await identityAction("archive", { id: person.id, revision: person.revision, archived: !person.archived });
      announceProfileChange(identity);
      if (directId) return close();
      setPeople(people.map(p => p.id === identity.id ? identity : p)); setSelected(selected.filter(k => k !== identity.id));
      setEditorId(undefined); setDraft(null); setArchiveConfirm(false); setArchived(false); setQuery("");
    });
  }
  function permanentlyDelete(target: Identity) {
    if (target.starter) return;
    void perform(async () => {
      const { preview } = await identityAction("deletionPreview", { id: target.id });
      const lines = [t("deleteBodyBase", { name: preview.name })];
      if (preview.directCount > 0) lines.push(t("deleteBodyDirect", { count: preview.directCount }));
      if (preview.roomCount > 0) lines.push(t("deleteBodyRoom", { count: preview.roomCount }));
      if (preview.directCount === 0 && preview.roomCount === 0) lines.push(t("deleteBodyNoRefs"));
      setConfirming(true);
      let approved = false;
      try {
        approved = await requestConfirmation({
          title: t("deleteTitle"),
          message: lines.join("\n"),
          confirmLabel: t("deleteConfirm"),
          cancelLabel: t("cancel"),
          focusCancel: true,
          tone: "danger",
        });
      } finally {
        setConfirming(false);
      }
      if (!approved) return;
      await identityAction("delete", { id: target.id, revision: preview.revision });
      announceProfileDelete(target.id);
      if (directId) return close();
      const remaining = people.filter(p => p.id !== target.id);
      setPeople(remaining);
      setSelected(current => current.filter(k => k !== target.id));
      setEditorId(undefined);
      setDraft(null);
      setArchiveConfirm(false);
      if (archived && !remaining.some(p => p.archived)) setArchived(false);
      setQuery("");
    });
  }

  function rows(items: Pickable[], label: string, hint?: string) {
    return items.length > 0 ? <section className={styles.block} aria-label={label}>
      <div className={styles.caption}><h3>{label}</h3>{hint && <span>{hint}</span>}</div>
      {items.map(item => {
        const key = identityKey(item);
        const joined = existing.has(key);
        const checked = selected.includes(key);
        const choose = group && !archived;
        const saved = "id" in item ? item : undefined;
        const disabled = busy || joined || (choose && !checked && selected.length >= limit);
        return <div key={key} className={styles.row} data-picked={checked && choose}>
          <button type="button" data-identity-row onKeyDown={browse} aria-pressed={choose ? checked : undefined}
            className={styles.person} disabled={disabled}
            onClick={() => { if (archived && saved) archive(saved); else if (choose) select(key); else void direct(key); }}>
            <IdentityAvatar tone={item.tone} size={choose ? 38 : 44} shape={choose ? "tile" : "circle"} />
            <span className={styles.bio}><strong>{item.name}</strong><span>{item.specialty || t("general")}</span></span>
            {joined || archived ? <small>{t(archived ? "restore" : "joined")}</small>
              : choose ? <span className={styles.check}>{checked && <AliIcon name="check" size={15}/>}</span>
              : !saved ? <AliIcon name="chevron-right" size={16}/> : null}
          </button>
          {saved && !choose && !archived && <button type="button" disabled={busy} className={styles.icon}
            aria-label={t("details") + " " + item.name} title={t("details")} onClick={() => openProfile(saved)}>
            <AliIcon name="ellipsis" size={19}/></button>}
          {saved && archived && !saved.starter && <button type="button" disabled={busy} className={`${styles.icon} ${styles.dangerIcon}`}
            aria-label={t("delete") + " " + item.name} title={t("delete")} onClick={() => permanentlyDelete(saved)}>
            <AliIcon name="delete" size={16}/></button>}
        </div>;
      })}
    </section> : null;
  }
  const hasBack = !directId && !member && (draft || archived || (group && mode === "directory"));
  const list = !directId && !draft && !loadFailed;
  const roster = group && list ? selected.flatMap(key => {
    const item = [...active, ...suggested].find(person => identityKey(person) === key);
    return item ? [{ item, key }] : [];
  }) : [];
  return createPortal(<>
    <div className={styles.shade} onMouseDown={e => { if (e.target === e.currentTarget && !busy && !confirming) back(); }}>
      <section ref={dialog} className={styles.panel} data-group={group && list}
        data-short-list={active.length + suggested.length <= 4 || undefined} role="dialog" aria-modal="true" aria-label={title}>
        <header className={styles.head}>
          {hasBack && <button type="button" className={styles.icon} onClick={back} aria-label={t("back")} disabled={busy}><AliIcon name="arrowleft" size={18}/></button>}
          {member && <IdentityAvatar tone={member.identity?.tone ?? "ocean"} size={32}/>}
          <h2>{title}</h2>
          {!room && !directId && !draft && !archived && <button type="button" disabled={busy} className={styles.project} title={cwd || undefined} aria-label={t("workspace")} onClick={() => setPicker(true)}>
            <AliIcon name="folder" size={15}/><span>{cwd ? cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : t("noProject")}</span><AliIcon name="chevron-down" size={12}/>
          </button>}
          <button type="button" aria-label={t("close")} className={styles.icon} disabled={busy} onClick={close}><AliIcon name="close" size={17}/></button>
        </header>
        {list && <div className={styles.tools}>
          <label className={styles.search}><AliIcon name="search" size={17}/>
            <input ref={search} type="search" aria-label={t("search")} placeholder={t("search")} autoComplete="off"
              value={query} onKeyDown={browse} onChange={e => setQuery(e.target.value)} />
          </label>
          {!archived && <button type="button" className={styles.link} title={t("create")} disabled={busy || loading || (group && selected.length >= limit)}
            onClick={() => openProfile()}><AliIcon name="plus" size={17}/>{t("add")}</button>}
        </div>}
        {roster.length > 0 && <div className={styles.roster} role="group" aria-label={t("selected")}>
          {roster.map(({ item, key }) => <button key={key} type="button" disabled={busy} onClick={() => select(key)}
            aria-label={zh ? `取消选择 ${item.name}` : `Deselect ${item.name}`}>
            <IdentityAvatar tone={item.tone} size={22} /><span>{item.name}</span><AliIcon name="close" size={12} />
          </button>)}
        </div>}
        {person && draft && <div className={styles.tabs}>
          <button type="button" aria-pressed={tab === "profile"} onClick={() => setTab("profile")}>{t("personal")}</button>
          <button type="button" aria-pressed={tab === "memory"} onClick={() => setTab("memory")}>{t("memory")}</button>
          {!member && <button type="button" aria-pressed={tab === "env"} onClick={() => setTab("env")}>{t("env")}</button>}
          {directSession && onAutomation && <button type="button" aria-pressed={tab === "scheduled"} onClick={() => setTab("scheduled")}>{t("scheduled")}</button>}
        </div>}
        <div className={styles.body} key={draft ? "form" : "people"}>
          {loading ? <div className={styles.empty} role="status">{t("loading")}</div> :
            loadFailed ? <div className={styles.empty} role="alert">{t("loadError")}
              <button className={styles.link} onClick={() => { setLoading(true); setRetry(v => v + 1); }}>{t("retry")}</button></div>
            : tab === "scheduled" && directSession && onAutomation
              ? <IdentitySchedule session={directSession} open={id => { close(); onAutomation(id); }}/>
            : draft ? tab === "memory" && person
              ? <IdentityNotes id={person.id} cwd={cwd} roomId={room?.id} actor={actor} sessionId={directSession?.id}/>
              : tab === "env" && person && !member
                ? <IdentityEnvVars identityId={person.id} cwd={cwd}/>
              : <form id="identity-profile" className={styles.form} onSubmit={e => { e.preventDefault(); save(); }}>
                <IdentityForm disabledGlobally={disabledGlobally} draft={draft} set={setDraft} person={person} member={member} cwd={cwd}/>
                {person && !member && <div className={styles.utility}>
                  {onDirect && !person.archived && <button type="button" className={styles.link} disabled={busy} onClick={() => void direct(person.id, true)}>{t("fresh")}</button>}
                  <div className={styles.utilityActions}>
                    {!person.archived && <button type="button" disabled={busy} className={styles.muted} onClick={() => setArchiveConfirm(v => !v)}>{t("archive")}</button>}
                    {!person.starter && <button type="button" disabled={busy} className={styles.danger} onClick={() => permanentlyDelete(person)}>{t("delete")}</button>}
                  </div>
                </div>}
                {archiveConfirm && person && <div className={styles.warning}>{t("archiveHint")}
                  <button className={styles.danger} type="button" disabled={busy} onClick={() => archive(person)}>{t("archive")}</button>
                </div>}
              </form>
            : <>
              {rows(visible, archived ? t("archived") : t("mine"))}
              {rows(suggestions, t("featured"), t("savedOnUse"))}
              {!suggestions.length && !visible.length && <div className={styles.empty}>
                {t("empty")}
                {newName && (!group || selected.length < limit) && <button className={styles.link} type="button" disabled={busy} onClick={() => openProfile()}>
                  <AliIcon name="plus" size={15}/>{t("createFromSearch")}
                </button>}
              </div>}
              {!group && !archived && retired.length > 0 && <button type="button" className={styles.muted} onClick={() => {setArchived(true);setQuery("");}}>
                <AliIcon name="archive" size={16}/>{t("archived")} · {retired.length}</button>}
            </>}
        </div>
        {error && <div className={styles.error} role="alert">{error}</div>}
        {tab === "profile" && !archived && (!directId || draft) && <footer className={styles.foot}>
          {draft ? <>
            {member && <button className={styles.link} disabled={busy} type="button" onClick={() => setDraft(blank())}>{t("reset")}</button>}
            <button className={styles.secondary} type="button" disabled={busy} onClick={back}>{t("cancel")}</button>
            {person?.archived && !member ? <button className={styles.primary} type="button" disabled={busy} onClick={() => archive(person)}>{t("restore")}</button>
              : <button className={styles.primary} form="identity-profile" type="submit" disabled={loading || busy || loadFailed || (!member && !draft.name.trim())}>
              {busy ? t("working") : group && !member && !person ? t("saveSelect") : t("save")}</button>}
          </> : group ? <>
            {onAdvanced && <button className={styles.muted} type="button" disabled={busy} onClick={onAdvanced}>
              <AliIcon name="sliders" size={15}/>{t("advanced")}</button>}
            <span className={styles.count} aria-live="polite">{selected.length ? t("selected") + " " + selected.length : ""}</span>
            <button type="button" className={styles.primary} onClick={commit} disabled={!selected.length || busy || loading || loadFailed}>
              {busy ? t("working") : t(room ? "invite" : "confirm")}</button>
          </> : <>
            <small>{t("directHint")}</small>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => { setGroup(true); setError(""); setQuery(""); }}>
              <AliIcon name="group-chat" size={16}/>{t("group")}</button>
          </>}
        </footer>}
      </section>
    </div>
    {picker && <DirectoryPicker initialPath={cwd} busy={busy} error={workspaceError} onSelect={selectWorkspace}
      onCancel={() => { if (!busy) { setPicker(false); setWorkspaceError(""); } }}
      clearSelection={cwd ? { label: t("noProject"), onClear: () => { setCwd(""); setWorkspaceError(""); setPicker(false); } } : undefined}/>}
  </>, document.body);
}
