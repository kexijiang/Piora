"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { fetchModelCatalog, MODEL_PROVIDER_NAMES_CHANGED, modelProviderDisplayName, type ModelCatalogResponse } from "@/lib/model-catalog-client";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { isRoomContextLimit } from "@/lib/rooms/context-errors";
import type { CollaborationRoom, RoomMember } from "@/lib/room-types";
import type { TeamAgentProfile, TeamThinkingLevel } from "@/lib/team-types";
import { AliIcon } from "../AliIcon";
import { useIdentityText } from "../identities/labels";
import { RoomAvatar, RoomPortrait } from "../RoomUi";
import styles from "./RoomMemberCard.module.css";

type Policy = TeamAgentProfile["modelPolicy"];
type Action = "save" | "model" | "local";
interface Props {
  room: CollaborationRoom;
  actor: string;
  member: RoomMember;
  phase?: string;
  running: boolean;
  onRoom: (room: CollaborationRoom) => void;
  onGuide: () => void;
  onProfile: () => void;
  onSettings: () => void;
}

const reasoningLabels: Record<string, string> = {
  off: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大",
};
const modelKey = (provider: string, id: string) => JSON.stringify([provider, id]);
const policyKey = (policy: Policy) => policy.mode === "session" ? "" : modelKey(policy.provider, policy.modelId);

function MemberModel({ member, disabled, save }: {
  member: RoomMember; disabled: boolean; save: (policy: Policy) => void;
}) {
  const zh = useI18n().locale === "zh-CN";
  const [catalog, setCatalog] = useState<ModelCatalogResponse>();
  const [revision, reload] = useState(0);
  const [draft, setDraft] = useState(member.profile.modelPolicy);
  const [error, setError] = useState(false);
  const cwd = member.binding.cwd;
  useEffect(() => {
    const onProviderNamesChanged = () => reload((value) => value + 1);
    window.addEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
    return () => window.removeEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetchModelCatalog({ cwd, signal: controller.signal, forceRefresh: revision > 0 })
      .then(result => {
        if (controller.signal.aborted) return;
        setCatalog(result);
        setError(Boolean(result.error || (result.modelError && !result.modelList?.length)));
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [cwd, revision]);

  const models = catalog?.modelList ?? [];
  const selected = policyKey(draft);
  const missing = draft.mode === "pinned" && !models.some(m => modelKey(m.provider, m.id) === selected);
  const current = member.profile.modelPolicy;
  const changed = selected !== policyKey(current)
    || (current.mode === "pinned" && draft.mode === "pinned" && current.thinkingLevel !== draft.thinkingLevel);
  const levelsFor = (provider: string, id: string) => {
    const pin = catalog?.thinkingLevelPins?.[`${provider}/${id}`];
    return pin ? [pin] : catalog?.thinkingLevels?.[`${provider}:${id}`] ?? [];
  };
  const levels = draft.mode === "pinned" ? levelsFor(draft.provider, draft.modelId) : [];
  return <div className={styles.model}>
    <label>{zh ? "模型" : "Model"}
      <select value={selected} disabled={disabled} onChange={e => {
        const next = models.find(m => modelKey(m.provider, m.id) === e.target.value);
        if (!next) { setDraft({ mode: "session" }); return; }
        const available = levelsFor(next.provider, next.id);
        const level = available.includes("medium") ? "medium" : available[0] ?? "off";
        setDraft({ mode: "pinned", provider: next.provider, modelId: next.id, thinkingLevel: level as TeamThinkingLevel });
      }}>
        <option value="">{zh ? "沿用成员会话模型" : "Use member session model"}</option>
        {missing && draft.mode === "pinned" && <option value={selected} disabled>
          {modelProviderDisplayName({ provider: draft.provider }, models)} / {draft.modelId}{catalog && !error ? zh ? "（模型已不可用）" : " (unavailable)" : ""}
        </option>}
        {models.map(m => <option key={modelKey(m.provider, m.id)} value={modelKey(m.provider, m.id)}>
          {m.providerName ?? m.provider} / {m.name || m.id}
        </option>)}
      </select>
    </label>
    {draft.mode === "pinned" && levels.length > 1 && <label>{zh ? "推理强度" : "Reasoning"}
      <select value={levels.includes(draft.thinkingLevel) ? draft.thinkingLevel : levels[0]} disabled={disabled}
        onChange={e => setDraft({ ...draft, thinkingLevel: e.target.value as TeamThinkingLevel })}>
        {levels.map(level => <option key={level} value={level}>{zh ? reasoningLabels[level] ?? level : level}</option>)}
      </select>
    </label>}
    {error ? <button type="button" onClick={() => reload(n => n + 1)}>{zh ? "重新加载模型" : "Reload models"}</button>
      : !catalog ? <small>{zh ? "正在加载模型…" : "Loading models…"}</small>
      : missing ? <small role="alert">{zh ? "模型已不可用，请重新选择。" : "Model unavailable. Choose another model."}</small> : null}
    {changed && <div className={styles.actions}>
      <button type="button" disabled={disabled || missing} className={styles.primary} onClick={() => save(draft)}>
        {zh ? "保存模型" : "Save model"}
      </button>
      <small>{zh ? "仅本群，下一轮生效" : "This group, from the next turn"}</small>
    </div>}
  </div>;
}

export function RoomMemberCard({ room, actor, member, running, phase, onRoom, onGuide, onProfile, onSettings }: Props) {
  const { t, locale } = useI18n();
  const identityText = useIdentityText();
  const zh = locale === "zh-CN";
  const [expanded, setExpanded] = useState(false);
  const [compact, setCompact] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const { profile, binding, memberId } = member;
  const canManage = room.members.some(m => m.memberId === room.coordination.coordinatorMemberId && m.binding.sessionId === actor);
  const blocked = running || Boolean(phase) || binding.status !== "ready";
  const ready = !pending && !blocked;
  const change = async (action: Action, policy?: Policy) => {
    if (!canManage || !ready) return;
    setPending(action);
    setError("");
    setStatus("");
    const base = `/api/rooms/${encodeURIComponent(room.id)}`;
    const save = action === "save";
    try {
      const response = await fetch(save ? base : `${base}/agents/${encodeURIComponent(memberId)}/context`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: actor, expectedRevision: profile.revision,
          ...(save ? { action: "update_member", memberId, modelPolicy: policy } : { mode: action }) }),
      });
      const result = await response.json();
      if (!response.ok || (save ? !result.room : !result.ok)) {
        throw new Error(typeof result.error === "string" ? result.error : result.error?.message ?? `HTTP ${response.status}`);
      }
      if (save) {
        onRoom(result.room);
        setStatus(zh ? "已保存，下一轮生效。" : "Saved for the next turn.");
      } else {
        setCompact(false);
        setStatus(zh ? "上下文已精简，原消息已保留。可以继续对话。" : "Context shortened. Messages preserved. You can continue.");
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(action === "model" && isRoomContextLimit(message)
        ? zh ? "模型无法处理这么长的上下文，请使用本地精简。" : "Context too long for the model. Try shortening locally."
        : message.slice(0, 240));
    } finally { setPending(undefined); }
  };
  const state = binding.status === "ready" ? "ready" : binding.status === "provisioning" ? "preparing"
    : binding.status === "missing" ? "missing" : "needsRestart";
  return <details className={styles.card} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      {member.identity ? <RoomPortrait member={member} name={member.profile.name} /> : <RoomAvatar member={member} />}
      <span className={styles.heading}>
        <strong>{profile.name}</strong>
        <small>{room.coordination.mode === "team" && `${t(`roomUx.${profile.role === "coordinator" ? "lead" : profile.role}`)} · `}
          {phase ?? t(`roomUx.${state}`)}{profile.modelPolicy.mode === "pinned" && ` · ${profile.modelPolicy.modelId}`}
        </small>
      </span>
      <AliIcon name={expanded ? "chevron-down" : "chevron-right"} size={14}/>
    </summary>
    {expanded && <div className={styles.body}>
      {profile.roleDescription && <p>{profile.roleDescription}</p>}
      {binding.cwd && !isProjectlessChatCwd(binding.cwd) && <code>{binding.cwd}</code>}
      {canManage && <>
        <MemberModel key={profile.revision} member={member} disabled={!ready} save={draft => void change("save", draft)} />
        {blocked && <small>{zh ? "成员就绪、任务结束后可修改或压缩。" : "Wait until the member is ready and idle."}</small>}
        <button type="button" aria-expanded={compact} disabled={!ready} className={styles.context}
          onClick={() => { setCompact(value => !value); setError(""); setStatus(""); }}>
          <AliIcon name="shrink" size={15}/>{zh ? "压缩上下文" : "Compact context"}
          <AliIcon name={compact ? "chevron-down" : "chevron-right"} size={13}/>
        </button>
        {compact && <div className={styles.options}>
          <p>{zh ? "智能压缩会调用模型生成摘要。如果输入过长，本地精简只保留最近对话的短摘录。两种方式都保留原消息。"
            : "Summarize with the model, or keep short excerpts of recent turns locally if the input is too long. Both keep the original messages."}</p>
          <div className={styles.actions}>
            <button type="button" disabled={!ready} onClick={() => void change("model")}>{zh ? "智能压缩" : "Summarize"}</button>
            <button type="button" disabled={!ready} onClick={() => void change("local")}>{zh ? "本地精简" : "Shorten locally"}</button>
          </div>
        </div>}
      </>}
      {error && <p role="alert">{error}</p>}
      {(pending || status) && <small role="status">{pending ? zh ? "正在处理…" : "Working…" : status}</small>}
      <div className={styles.actions}>
        <button type="button" onClick={onGuide}>{t("roomUx.guide")}</button>
        {member.identity && <button type="button" onClick={onProfile}>{identityText("groupOnly")}</button>}
        <button type="button" onClick={onSettings}>{t("roomUx.settings")}</button>
      </div>
    </div>}
  </details>;
}
