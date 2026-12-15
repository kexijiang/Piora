import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { createCoreModelServices, createTrustedModelServices, resolveModelRequestCwd } from "../model-runtime-context";
import { resolveVisibleModels } from "../model-scope";
import { TeamError } from "../team-errors";
import { validateTeamAgentProfile } from "../team-agent-templates";
import type { TeamAgentProfile, TeamThinkingLevel } from "../team-types";
import { appendRoomAudit, emitRoomEvent, withRoomLockSync, writeRoom } from "./storage";
import { requireIdleMember, type RoomMemberTarget } from "./member-runtime";

type ModelPolicy = TeamAgentProfile["modelPolicy"];

async function visibleScope(cwd?: string) {
  const workspace = await resolveModelRequestCwd(cwd);
  const services = await createTrustedModelServices(workspace).catch(() => createCoreModelServices(workspace));
  return resolveVisibleModels(services.modelRuntime, services.settingsManager.getEnabledModels());
}

export async function validateMemberModel(raw: unknown, cwd?: string, scope = visibleScope): Promise<ModelPolicy> {
  const policy = raw as Partial<Extract<ModelPolicy, { mode: "pinned" }>> | { mode: "session" | "inherit" } | null;
  if (policy?.mode === "session" || policy?.mode === "inherit") return { mode: "session" };
  if (policy?.mode !== "pinned" || typeof policy.provider !== "string" || !policy.provider.trim()
    || typeof policy.modelId !== "string" || !policy.modelId.trim()) {
    throw new TeamError("TEAM_INVALID_INPUT", "请选择成员会话模型或有效的指定模型。");
  }
  const { visible, thinkingLevelPins } = await scope(cwd);
  const model = visible.find(item => item.provider === policy.provider && item.id === policy.modelId);
  if (!model) throw new TeamError("TEAM_INVALID_INPUT", "模型已不可用，请刷新并重新选择。");
  const requested = thinkingLevelPins[`${model.provider}/${model.id}`] ?? policy.thinkingLevel;
  const level = requested && ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(requested)
    ? requested as TeamThinkingLevel : "medium";
  return { mode: "pinned", provider: model.provider, modelId: model.id, thinkingLevel: clampThinkingLevel(model, level) };
}

/** Changing only the model never rebinds a member or changes its roles, tools or shared identity. */
export async function changeMemberModel(target: RoomMemberTarget, raw: unknown, scope = visibleScope) {
  const current = requireIdleMember(target);
  const policy = await validateMemberModel(raw, current.member.binding.cwd ?? current.room.projectRoot, scope);
  const { room, member } = withRoomLockSync(target.roomId, () => {
    const checked = requireIdleMember(target, current.member.binding.sessionId);
    const { room, member, live } = checked;
    member.profile = validateTeamAgentProfile({ ...member.profile, revision: member.profile.revision + 1, modelPolicy: policy });
    if (member.identity) {
      const overrides = member.identity.overrides;
      if (policy.mode === "session") {
        delete overrides.model;
        overrides.sessionModel = true;
      } else {
        delete overrides.sessionModel;
        overrides.model = { provider: policy.provider, modelId: policy.modelId };
      }
    }
    room.updatedAt = Date.now();
    writeRoom(room);
    // The resolver restores the same transcript with the new model and fallback policy next turn.
    live?.destroy();
    return checked;
  });
  appendRoomAudit(room.id, target.actor as string, "member.updated", `已更新「${member.profile.name}」在本群使用的模型。`);
  emitRoomEvent({ type: "room", roomId: room.id, room });
  return room;
}
