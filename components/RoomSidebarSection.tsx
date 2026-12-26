"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CollaborationRoom } from "@/lib/room-types";
import type { TeamAgentRole } from "@/lib/team-types";
import type { SessionInfo } from "@/lib/types";
import { getRoomBlueprint, getRoomBlueprintMembers, memberAvatarTone, ROOM_BLUEPRINTS, type RoomBlueprintId } from "@/lib/rooms/blueprints";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "./AliIcon";
import { DirectoryPicker } from "./DirectoryPicker";
import { IdentityDirectoryIcon } from "./identities/IdentityAvatar";
import { IdentityPanel, type IdentityView } from "./identities/IdentityPanel";
import { useIdentityText } from "./identities/labels";
import { RoomAvatar, RoomPortrait } from "./RoomUi";
import { identityTones } from "@/lib/identities/types";
import styles from "./RoomSidebarSection.module.css";
import sidebarStyles from "./SessionSidebar.module.css";
import { useSectionDisclosure } from "./sidebar/useSectionDisclosure";

type RoomWithSummary = CollaborationRoom & { summary?: { lastMessage?: { content: string; author: string; seq: number }; phase?: string; pending?: boolean } };
type AgentDraft = { name: string; role?: TeamAgentRole; roleDescription?: string; systemPrompt?: string; personality?: string[]; constraints?: string[]; capabilities?: string[] };
type RoomTemplate = "project" | "custom";
type ManagedRoomForm = { name: string; description: string; cwd: string; template: RoomTemplate; agents: AgentDraft[] };
type ManagedRoomSubmission = ManagedRoomForm & { clientCreationId: string };
type RoomDraft = ManagedRoomForm & { clientCreationId?: string; reuse?: boolean; selectedIds?: string[] };
type Translate = ReturnType<typeof useI18n>["t"];
const defaultAgents = (t: Translate): AgentDraft[] => [1, 2].map(number => ({ name: t("roomUx.defaultMember", { number }) }));
const projectAgents = (t: Translate): AgentDraft[] => [{ name: t("roomUx.defaultCoordinator"), role: "coordinator" }, { name: t("roomUx.defaultWorker"), role: "worker" }, { name: t("roomUx.defaultReviewer"), role: "reviewer" }];
const projectRoleOptions: readonly TeamAgentRole[] = ["coordinator", "planner", "worker", "reviewer", "participant"];
const basename = (path: string) => path.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) ?? path;
const submissionKey = "piora-room-creation-draft";
const draftKey = "piora-room-creation-form";
const pinKey = "piora-room-pins";

// Derive a stable mark from the ID so renaming or reordering a group keeps its icon.
const roomMarks = [
  <g key="hills"><circle cx="26" cy="13" r="6" fill="#fff9e0" /><path d="M0 18 9 13 21 25 32 16 40 21V42H0" fill="#7499a5" /><path d="M0 20q10-2 25 11l15-8v19H0" fill="#2a696f" /></g>,
  <path key="cube" d="m20 8 12 7v11l-12 7-12-7V15zm0 25V21l12-6M20 21 8 15" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round" />,
  <path key="plane" d="m7 18 26-10-8 25-6-9 8-10-11 8z" />,
  <path key="peak" d="M4 30 18 9l7 10 3-4 9 15H4Z" />,
  <path key="spark" d="M20 6Q22 18 34 20 22 22 20 34 18 22 6 20 18 18 20 6Z" />,
  <path key="wave" d="M6 17Q10 10 20 17T34 17M6 25Q10 18 20 25T34 25" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" />,
];

function readRoomDraft(key: string): RoomDraft | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as RoomDraft | null;
    if (!saved || (saved.template !== "project" && saved.template !== "custom")
      || typeof saved.name !== "string" || typeof saved.description !== "string" || typeof saved.cwd !== "string"
      || !Array.isArray(saved.agents) || saved.agents.length < 1 || saved.agents.length > 12
      || saved.agents.some((agent) => !agent || typeof agent.name !== "string"
        || (agent.role !== undefined && !projectRoleOptions.includes(agent.role))
        || (agent.roleDescription !== undefined && typeof agent.roleDescription !== "string"))) return undefined;
    return saved;
  } catch { return undefined; }
}

function submissionMatches(previous: ManagedRoomSubmission, form: ManagedRoomForm): boolean {
  return previous.name === form.name && previous.description === form.description
    && previous.cwd === form.cwd && previous.template === form.template
    && JSON.stringify(previous.agents) === JSON.stringify(form.agents);
}

function editableRoomDraft(t: Translate, saved: RoomDraft | undefined, project: string, selectedSessionId?: string) {
  const defaultIds = selectedSessionId ? [selectedSessionId] : [];
  if (!saved) {
    return {
      cwd: project, name: project ? t("roomUx.projectGroup", { project: basename(project) }) : "", description: "",
      template: "custom" as const, agents: defaultAgents(t), selectedIds: defaultIds, reuse: false,
    };
  }
  return {
    ...saved,
    selectedIds: Array.isArray(saved.selectedIds) ? saved.selectedIds.filter((id) => typeof id === "string") : defaultIds,
    reuse: saved.template === "custom" && saved.reuse === true,
  };
}

function roomMemberError(template: RoomTemplate, agents: AgentDraft[], reuse: boolean) {
  if (reuse && template === "custom") return null;
  if (!agents.length || agents.length > 12 || agents.some((agent) => !agent.name.trim())) return "roomUx.memberNamesRequired";
  if (template === "project" && agents.filter((agent) => agent.role === "coordinator").length !== 1) return "roomUx.coordinatorRequired";
  return null;
}

export function RoomSidebarSection({ sessions, selectedSessionId, selectedRoomId, activeProjectRoot, initialRoomId, refreshKey, onSelectRoom, onSelectSession, onInitialRestoreDone }: {
  onSelectSession?: (session: SessionInfo) => void;
  sessions: SessionInfo[]; selectedSessionId: string | null; selectedRoomId: string | null; activeProjectRoot?: string | null;
  initialRoomId?: string | null; refreshKey?: number; onSelectRoom: (room: CollaborationRoom, isRestore?: boolean) => void; onInitialRestoreDone?: () => void;
}) {
  const { t, locale } = useI18n();
  const label = useIdentityText();
  const [identityView, setIdentityView] = useState<IdentityView>();
  const { collapsed, toggle } = useSectionDisclosure("rooms");
  const [rooms, setRooms] = useState<RoomWithSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [cwd, setCwd] = useState("");
  const [template, setTemplate] = useState<RoomTemplate>("custom");
  const [blueprintId, setBlueprintId] = useState<RoomBlueprintId>("blank");
  const [agents, setAgents] = useState<AgentDraft[]>(() => defaultAgents(t));
  const [reuse, setReuse] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadNoticeDismissed, setLoadNoticeDismissed] = useState(false);
  const [loading, setLoading] = useState(true);
  const refreshRooms = useRef<() => void>(() => {});
  const [pins, setPins] = useState<string[]>([]);
  const [, setReadVersion] = useState(0);
  const submittedRoom = useRef<ManagedRoomSubmission | undefined>(undefined);
  const dialogRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const restored = useRef(false);
  useFocusTrap(dialogRef, open && !picker, { initialFocus: nameRef, onEscape: busy ? undefined : () => setOpen(false) });

  useEffect(() => {
    let disposed = false;
    let active: AbortController | null = null;
    let timer: number | undefined;
    let consecutiveFailures = 0;
    const scheduleRefresh = () => {
      timer = window.setTimeout(() => {
        if (document.visibilityState === "visible") void refresh();
        else scheduleRefresh();
      }, consecutiveFailures === 1 ? 1_000 : 5_000);
    };
    const refresh = async () => {
      // Manual retries, polling and reconnect events share one in-flight request.
      if (disposed || active) return;
      window.clearTimeout(timer);
      const controller = new AbortController();
      active = controller;
      setLoading(true);
      const timeout = window.setTimeout(() => controller.abort(new DOMException("Group loading timed out", "TimeoutError")), 15_000);
      try {
        const response = await fetch("/api/rooms", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body = await response.json();
        if (!Array.isArray(body?.rooms) || body.rooms.some((room: RoomWithSummary | null) => !room || typeof room.id !== "string" || typeof room.name !== "string")) {
          throw new Error("Invalid group list response");
        }
        if (disposed || controller.signal.aborted) return;
        const next = body.rooms as RoomWithSummary[];
        setRooms(next);
        setLoadFailed(false);
        setLoadNoticeDismissed(false);
        consecutiveFailures = 0;
        if (initialRoomId && !restored.current) {
          restored.current = true;
          const room = next.find((candidate) => candidate.id === initialRoomId);
          if (room) onSelectRoom(room, true);
          onInitialRestoreDone?.();
        }
      } catch (reason) {
        if (disposed) return;
        // Retain the last good list; only diagnostics receive the raw exception.
        consecutiveFailures++;
        if (consecutiveFailures <= 2) console.warn("[RoomSidebarSection] GET /api/rooms failed", reason);
        if (consecutiveFailures >= 2) setLoadFailed(true);
      } finally {
        window.clearTimeout(timeout);
        active = null;
        if (!disposed) {
          // Keep the initial loading placeholder during a single transient failure.
          setLoading(consecutiveFailures === 1);
          scheduleRefresh();
        }
      }
    };
    refreshRooms.current = () => { void refresh(); };
    void refresh();
    const refreshVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    const read = () => setReadVersion((version) => version + 1);
    window.addEventListener("online", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("piora:room-read", read);
    try { const saved = JSON.parse(localStorage.getItem(pinKey) ?? "[]"); if (Array.isArray(saved)) setPins(saved.filter((id) => typeof id === "string")); } catch { /* Empty pin preferences. */ }
    return () => {
      disposed = true;
      active?.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
      window.removeEventListener("piora:room-read", read);
    };
    // Sidebar callbacks are owned by the parent; a refresh must not reset its restore lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, initialRoomId]);

  const ordered = useMemo(() => [...rooms].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)) || b.updatedAt - a.updatedAt), [rooms, pins]);
  useEffect(() => {
    if (!open) return;
    try { localStorage.setItem(draftKey, JSON.stringify({ name, description, cwd, template, agents, reuse, selectedIds })); }
    catch { /* The form still works when browser storage is unavailable. */ }
  }, [agents, cwd, description, name, open, reuse, selectedIds, template]);

  const openCreate = () => setIdentityView("group");
  const openAdvanced = () => {
    setIdentityView(undefined);
    const selected = sessions.find((session) => session.id === selectedSessionId);
    const project = activeProjectRoot ?? selected?.projectRoot ?? selected?.cwd ?? "";
    const previous = readRoomDraft(submissionKey);
    if (previous && typeof previous.clientCreationId === "string" && /^[\w-]{8,160}$/u.test(previous.clientCreationId)) {
      submittedRoom.current = { ...previous, clientCreationId: previous.clientCreationId };
    }
    const draft = editableRoomDraft(t, readRoomDraft(draftKey) ?? previous, project, selected?.id);
    setCwd(draft.cwd); setName(draft.name); setDescription(draft.description);
    setTemplate(draft.template); setBlueprintId("blank"); setAgents(draft.agents);
    setSelectedIds(draft.selectedIds); setReuse(draft.reuse);
    setError(null); setOpen(true);
  };
  const edit = () => setError(null);
  const selectTemplate = (value: RoomTemplate) => {
    if (value === template) return;
    edit();
    setTemplate(value);
    setBlueprintId("blank");
    setReuse(false);
    setAgents(value === "project" ? projectAgents(t) : defaultAgents(t));
  };
  const applyBlueprint = (id: RoomBlueprintId) => {
    edit();
    setBlueprintId(id);
    setReuse(false);
    const nextMembers = id === "blank"
      ? defaultAgents(t)
      : getRoomBlueprintMembers(id, locale).map((member) => ({
        name: member.name,
        roleDescription: member.roleDescription,
        systemPrompt: member.systemPrompt,
        personality: member.personality,
        ...(member.constraints ? { constraints: member.constraints } : {}),
        ...(member.capabilities ? { capabilities: member.capabilities } : {}),
      }));
    setAgents(nextMembers);
    const blueprint = getRoomBlueprint(id);
    const lang = locale === "zh-CN" ? "zh-CN" : "en";
    const presetDescriptions = new Set(ROOM_BLUEPRINTS.flatMap((item) => [item.defaultDescription["zh-CN"], item.defaultDescription.en]));
    if (!description.trim() || presetDescriptions.has(description.trim())) {
      setDescription(blueprint.defaultDescription[lang]);
    }
  };
  const create = async () => {
    if (busy || !canCreateRoom) return;
    setBusy(true); setError(null);
    try {
      let project = cwd;
      if (!project) {
        const response = await fetch("/api/default-cwd", { method: "POST" });
        const result = await response.json();
        if (!response.ok || !result.cwd) throw new Error(result.error ?? t("roomUx.invalidProject"));
        project = result.cwd; setCwd(project);
      }
      const title = name.trim() || t("roomUx.projectGroup", { project: basename(project) });
      const selected = sessions.filter((session) => selectedIds.includes(session.id));
      const creator = selected.find((session) => session.id === selectedSessionId) ?? selected[0];
      let body: object;
      if (template === "custom" && reuse && creator) {
        body = { name: title, description, cwd: project, sessionId: creator.id, sessionName: creator.name ?? creator.id.slice(0, 8),
          members: selected.filter((session) => session.id !== creator.id).map((session) => ({ sessionId: session.id, sessionName: session.name ?? session.id.slice(0, 8), cwd: session.cwd, projectRoot: session.projectRoot, role: "participant" })) };
      } else {
        const form = { name: title, description, cwd: project, template, agents };
        const previous = submittedRoom.current;
        const clientCreationId = previous && submissionMatches(previous, form) ? previous.clientCreationId : crypto.randomUUID();
        const managed = { clientCreationId, ...form };
        submittedRoom.current = managed;
        try { localStorage.setItem(submissionKey, JSON.stringify(managed)); } catch { /* The in-memory submission can still be retried. */ }
        body = managed;
      }
      const response = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok || !result.room) throw new Error(typeof result.error === "string" ? result.error : result.error?.message ?? `HTTP ${response.status}`);
      submittedRoom.current = undefined;
      try { localStorage.removeItem(draftKey); localStorage.removeItem(submissionKey); } catch { /* Form will still close. */ }
      setOpen(false); setRooms((previous) => [result.room, ...previous.filter((room) => room.id !== result.room.id)]); onSelectRoom(result.room);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); refreshRooms.current(); }
    finally { setBusy(false); }
  };
  const memberError = roomMemberError(template, agents, reuse);
  const canCreateRoom = !memberError && (!reuse || sessions.some((session) => selectedIds.includes(session.id)));
  const roleLabel = (role?: TeamAgentRole) => t(`roomUx.${role === "coordinator" ? "lead" : role ?? "participant"}`);
  const roleHint = (role?: TeamAgentRole) => t(
    role === "coordinator" ? "roomUx.leadHint"
      : role === "planner" ? "roomUx.plannerHint"
        : role === "reviewer" ? "roomUx.reviewerHint"
          : role === "participant" ? "roomUx.participantHint"
            : "roomUx.workerHint",
  );
  const updateProjectAgentRole = (index: number, nextRole: TeamAgentRole) => {
    edit();
    setAgents((previous) => previous.map((item, i) => {
      if (i === index) return { ...item, role: nextRole };
      if (nextRole === "coordinator" && item.role === "coordinator") return { ...item, role: "worker" };
      return item;
    }));
  };
  const removeAgentAt = (index: number) => {
    edit();
    setAgents((previous) => {
      const next = previous.filter((_, i) => i !== index);
      if (template === "project" && next.length > 0 && !next.some((item) => item.role === "coordinator")) {
        next[0] = { ...next[0], role: "coordinator" };
      }
      return next;
    });
  };
  const addMemberRow = () => {
    edit();
    if (template === "project") {
      setAgents((previous) => [...previous, { name: `${t("roomUx.worker")}${previous.length + 1}`, role: "worker" }]);
      return;
    }
    setAgents((previous) => [
      ...previous.map(({ role: _discardRole, ...rest }) => {
        void _discardRole;
        return rest;
      }),
      { name: `${t("roomUx.participant")}${previous.length + 1}` },
    ]);
  };
  const togglePin = (id: string) => {
    const next = pins.includes(id) ? pins.filter((item) => item !== id) : [...pins, id];
    setPins(next); try { localStorage.setItem(pinKey, JSON.stringify(next)); } catch { /* Session-only pinning. */ }
  };
  const renderListStatus = () => {
    if (loadFailed) {
      if (loadNoticeDismissed || open) return null;
      return <div className={styles.inlineError} role="alert">
        <span>{t("roomUx.loadGroupsFailed")}</span>
        <div className={styles.errorActions}>
          <button type="button" className={styles.retryButton} disabled={loading} onClick={() => refreshRooms.current()}>{t(loading ? "roomUx.retryingGroups" : "common.retry")}</button>
          <button type="button" className={styles.closeButton} aria-label={t("roomUx.dismissLoadGroupsError")} onClick={() => setLoadNoticeDismissed(true)}><AliIcon name="close" size={14} /></button>
        </div>
      </div>;
    }
    if (rooms.length) return null;
    return loading ? <p className={styles.loading} role="status">{t("roomUx.loadingGroups")}</p> : <button type="button" className={styles.empty} onClick={openCreate}>{t("roomUx.noGroups")}<AliIcon name="plus" size={13} /></button>;
  };

  const renderAdvancedDialog = () => createPortal(
    <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setOpen(false); }}>
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="room-create-title">
        <header className={styles.dialogHeader}>
          <div>
            <h2 id="room-create-title">{label("advanced")}</h2>
            <p>{t(template === "project" ? "roomUx.projectTeamHint" : "roomUx.customHint")}</p>
          </div>
          <div className={styles.templates} role="group" aria-label={t("roomUx.projectTeam")}>
            {(["custom", "project"] as const).map((value) => (
              <button key={value} type="button" aria-pressed={template === value} disabled={busy}
                title={t(value === "project" ? "roomUx.projectTeamHint" : "roomUx.customHint")} onClick={() => selectTemplate(value)}>
                {t(value === "project" ? "roomUx.projectTeam" : "roomUx.custom")}
              </button>
            ))}
          </div>
          <button type="button" className={styles.closeButton} aria-label={t("roomUx.close")} disabled={busy} onClick={() => setOpen(false)}><AliIcon name="close" size={16} /></button>
        </header>
        <div className={styles.dialogBody}>
          {template === "custom" && !reuse && (
            <div className={styles.blueprints} role="group" aria-label={t("roomUx.blueprintsLabel")}>
              <span>{t("roomUx.blueprintsLabel")}</span>
              {ROOM_BLUEPRINTS.map((item) => (
                <button key={item.id} type="button" aria-pressed={blueprintId === item.id} disabled={busy}
                  title={t(item.hintKey)} onClick={() => applyBlueprint(item.id)}>{t(item.labelKey)}</button>
              ))}
            </div>
          )}
          <div className={styles.createColumns}>
            <div className={styles.createFields}>
              <label className={styles.field}>
                <span>{t("roomUx.name")}</span>
                <input ref={nameRef} value={name} disabled={busy} maxLength={120} placeholder={t("roomUx.projectGroup", { project: "Piora" })} onChange={(event) => { edit(); setName(event.target.value); }} />
              </label>
              <div className={styles.field}>
                <span>{t("roomUx.project")}</span>
                <button type="button" className={styles.projectPicker} disabled={busy} onClick={() => setPicker(true)}>
                  <AliIcon name="folder-open" size={18} /><span>{cwd ? basename(cwd) : t("roomUx.project")}</span><AliIcon name="chevron-down" size={15} />
                </button>
                <small>{cwd || t("roomUx.autoSessions")}</small>
              </div>
              <label className={styles.field}>
                <span className={styles.descriptionLabel}>{t("roomUx.description")}<small>{description.length}/2000</small></span>
                <textarea value={description} disabled={busy} rows={4} maxLength={2000} placeholder={t("roomUx.descriptionHint")} onChange={(event) => { edit(); setDescription(event.target.value); }} />
              </label>
              {template === "custom" && (sessions.length > 0 || reuse) && (
                <label className={styles.reuseOption}>
                  <span>{t("roomUx.reuse")}</span>
                  <input type="checkbox" checked={reuse} disabled={busy} onChange={(event) => { edit(); setReuse(event.target.checked); }} />
                </label>
              )}
            </div>
            <section className={styles.createMembers}>
              <div className={styles.memberHeading}>
                <h3>{t("roomUx.initialMembers")}</h3>
                <span>{reuse ? sessions.filter(session => selectedIds.includes(session.id)).length : agents.length}</span>
              </div>
              {reuse ? (
                <div className={styles.existingSessions}>
                  {sessions.map((session) => (
                    <label key={session.id}>
                      <input type="checkbox" checked={selectedIds.includes(session.id)} disabled={busy} onChange={() => {
                        edit();
                        setSelectedIds(previous => previous.includes(session.id) ? previous.filter(id => id !== session.id) : [...previous, session.id]);
                      }} />
                      <span>{session.name || session.firstMessage?.slice(0, 40) || session.id.slice(0, 8)}<small>{session.cwd}</small></span>
                    </label>
                  ))}
                </div>
              ) : <>
                {agents.map((agent, index) => (
                  <div key={index} className={styles.agentRow}>
                    {template === "custom" ? <RoomPortrait name={agent.name} savedTone={identityTones[index % identityTones.length]} /> : <RoomAvatar name={agent.name} role={agent.role} />}
                    <div className={styles.agentCopy}>
                      <div className={styles.agentHeader}>
                        <input aria-label={`${t("roomUx.memberName")} ${index + 1}`} value={agent.name} maxLength={120} disabled={busy}
                          onChange={(event) => { edit(); setAgents((previous) => previous.map((item, i) => i === index ? { ...item, name: event.target.value } : item)); }} />
                        {template === "project" && (
                          <select aria-label={`${t("roomUx.role")} ${index + 1}`} value={agent.role ?? "worker"} disabled={busy} onChange={(event) => updateProjectAgentRole(index, event.target.value as TeamAgentRole)}>
                            {projectRoleOptions.map((roleOption) => <option key={roleOption} value={roleOption}>{roleLabel(roleOption)}</option>)}
                          </select>
                        )}
                      </div>
                      {template === "custom" ? (
                        <textarea aria-label={`${t("roomUx.customIdentity")} ${index + 1}`} placeholder={t("roomUx.customIdentityHint")} rows={2}
                          value={agent.roleDescription ?? ""} maxLength={4000} disabled={busy}
                          onChange={(event) => { edit(); setAgents((previous) => previous.map((item, i) => i === index ? { ...item, roleDescription: event.target.value } : item)); }} />
                      ) : <small>{roleHint(agent.role)}</small>}
                    </div>
                    <button type="button" className={styles.closeButton} disabled={busy || agents.length === 1} aria-label={`${t("roomUx.removeMember")} ${agent.name}`} onClick={() => removeAgentAt(index)}><AliIcon name="close" size={15} /></button>
                  </div>
                ))}
                <button type="button" className={styles.addMember} disabled={busy || agents.length >= 12} onClick={addMemberRow}>
                  <AliIcon name="plus" size={16} />{t("roomUx.addMember")}
                </button>
                <p className={styles.memberHint}>{t("roomUx.autoSessions")}</p>
                {memberError ? <p className={styles.error}>{t(memberError)}</p> : null}
              </>}
            </section>
          </div>
        </div>
        {busy ? <p className={styles.creating} role="status"><span />{t("roomUx.creating")}</p> : null}
        {error ? <div className={styles.error} role="alert">{error}</div> : null}
        <footer className={styles.dialogActions}>
          <span><AliIcon name="setting" size={17} />{t("roomUx.inheritModel")}</span>
          <button type="button" disabled={busy} onClick={() => setOpen(false)}>{t("roomUx.cancel")}</button>
          <button type="button" className={styles.primary} disabled={busy || !canCreateRoom} onClick={() => void create()}>
            {t(busy ? "roomUx.creating" : error ? "roomUx.retryCreate" : "roomUx.createGroup")}
          </button>
        </footer>
      </section>
    </div>, document.body,
  );

  return <>
    {onSelectSession && (
      <div className={sidebarStyles.primaryNav}>
        <button type="button" className={sidebarStyles.navButton} onClick={() => setIdentityView("directory")}>
          <IdentityDirectoryIcon />
          <span>{label("directory")}</span>
          <AliIcon name="chevron-right" size={13} />
        </button>
      </div>
    )}
    {identityView && <IdentityPanel mode={identityView} cwd={activeProjectRoot} close={() => setIdentityView(undefined)}
      onDirect={onSelectSession} onAdvanced={openAdvanced} onRoom={saved => {
        setRooms(previous => [saved, ...previous.filter(item => item.id !== saved.id)]);
        onSelectRoom(saved);
      }}/>}
    <section className={sidebarStyles.chatSection} aria-label={t("roomUx.groups")}>
    <div className={`${sidebarStyles.sectionLabel} ${sidebarStyles.projectsHeader}`}>
      <button type="button" className={sidebarStyles.projectsHeaderToggle} onClick={toggle} aria-expanded={!collapsed}>
        <span>{t("roomUx.groups")}</span><AliIcon name="chevron-right" size={11} className={collapsed ? undefined : sidebarStyles.projectsHeaderChevronOpen} />
      </button>
      <button type="button" className={`${sidebarStyles.rowAction} ${styles.createRoom}`} onClick={openCreate}
        aria-label={t("roomUx.create")} title={t("roomUx.create")}><AliIcon name="plus" size={15} /></button>
    </div>
    {!collapsed && <div className={`${sidebarStyles.chatSessionList} ${styles.list}`}>
      {ordered.map((room) => {
        const mark = memberAvatarTone(room.id);
        const summary = room.summary; const attention = ["waiting_user", "interrupted", "failed"].includes(summary?.phase ?? "");
        let unread = false;
        try { unread = room.id !== selectedRoomId && (summary?.lastMessage?.seq ?? 0) > Number(localStorage.getItem(`pi-room-read:${room.id}`) ?? 0); } catch { /* No persistent unread state. */ }
        return <div key={room.id} className={`${styles.roomRow}${room.id === selectedRoomId ? ` ${styles.selected}` : ""}`}>
          <button type="button" className={styles.roomMain} onClick={() => onSelectRoom(room)}>
            <span className={styles.roomIcon} data-mark={mark}>
              <svg width="32" height="32" viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">{roomMarks[mark]}</svg>
              {unread ? <i className={styles.unreadDot} aria-label={t("roomUx.unread")} /> : null}
            </span>
            <span className={styles.roomCopy}><strong title={room.name}>{room.name}</strong><small>{summary?.pending ? t("roomUx.preparing") : attention ? `${t("roomUx.attention")} · ${t(`roomUx.phase.${summary?.phase}`)}` : summary?.lastMessage ? `${summary.lastMessage.author}：${summary.lastMessage.content.replace(/\s+/gu, " ")}` : t("roomUx.noPreview")}</small></span>
            {attention ? <i className={styles.attentionDot} /> : summary?.phase ? <span className={styles.workingDot} /> : null}
          </button>
          <button type="button" className={`${styles.pinButton}${pins.includes(room.id) ? ` ${styles.pinned}` : ""}`} aria-label={`${t(pins.includes(room.id) ? "roomUx.unpin" : "roomUx.pin")} ${room.name}`} onClick={() => togglePin(room.id)}><AliIcon name="bookmark" size={12} /></button>
        </div>;
      })}
      {renderListStatus()}
    </div>}
    {open && renderAdvancedDialog()}
    {picker ? <DirectoryPicker onCancel={() => setPicker(false)} onSelect={(path) => { edit(); setCwd(path); if (!name.trim()) setName(t("roomUx.projectGroup", { project: basename(path) })); setPicker(false); }} /> : null}
    </section>
  </>;
}
