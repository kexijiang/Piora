"use client";
import { APP_DISPLAY_NAME } from "@/lib/branding";

import { useEffect, useMemo, useRef, useState } from "react";
import { IdentityPanel } from "./identities/IdentityPanel";
import { confirmAndDeleteRoom } from "./room-chat/delete-room";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { IdentityDirectoryIcon } from "./identities/IdentityAvatar";
import { RoomAvatar, RoomPortrait } from "./RoomUi";
import { useIdentityText } from "./identities/labels";
import { identityAction } from "./identities/client";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import {
  getRoomMemberName,
  getRoomMemberSessionId,
  type CollaborationRoom,
  type RoomAuditEntry,
  type RoomMember,
  type RoomMemberRole,
} from "@/lib/room-types";
import type { TeamAgentProfile, TeamPlanApprovalMode, TeamThinkingLevel } from "@/lib/team-types";
import type { SessionInfo } from "@/lib/types";
import { ROOM_MEMBER_REMOVED_EVENT } from "@/lib/room-session-visibility";
import { AliIcon } from "./AliIcon";
import { AITextAreaField } from "./AITextAreaField";
import { requestConfirmation } from "./ConfirmDialog";
import { useCoordinationDraft, useRoomSetting } from "./room-chat/useRoomSetting";
import styles from "./RoomSettingsDialog.module.css";

type Section = "overview" | "agents" | "workspace" | "coordination";
type MemberDraft = TeamAgentProfile & { sessionId: string; capabilitiesText: string; personalityText: string; constraintsText: string; toolNamesText: string; skillNamesText: string };
interface AvailableModelItem {
  id: string;
  name: string;
  provider: string;
  providerName?: string;
}

const CUSTOM_MODEL_SENTINEL = "__custom__";
const encodeModelKey = (provider: string, modelId: string) => `${provider}\u0000${modelId}`;
const decodeModelKey = (key: string): { provider: string; modelId: string } | null => {
  const index = key.indexOf("\u0000");
  if (index <= 0) return null;
  return { provider: key.slice(0, index), modelId: key.slice(index + 1) };
};

function memberDraft(member: RoomMember): MemberDraft {
  return {
    ...structuredClone(member.profile), sessionId: member.binding.sessionId,
    capabilitiesText: member.profile.capabilities.join(", "),
    personalityText: member.profile.personality.join("\n"),
    constraintsText: member.profile.constraints.join("\n"),
    toolNamesText: member.profile.toolPolicy.mode === "allowlist" ? member.profile.toolPolicy.toolNames.join(", ") : "",
    skillNamesText: member.profile.skillPolicy.mode === "allowlist" ? member.profile.skillPolicy.skillNames.join(", ") : "",
  };
}

const roleOptions: Array<{ value: RoomMemberRole; label: string; detail: string }> = [
  { value: "coordinator", label: "协调者", detail: "负责拆解、分派和最终决策" },
  { value: "planner", label: "规划者", detail: "负责方案、依赖和风险识别" },
  { value: "worker", label: "执行者", detail: "负责实现和交付任务" },
  { value: "reviewer", label: "审查者", detail: "负责验证、评审和质量门禁" },
  { value: "participant", label: "参与者", detail: "按需参与讨论和协作" },
];

const auditTimeFormatter = new Intl.DateTimeFormat(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const thinkingLevelOptions: Array<{ value: TeamThinkingLevel; label: string }> = [
  { value: "off", label: "关闭" }, { value: "minimal", label: "最少" }, { value: "low", label: "较低" },
  { value: "medium", label: "中等" }, { value: "high", label: "较高" }, { value: "xhigh", label: "很高" },
  { value: "max", label: "最高" },
];

function bindingStatusLabel(status: RoomMember["binding"]["status"]): string {
  return ({ ready: "可用", needs_restart: "需要重启", unavailable: "不可用", provisioning: "正在创建", missing: "会话缺失" })[status];
}

function sessionName(session: SessionInfo): string {
  return session.name?.trim() || session.firstMessage?.trim().slice(0, 64) || session.id.slice(0, 8);
}

function sessionLabel(session: SessionInfo): string {
  const project = session.projectRoot ?? session.cwd;
  return `${sessionName(session)} · ${session.worktreeBranch ?? project}`;
}

function localizedAuditSummary(summary: string): string {
  return summary
    .replaceAll("Agent", "智能体")
    .replaceAll("Session", "会话")
    .replaceAll("Profile", "配置");
}

function actorSessionId(room: CollaborationRoom): string | undefined {
  const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId);
  return coordinator ? getRoomMemberSessionId(coordinator) : room.members[0] ? getRoomMemberSessionId(room.members[0]) : undefined;
}

function initialSettingsSection(section?: Section): Section {
  return section ?? "overview";
}

function settingsError(error: unknown, status: number) {
  const message = error && typeof error === "object" && "message" in error ? error.message : error;
  return new Error(typeof message === "string" && message.trim() ? message : `HTTP ${status}`);
}

function RecentChanges({ entries }: { entries: readonly RoomAuditEntry[] | undefined }) {
  if (!entries) return <p>正在同步最近变更…</p>;
  if (!entries.length) return <p>暂无配置变更。</p>;
  return entries.slice().reverse().map(entry => (
    <div key={entry.id}><span>{localizedAuditSummary(entry.summary)}</span><time dateTime={new Date(entry.createdAt).toISOString()}>{auditTimeFormatter.format(entry.createdAt)}</time></div>
  ));
}

function MemberPinnedModelFields({
  memberId,
  pinned,
  availableModels,
  modelThinkingLevels,
  isManual,
  onToggleManual,
  onChange,
  t,
}: {
  memberId: string;
  pinned: { mode: "pinned"; provider: string; modelId: string; thinkingLevel: TeamThinkingLevel };
  availableModels: AvailableModelItem[];
  modelThinkingLevels: Record<string, string[]>;
  isManual: boolean;
  onToggleManual: (memberId: string, manual: boolean) => void;
  onChange: (next: { mode: "pinned"; provider: string; modelId: string; thinkingLevel: TeamThinkingLevel }) => void;
  t: (key: string) => string;
}) {
  const currentKey = pinned.provider && pinned.modelId ? encodeModelKey(pinned.provider, pinned.modelId) : "";
  const matched = availableModels.some((item) => item.provider === pinned.provider && item.id === pinned.modelId);
  const useManual = availableModels.length === 0 || isManual || (Boolean(currentKey) && !matched);
  const supportedThinking = modelThinkingLevels[`${pinned.provider}:${pinned.modelId}`];
  const allowedThinking = supportedThinking?.length
    ? thinkingLevelOptions.filter((opt) => supportedThinking.includes(opt.value))
    : thinkingLevelOptions;
  const thinkingChoices = allowedThinking.length ? allowedThinking : thinkingLevelOptions;

  return <>
    {availableModels.length > 0 ? (
      <label className={`${styles.field} ${styles.full}`}>
        <span>{t("roomUx.selectModel")}</span>
        <select
          aria-label={t("roomUx.selectModel")}
          value={useManual ? CUSTOM_MODEL_SENTINEL : currentKey}
          onChange={(event) => {
            const val = event.target.value;
            if (val === CUSTOM_MODEL_SENTINEL) { onToggleManual(memberId, true); return; }
            onToggleManual(memberId, false);
            const decoded = decodeModelKey(val);
            if (!decoded) return;
            const levels = modelThinkingLevels[`${decoded.provider}:${decoded.modelId}`];
            const nextLevel = levels?.length && !levels.includes(pinned.thinkingLevel)
              ? (levels[0] as TeamThinkingLevel)
              : pinned.thinkingLevel;
            onChange({ mode: "pinned", provider: decoded.provider, modelId: decoded.modelId, thinkingLevel: nextLevel });
          }}
        >
          {availableModels.map((item) => (
            <option key={encodeModelKey(item.provider, item.id)} value={encodeModelKey(item.provider, item.id)}>
              {(item.providerName || item.provider)} / {item.name || item.id} ({item.id})
            </option>
          ))}
          <option value={CUSTOM_MODEL_SENTINEL}>{t("roomUx.customModelOption")}</option>
        </select>
      </label>
    ) : null}
    {useManual ? <>
      <label className={styles.field}><span>模型服务商</span><input value={pinned.provider} onChange={(event) => onChange({ ...pinned, provider: event.target.value })} /></label>
      <label className={styles.field}><span>模型编号</span><input value={pinned.modelId} onChange={(event) => onChange({ ...pinned, modelId: event.target.value })} /></label>
    </> : null}
    <label className={styles.field}>
      <span>思考强度</span>
      <select value={pinned.thinkingLevel} onChange={(event) => onChange({ ...pinned, thinkingLevel: event.target.value as TeamThinkingLevel })}>
        {thinkingChoices.map((level) => <option key={level.value} value={level.value}>{level.label}</option>)}
      </select>
    </label>
  </>;
}

function RouterModelSelect({
  routerModel,
  availableModels,
  onChange,
  t,
}: {
  routerModel: { provider: string; modelId: string } | null;
  availableModels: AvailableModelItem[];
  onChange: (next: { provider: string; modelId: string } | null) => void;
  t: (key: string) => string;
}) {
  const showFallback = Boolean(routerModel && !availableModels.some((item) => item.provider === routerModel.provider && item.id === routerModel.modelId));
  return (
    <label className={styles.field}>
      <span>{t("roomUx.routerModel")}</span>
      <select
        aria-label={t("roomUx.routerModel")}
        value={routerModel ? encodeModelKey(routerModel.provider, routerModel.modelId) : ""}
        onChange={(event) => onChange(event.target.value ? decodeModelKey(event.target.value) : null)}
      >
        <option value="">{t("roomUx.routerModelAuto")}</option>
        {showFallback && routerModel ? (
          <option value={encodeModelKey(routerModel.provider, routerModel.modelId)}>
            {routerModel.provider} / {routerModel.modelId}
          </option>
        ) : null}
        {availableModels.map((item) => (
          <option key={encodeModelKey(item.provider, item.id)} value={encodeModelKey(item.provider, item.id)}>
            {(item.providerName || item.provider)} / {item.name || item.id} ({item.id})
          </option>
        ))}
      </select>
      <small>{t("roomUx.routerModelHint")}</small>
    </label>
  );
}

function MemberSessionSelect({ room, member, sessions, value, onChange }: {
  room: CollaborationRoom; member: RoomMember; sessions: SessionInfo[]; value: string; onChange: (value: string) => void;
}) {
  return <label className={`${styles.field} ${styles.full}`}><span>绑定会话</span>
    <select aria-label="绑定会话" value={value} onChange={(event) => onChange(event.target.value)}>
      {!sessions.some((session) => session.id === member.binding.sessionId)
        ? <option value={member.binding.sessionId}>{member.profile.name} · 群内会话</option> : null}
      {sessions.filter((session) => session.id === getRoomMemberSessionId(member)
        || !room.members.some((candidate) => getRoomMemberSessionId(candidate) === session.id))
        .map((session) => <option key={session.id} value={session.id}>{sessionLabel(session)}</option>)}
    </select>
  </label>;
}

function MemberHeading({ member, draft, selected }: { member: RoomMember; draft: MemberDraft; selected?: SessionInfo }) {
  const workspace = selected?.worktreeBranch ?? selected?.cwd ?? member.binding.cwd;
  const status = member.binding.managedByPiora ? bindingStatusLabel(member.binding.status) : "复用会话";
  return <div className={styles.agentIdentity}>
    {member.identity
      ? <RoomPortrait member={member} name={draft.name} />
      : <RoomAvatar member={member} name={draft.name} role={draft.role} />}
    <div>
      <strong>{draft.name || "未命名智能体"}</strong>
      <small>{status}{draft.modelPolicy.mode === "pinned" ? ` · ${draft.modelPolicy.modelId}` : ""}{workspace && !isProjectlessChatCwd(workspace) ? ` · ${workspace}` : ""}</small>
    </div>
  </div>;
}

export function RoomSettingsDialog({
  room,
  recentAudit,
  onClose,
  onRoomChange,
  onRoomDeleted,
  initialSection,
}: {
  room: CollaborationRoom;
  recentAudit: readonly RoomAuditEntry[] | undefined;
  onClose: () => void;
  onRoomChange: (room: CollaborationRoom) => void;
  onRoomDeleted: (roomId: string) => void;
  initialSection?: Section;
}) {
  const { t, locale } = useI18n();
  const [section, setSection] = useState<Section>(initialSettingsSection(initialSection));
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [availableModels, setAvailableModels] = useState<AvailableModelItem[]>([]);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [customModelMemberIds, setCustomModelMemberIds] = useState<Set<string>>(new Set());
  const [name, setName] = useRoomSetting(room.id, room.name);
  const [description, setDescription] = useRoomSetting(room.id, room.description ?? "");
  const [workspaceMode, setWorkspaceMode] = useRoomSetting(room.id, room.workspace.mode);
  const [workspacePath, setWorkspacePath] = useRoomSetting(room.id, room.workspace.path);
  const [workspaceLabel, setWorkspaceLabel] = useRoomSetting(room.id, room.workspace.label);
  const [workspaceInstructions, setWorkspaceInstructions] = useRoomSetting(room.id, room.workspace.instructions ?? "");
  const [memberDrafts, setMemberDrafts] = useState<Record<string, MemberDraft>>({});
  const [newSessionId, setNewSessionId] = useState("");
  const [newRole, setNewRole] = useState<RoomMemberRole>("participant");
  const [newName, setNewName] = useState("");
  const [newInstructions, setNewInstructions] = useState("");
  const {
    coordinationMode, setCoordinationMode, coordinatorId, setCoordinatorId, maxConcurrency, setMaxConcurrency,
    planApproval, setPlanApproval, adaptiveReplan, setAdaptiveReplan, budget, setBudget,
    routerModel, setRouterModel, leaseMinutes, setLeaseMinutes,
  } = useCoordinationDraft(room, actorSessionId(room));
  const [removeConfirmId, setRemoveConfirmId] = useState<string | null>(null);
  const [advancedMemberIds, setAdvancedMemberIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const label = useIdentityText();
  const [identities, setIdentities] = useState<string | null>(null);
  const renderDirectory = () => identities && <IdentityPanel mode="invite" room={room} cwd={room.projectRoot} close={() => setIdentities(null)}
    member={room.members.find(m => m.memberId === identities)} onRoom={onRoomChange}/>;
  const [copiedIds, setCopiedIds] = useState<string[]>([]);
  async function copyMember(member: RoomMember) {
    if (busy) return;
    setBusy("copy"); setError(null);
    try {
      await identityAction("copyMember", { roomId: room.id, actor: actorSessionId(room), memberId: member.memberId });
      setCopiedIds(ids => [...ids, member.memberId]); setSaved(label("copied"));
    } catch (err) { setError(err instanceof Error ? err.message : label("error")); }
    finally { setBusy(null); }
  }
  const draftRoomId = useRef(room.id);
  const dirtyMembers = useRef(new Set<string>());

  const closeSettings = async () => {
    if (busy) return;
    if (dirtyMembers.current.size && !await requestConfirmation({ title: "放弃未保存的成员修改？", message: "关闭后未保存的成员资料将丢失。", confirmLabel: "放弃修改" })) return;
    onClose();
  };
  useFocusTrap(dialogRef, !identities, { onEscape: busy ? undefined : () => { void closeSettings(); } });

  useEffect(() => {
    if (draftRoomId.current !== room.id) {
      draftRoomId.current = room.id;
      dirtyMembers.current.clear();
    }
    setMemberDrafts(current => Object.fromEntries(room.members.map(member => [
      member.memberId,
      dirtyMembers.current.has(member.memberId) && current[member.memberId]
        ? current[member.memberId] : memberDraft(member),
    ])));
  }, [room]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setSessions([]);
    setAvailableModels([]);
    setModelThinkingLevels({});
    void fetch("/api/sessions", { cache: "no-store", signal })
      .then(async (response) => {
        const data = await response.json() as { sessions?: SessionInfo[]; error?: unknown };
        if (!response.ok) throw settingsError(data.error, response.status);
        if (!signal.aborted) setSessions(data.sessions ?? []);
      })
      .catch((reason) => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    void fetch(`/api/models${room.projectRoot ? `?cwd=${encodeURIComponent(room.projectRoot)}` : ""}`, { cache: "no-store", signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json() as { modelList?: AvailableModelItem[]; thinkingLevels?: Record<string, string[]> };
        if (!signal.aborted && Array.isArray(data?.modelList)) {
          setAvailableModels(data.modelList);
          setModelThinkingLevels(data.thinkingLevels ?? {});
        }
      })
      .catch(() => { /* Manual model entry is still available. */ });
    return () => controller.abort();
  }, [room.id, room.projectRoot]);

  const availableSessions = useMemo(() => {
    const bound = new Set(room.members.map(getRoomMemberSessionId));
    return sessions.filter((session) => !bound.has(session.id));
  }, [room.members, sessions]);

  const postAction = async (action: Record<string, unknown>, successMessage: string) => {
    const actor = actorSessionId(room);
    if (!actor) throw new Error("房间没有可用的协调者会话。");
    setBusy(String(action.action));
    setError(null);
    setSaved(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...action, sessionId: actor }),
      });
      const data = await response.json() as { room?: CollaborationRoom; error?: unknown };
      if (!response.ok || !data.room) throw settingsError(data.error, response.status);
      onRoomChange(data.room);
      setSaved(successMessage);
      return data.room;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      throw reason;
    } finally {
      setBusy(null);
    }
  };

  const saveOverview = () => void postAction({ action: "update_room", title: name, description }, "群聊资料已保存").catch(() => {});

  const deleteCurrentRoom = async () => {
    setBusy("delete_room");
    setError(null);
    setSaved(null);
    try {
      if (await confirmAndDeleteRoom(room, locale)) onRoomDeleted(room.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const saveWorkspace = () => void postAction({
    action: "update_workspace",
    workspaceMode,
    workspacePath: workspacePath.trim(),
    workspaceLabel,
    instructions: workspaceInstructions,
  }, "共享工作区已更新").catch(() => {});

  const chooseWorkspacePath = async () => {
    const selected = await window.piDesktop?.selectDirectory?.();
    if (!selected) return;
    setWorkspaceMode("custom");
    setWorkspacePath(selected);
  };

  const saveMember = async (member: RoomMember) => {
    const draft = memberDrafts[member.memberId];
    if (!draft || busy) return;
    const savingRoomId = room.id;
    setBusy("save_member"); setError(null); setSaved(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/agents/${encodeURIComponent(member.memberId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: actorSessionId(room),
          expectedRevision: draft.revision,
          targetSessionId: draft.sessionId,
          patch: {
            name: draft.name,
            role: draft.role,
            roleDescription: draft.roleDescription,
            systemPrompt: draft.systemPrompt,
            personality: draft.personalityText.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean),
            capabilities: draft.capabilitiesText.split(/[,\n]/u).map((value) => value.trim()).filter(Boolean),
            constraints: draft.constraintsText.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean),
            modelPolicy: draft.modelPolicy,
            toolPolicy: draft.toolPolicy.mode === "allowlist" ? { mode: "allowlist", toolNames: draft.toolNamesText.split(/[,\n]/u).map((value) => value.trim()).filter(Boolean) } : { mode: "inherit" },
            skillPolicy: draft.skillPolicy.mode === "allowlist" ? { mode: "allowlist", skillNames: draft.skillNamesText.split(/[,\n]/u).map((value) => value.trim()).filter(Boolean) } : { mode: "inherit" },
            workspacePolicy: draft.workspacePolicy,
            memoryPolicy: draft.memoryPolicy,
          },
        }),
      });
      const data = await response.json() as { room?: CollaborationRoom; error?: unknown };
      if (!response.ok || !data.room) throw settingsError(data.error, response.status);
      if (draftRoomId.current !== savingRoomId) return;
      dirtyMembers.current.delete(member.memberId);
      const savedMember = data.room.members.find(item => item.memberId === member.memberId);
      if (savedMember) setMemberDrafts(current => ({ ...current, [member.memberId]: memberDraft(savedMember) }));
      onRoomChange(data.room);
      setSaved(`${draft.name || "智能体"} 的完整配置已保存`);
    } catch (reason) {
      if (draftRoomId.current === savingRoomId) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (draftRoomId.current === savingRoomId) setBusy(null);
    }
  };

  const addAgent = () => {
    const session = sessions.find((candidate) => candidate.id === newSessionId);
    if (!session) return;
    void postAction({
      action: "add_member",
      targetSessionId: session.id,
      sessionName: newName.trim() || sessionName(session),
      instructions: newInstructions,
      role: newRole,
      cwd: session.cwd,
      projectRoot: session.projectRoot ?? session.cwd,
    }, "智能体已加入协作空间").then(() => {
      setNewSessionId("");
      setNewName("");
      setNewInstructions("");
    }).catch(() => {});
  };

  const createManagedAgent = async () => {
    const actor = actorSessionId(room);
    if (!actor || !newName.trim()) return;
    setBusy("provision_agent");
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/agents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: actor, role: newRole, name: newName.trim(), roleDescription: newInstructions }),
      });
      const data = await response.json() as { room?: CollaborationRoom; error?: unknown };
      if (!response.ok || !data.room) throw settingsError(data.error, response.status);
      onRoomChange(data.room);
      setNewSessionId("");
      setNewName("");
      setNewInstructions("");
      setSaved("成员已加入，会话保留在群聊内");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const removeAgent = (member: RoomMember) => {
    if (removeConfirmId !== member.memberId) {
      setRemoveConfirmId(member.memberId);
      return;
    }
    void postAction({ action: "leave", targetSessionId: getRoomMemberSessionId(member) }, `${getRoomMemberName(member) || "智能体"} 已移出`).then(() => {
      setRemoveConfirmId(null);
      window.dispatchEvent(new Event(ROOM_MEMBER_REMOVED_EVENT));
    }).catch(() => {});
  };

  const reconfigureAgent = async (member: RoomMember) => {
    const actor = actorSessionId(room);
    if (!actor) return;
    setBusy("reconfigure_agent");
    setError(null);
    try {
      const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}/agents/${encodeURIComponent(member.memberId)}/reconfigure`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: actor, expectedProfileRevision: member.profile.revision }),
      });
      const data = await response.json() as { room?: CollaborationRoom; error?: unknown };
      if (!response.ok || !data.room) throw settingsError(data.error, response.status);
      onRoomChange(data.room);
      setSaved(`${member.profile.name} 已按配置重新初始化`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(null);
    }
  };

  const saveCoordination = () => void postAction({
    action: "configure",
    mode: coordinationMode,
    targetSessionId: coordinatorId,
    maxConcurrency,
    planApproval,
    adaptiveReplan,
    budget,
    routerModel,
    leaseDurationMs: leaseMinutes * 60_000,
  }, "编排策略已保存").catch(() => {});

  const updateDraft = (memberId: string, patch: Partial<MemberDraft>) => {
    dirtyMembers.current.add(memberId);
    setMemberDrafts((current) => ({ ...current, [memberId]: { ...current[memberId], ...patch } }));
  };

  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) void closeSettings(); }}>
      <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="room-settings-title">
        <header className={styles.header}>
          <h2 id="room-settings-title">{t("roomUx.settings")}</h2>
          <p title={room.name}>{room.name}</p>
          <button className={styles.close} type="button" onClick={() => { void closeSettings(); }} aria-label={t("roomUx.close")} disabled={Boolean(busy)}><AliIcon name="close" size={16} /></button>
        </header>
        <nav className={styles.nav} aria-label="群聊设置分类">
          {([
            ["overview", "概览", "message"],
            ["agents", "智能体", "identity"],
            ["workspace", "工作区", "folder-open"],
            ["coordination", "编排", "workflow"],
          ] as const).map(([key, label, icon]) => (
            <button key={key} type="button" aria-current={section === key ? "page" : undefined} onClick={() => { setSection(key); setError(null); setSaved(null); }}>
              <span className={styles.navIcon}>{icon === "identity" ? <IdentityDirectoryIcon size={18} /> : <AliIcon name={icon} size={18} />}</span>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className={styles.body}>
          <div className={styles.toolbar}>
            <h3>{{ overview: "概览", agents: "智能体团队", workspace: "共享工作区", coordination: "任务编排" }[section]}</h3>
            <div className={styles.actions}>
              {section === "overview" && <button type="button" className={styles.primary} disabled={Boolean(busy) || !name.trim()} onClick={saveOverview}>{label("save")}</button>}
              {section === "agents" && <button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => setIdentities("invite")}><AliIcon name="plus" size={15}/>{label("invite")}</button>}
              {section === "workspace" && <button type="button" className={styles.primary} disabled={Boolean(busy) || !workspaceLabel.trim() || (workspaceMode === "custom" && !workspacePath.trim())} onClick={saveWorkspace}>保存工作区</button>}
              {section === "coordination" && <button type="button" className={styles.primary} disabled={Boolean(busy) || !coordinatorId} onClick={saveCoordination}>保存编排策略</button>}
            </div>
          </div>
          <div key={section} className={styles.content}>
            {section === "overview" ? (
              <div className={styles.page}>
                <div className={styles.group}>
                  <label className={styles.field}><span>群聊名称</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} /></label>
                  <AITextAreaField label="团队说明" help="写下团队目标与要求，也可以用几个关键词让 AI 补全。" purpose="团队说明" value={description} onChange={setDescription} cwd={room.projectRoot} rows={4} maxLength={2_000} placeholder="例如，检查项目、修复问题并提交测试报告" />
                </div>
                <dl className={styles.metadata}>
                  <div><dt>项目</dt><dd>{room.projectRoot ?? "未绑定项目"}</dd></div>
                  <div><dt>群聊 ID</dt><dd>{room.id}</dd></div>
                </dl>
                <section className={styles.auditList}>
                  <h4>最近变更</h4>
                  <RecentChanges entries={recentAudit} />
                </section>
              </div>
            ) : null}

            {section === "agents" ? (
              <div className={styles.page}>
                <p className={styles.intro}>邀请已有智能体，或在下方单独添加群成员。</p>
                {renderDirectory()}
                <div className={styles.agentList}>
                  {room.members.map((member, index) => {
                    const draft = memberDrafts[member.memberId];
                    if (!draft) return null;
                    const selected = sessions.find((session) => session.id === draft.sessionId);
                    return (
                      <details key={member.memberId} className={styles.agentCard} open={index === 0}>
                        <summary>
                          <MemberHeading member={member} draft={draft} selected={selected} />
                          <AliIcon name="chevron-right" size={15} />
                        </summary>
                        {member.binding.managedByPiora && member.binding.status === "needs_restart" ? (
                          <div className={styles.cardActions}>
                            <span role="status">此成员需要重启后才能接收任务。</span>
                            <button type="button" disabled={Boolean(busy)} onClick={() => { void reconfigureAgent(member); }}>应用配置</button>
                          </div>
                        ) : null}
                        <fieldset disabled={Boolean(busy)} className={styles.agentGrid}>
                          {member.identity ? <div className={`${styles.full} ${styles.profile}`}>
                            <p>{member.profile.roleDescription || label("general")}</p>
                            <div className={styles.cardActions}><button type="button" onClick={() => setIdentities(member.memberId)}>{label("groupOnly")} · {label("editProfile")}</button></div>
                          </div> : <>
                          <label className={`${styles.field} ${styles.full}`}><span>显示名称</span><input value={draft.name ?? ""} onChange={(event) => updateDraft(member.memberId, { name: event.target.value })} /></label>
                          <AITextAreaField className={styles.full} label="成员设定（可选）" help="自由定义擅长领域、性格、说话风格或工作方式；留空也能正常交流。" purpose={`${draft.name || "成员"}的自定义设定`} value={draft.roleDescription} onChange={(value) => updateDraft(member.memberId, { roleDescription: value })} cwd={room.projectRoot} rows={3} placeholder="例如：一位善于追问的写作搭档，回答简洁，有不同意见就直说" />
                          </>}
                          <div className={`${styles.memberTools} ${styles.full}`}>
                            <button type="button" aria-expanded={advancedMemberIds.has(member.memberId)}
                              onClick={() => setAdvancedMemberIds(current => {
                                const next = new Set(current);
                                if (next.has(member.memberId)) next.delete(member.memberId);
                                else next.add(member.memberId);
                                return next;
                              })}>
                              <AliIcon name={advancedMemberIds.has(member.memberId) ? "chevron-down" : "chevron-right"} size={13} />
                              {advancedMemberIds.has(member.memberId) ? "收起高级设置" : "显示高级设置"}
                            </button>
                            {!member.identity && <button type="button" title={label("copyHint")} disabled={copiedIds.includes(member.memberId)}
                              onClick={() => void copyMember(member)}>{label(copiedIds.includes(member.memberId) ? "copied" : "copy")}</button>}
                          </div>
                          {advancedMemberIds.has(member.memberId) ? <>
                          <label className={styles.field}><span>任务编排职责</span><select value={draft.role} onChange={(event) => updateDraft(member.memberId, { role: event.target.value as RoomMemberRole })}>{roleOptions.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}</select><small>用于高级任务编排，不限制自由群聊的身份。</small></label>
                          <MemberSessionSelect room={room} member={member} sessions={sessions} value={draft.sessionId} onChange={(sessionId) => updateDraft(member.memberId, { sessionId })} />
                          <AITextAreaField className={styles.full} label="智能体系统提示词" help="用于该成员的群聊回复和团队任务，约束长期行为。" purpose={`${draft.name || "智能体"}的系统提示词`} value={draft.systemPrompt} onChange={(value) => updateDraft(member.memberId, { systemPrompt: value })} cwd={room.projectRoot} rows={5} placeholder="例如：优先阅读项目规范，修改后必须运行相关测试" />
                          <label className={`${styles.field} ${styles.full}`}><span>擅长能力（逗号分隔）</span><input value={draft.capabilitiesText} onChange={(event) => updateDraft(member.memberId, { capabilitiesText: event.target.value })} /></label>
                          <AITextAreaField className={styles.full} label="工作风格（每行一项）" help="描述沟通和执行偏好，例如先验证再修改、结论附证据；每行一项。" purpose={`${draft.name || "智能体"}的工作风格列表`} value={draft.personalityText} onChange={(value) => updateDraft(member.memberId, { personalityText: value })} cwd={room.projectRoot} rows={3} placeholder="例如：结论先行\n每个修改附测试证据" />
                          <AITextAreaField className={styles.full} label="限制条件（每行一项）" help="写出明确不可违反的边界，例如禁止改某目录、不得跳过测试；每行一项。" purpose={`${draft.name || "智能体"}的限制条件列表`} value={draft.constraintsText} onChange={(value) => updateDraft(member.memberId, { constraintsText: value })} cwd={room.projectRoot} rows={3} placeholder="例如：不要覆盖用户已有修改\n不得未经验证宣称完成" />
                          {!member.identity && <label className={styles.field}><span>模型策略</span><select value={draft.modelPolicy.mode} onChange={(event) => {
                            if (event.target.value === "session") {
                              updateDraft(member.memberId, { modelPolicy: { mode: "session" } });
                            } else {
                              const first = availableModels[0];
                              updateDraft(member.memberId, { modelPolicy: { mode: "pinned", provider: first?.provider ?? "", modelId: first?.id ?? "", thinkingLevel: "medium" } });
                            }
                          }}><option value="session">沿用会话</option><option value="pinned">固定模型</option></select></label>}
                          <label className={styles.field}><span>工作区策略</span><select value={draft.workspacePolicy.mode} onChange={(event) => updateDraft(member.memberId, { workspacePolicy: { ...draft.workspacePolicy, mode: event.target.value as TeamAgentProfile["workspacePolicy"]["mode"] } })}><option value="shared">共享</option><option value="dedicated_worktree">独立工作树</option><option value="read_only">只读</option></select></label>
                          {!member.identity && draft.modelPolicy.mode === "pinned" ? (
                            <MemberPinnedModelFields
                              memberId={member.memberId}
                              pinned={draft.modelPolicy}
                              availableModels={availableModels}
                              modelThinkingLevels={modelThinkingLevels}
                              isManual={customModelMemberIds.has(member.memberId)}
                              onToggleManual={(id, manual) => setCustomModelMemberIds((prev) => {
                                const next = new Set(prev);
                                if (manual) next.add(id); else next.delete(id);
                                return next;
                              })}
                              onChange={(modelPolicy) => updateDraft(member.memberId, { modelPolicy })}
                              t={t}
                            />
                          ) : null}
                          <label className={styles.field}><span>工具策略</span><select value={draft.toolPolicy.mode} onChange={(event) => updateDraft(member.memberId, { toolPolicy: event.target.value === "inherit" ? { mode: "inherit" } : { mode: "allowlist", toolNames: [] } })}><option value="inherit">继承</option><option value="allowlist">仅允许指定工具</option></select></label>
                          <label className={styles.field}><span>技能策略</span><select value={draft.skillPolicy.mode} onChange={(event) => updateDraft(member.memberId, { skillPolicy: event.target.value === "inherit" ? { mode: "inherit" } : { mode: "allowlist", skillNames: [] } })}><option value="inherit">继承</option><option value="allowlist">仅允许指定技能</option></select></label>
                          {draft.toolPolicy.mode === "allowlist" ? <label className={`${styles.field} ${styles.full}`}><span>允许工具（逗号分隔）</span><input value={draft.toolNamesText} onChange={(event) => updateDraft(member.memberId, { toolNamesText: event.target.value })} /></label> : null}
                          {draft.skillPolicy.mode === "allowlist" ? <label className={`${styles.field} ${styles.full}`}><span>允许技能（逗号分隔）</span><input value={draft.skillNamesText} onChange={(event) => updateDraft(member.memberId, { skillNamesText: event.target.value })} /></label> : null}
                          <label className={`${styles.toggle} ${styles.full}`}>
                            <span>{t("roomUx.includePrivateNotes")}</span>
                            <input
                              type="checkbox"
                              checked={draft.memoryPolicy.includePrivateNotes}
                              onChange={(event) => updateDraft(member.memberId, { memoryPolicy: { ...draft.memoryPolicy, includePrivateNotes: event.target.checked } })}
                            />
                            <small>{t("roomUx.includePrivateNotesHint")}</small>
                          </label>
                          </> : null}
                        </fieldset>
                        <div className={styles.cardActions}>
                          <button type="button" className={styles.remove} disabled={Boolean(busy)} onClick={() => removeAgent(member)}>
                            {removeConfirmId === member.memberId ? "再次点击确认移出" : "移出"}
                          </button>
                          <button type="button" disabled={Boolean(busy)} onClick={() => {
                            dirtyMembers.current.delete(member.memberId);
                            setMemberDrafts(current => ({ ...current, [member.memberId]: memberDraft(member) }));
                            setError(null);
                            setRemoveConfirmId(null);
                          }}>取消编辑</button>
                          <button type="button" className={styles.primary} disabled={Boolean(busy) || !draft.name?.trim()}
                            onClick={() => { void saveMember(member); }}>保存智能体</button>
                        </div>
                      </details>
                    );
                  })}
                </div>
                <section className={styles.addAgent}>
                  <div><h4>添加成员</h4><p>成员共享当前工作目录，会话保留在群聊内。</p></div>
                  <label className={styles.field}><span>显示名称</span><input value={newName} maxLength={120} onChange={(event) => setNewName(event.target.value)} placeholder="例如：小林" /></label>
                  <AITextAreaField label="成员设定（可选）" help="自由定义擅长领域、性格或说话风格，也可以留空。" purpose="新成员的自定义设定" value={newInstructions} onChange={setNewInstructions} cwd={room.projectRoot} rows={3} placeholder="例如：脑洞搭档，善于提出不同观点" />
                  <div className={styles.actions}><button type="button" className={styles.primary} disabled={Boolean(busy) || !newName.trim()} onClick={() => { void createManagedAgent(); }}>添加成员</button></div>
                  {busy === "provision_agent" ? <p role="status">正在创建群内会话…</p> : null}
                  <details className={styles.advancedAdd}>
                    <summary>更多选项</summary>
                    <div className={styles.advancedAddBody}>
                      <label className={styles.field}><span>任务编排职责</span><select value={newRole} onChange={(event) => setNewRole(event.target.value as RoomMemberRole)}>{roleOptions.map((role) => <option key={role.value} value={role.value}>{role.label}</option>)}</select></label>
                      <label className={styles.field}><span>复用已有会话</span><select value={newSessionId} onChange={(event) => { const id = event.target.value; setNewSessionId(id); const session = sessions.find((candidate) => candidate.id === id); if (session) setNewName(sessionName(session)); }}><option value="">选择会话</option>{availableSessions.map((session) => <option key={session.id} value={session.id}>{sessionLabel(session)}</option>)}</select></label>
                      <div className={styles.actions}><button type="button" disabled={Boolean(busy) || !newSessionId || !newName.trim()} onClick={addAgent}>复用所选会话</button></div>
                    </div>
                  </details>
                </section>
              </div>
            ) : null}

            {section === "workspace" ? (
              <div className={styles.page}>
                <p className={styles.intro}>智能体在这里交换文件；消息、任务与审计仍由 {APP_DISPLAY_NAME} 独立托管。</p>
                <div className={styles.group}>
                  <div className={styles.segmented}>
                    <button type="button" aria-pressed={workspaceMode === "managed"} onClick={() => setWorkspaceMode("managed")}>{APP_DISPLAY_NAME} 托管</button>
                    <button type="button" aria-pressed={workspaceMode === "custom"} onClick={() => setWorkspaceMode("custom")}>项目内目录</button>
                  </div>
                  <label className={styles.field}><span>工作区名称</span><input value={workspaceLabel} onChange={(event) => setWorkspaceLabel(event.target.value)} /></label>
                  <label className={styles.field}><span>目录</span><div className={styles.pathField}><input value={workspacePath} onChange={(event) => { setWorkspacePath(event.target.value); setWorkspaceMode("custom"); }} aria-describedby="workspace-path-help" /><button type="button" onClick={() => { void chooseWorkspacePath(); }}>浏览…</button></div><small id="workspace-path-help">编辑目录会切换为自定义模式；目录必须位于任一群成员的项目内，保存时会自动创建。</small></label>
                </div>
                <div className={styles.group}>
                  <AITextAreaField label="协作约定" help="约定文件放哪里、如何命名、怎样交付，以及哪些范围禁止覆盖；团队成员会共同遵守。" purpose="多智能体共享工作区的协作约定" value={workspaceInstructions} onChange={setWorkspaceInstructions} cwd={room.projectRoot} rows={6} placeholder="例如：每个任务写独立报告，不覆盖其他成员目录" />
                </div>
              </div>
            ) : null}

            {section === "coordination" ? (
              <div className={styles.page}>
                <p className={styles.intro}>控制谁负责协调、同时运行多少任务，以及失联任务何时自动释放。</p>
                <div className={styles.rows}>
                  <label className={styles.field}><span>运行模式</span><select value={coordinationMode} onChange={(event) => setCoordinationMode(event.target.value as "manual" | "team")}><option value="manual">自由群聊</option><option value="team">协调者编排</option></select></label>
                  <label className={styles.field}><span>协调智能体</span><select value={coordinatorId} onChange={(event) => setCoordinatorId(event.target.value)}>{room.members.map((member) => <option key={member.memberId} value={getRoomMemberSessionId(member)}>{getRoomMemberName(member)}</option>)}</select></label>
                  <RouterModelSelect routerModel={routerModel} availableModels={availableModels} onChange={setRouterModel} t={t} />
                  <label className={styles.field}><span>{t("roomUx.planApprovalPolicy")}</span>
                    <select value={planApproval} onChange={(event) => setPlanApproval(event.target.value as TeamPlanApprovalMode)}>
                      <option value="never">{t("roomUx.planApprovalNever")}</option>
                      <option value="auto">{t("roomUx.planApprovalAuto")}</option>
                      <option value="always">{t("roomUx.planApprovalAlways")}</option>
                    </select>
                  </label>
                  <label className={styles.toggle}><span>{t("roomUx.adaptiveReplan")}</span><input type="checkbox" checked={adaptiveReplan} onChange={(event) => setAdaptiveReplan(event.target.checked)} /></label>
                </div>
                <div className={`${styles.group} ${styles.agentGrid}`}>
                  <label className={styles.field}><span>最大并发</span><input type="number" min={1} max={16} value={maxConcurrency} onChange={(event) => setMaxConcurrency(Number(event.target.value))} /></label>
                  <label className={styles.field}><span>任务租约（分钟）</span><input type="number" min={1} max={60} value={leaseMinutes} onChange={(event) => setLeaseMinutes(Number(event.target.value))} /></label>
                  <label className={styles.field}><span>{t("roomUx.budgetTimeMinutes")}</span>
                    <input type="number" min={0} step="any" value={budget.maxWallClockMs / 60_000}
                      onChange={(event) => setBudget({ ...budget, maxWallClockMs: Math.round(Number(event.target.value) * 60_000) })} />
                    <small>{t("roomUx.budgetUnlimited")}</small>
                  </label>
                  <label className={styles.field}><span>{t("roomUx.budgetDispatches")}</span>
                    <input type="number" min={0} step={1} value={budget.maxDispatches}
                      onChange={(event) => setBudget({ ...budget, maxDispatches: Number(event.target.value) })} />
                    <small>{t("roomUx.budgetUnlimited")}</small>
                  </label>
                </div>
                <div className={styles.roleGuide}>{roleOptions.map((role) => <div key={role.value}><strong>{role.label}</strong><span>{role.detail}</span></div>)}</div>
              </div>
            ) : null}
          </div>
          {error ? <div className={styles.error} role="alert">{error}</div> : null}
          {saved ? <div className={styles.saved} role="status"><AliIcon name="check" size={14} />{saved}</div> : null}
        </div>
        <button className={styles.deleteRoom} type="button" disabled={Boolean(busy)} onClick={() => { void deleteCurrentRoom(); }}
          title="永久删除群聊消息、任务、共享产物和所有协作配置。">
          <AliIcon name="delete" size={16} />{busy === "delete_room" ? "删除中…" : "删除群聊"}
        </button>
      </section>
    </div>
  );
}
