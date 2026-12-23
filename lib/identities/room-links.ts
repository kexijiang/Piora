import type { RoomMember } from "../room-types";
import type { TeamAgentProfile } from "../team-types";
import { createRoomChatProfile, validateTeamAgentProfile } from "../team-agent-templates";
import { emitRoomEvent, getRoom, withRoomLockSync, writeRoom } from "../rooms/storage";
import type { Identity, IdentityLink, IdentityOverrides } from "./types";
import { IdentityError } from "./store";

export function identityLink(person: Identity, overrides: IdentityOverrides = {}): IdentityLink {
  return { id: person.id, tone: person.tone, revision: person.revision, overrides };
}
export function effectiveProfile(person: Identity, overrides: IdentityOverrides = {}, base?: TeamAgentProfile) {
  const model = overrides.sessionModel ? undefined : overrides.model ?? person.model;
  const name = overrides.name || person.name;
  const roleDescription = [person.specialty, overrides.specialty].filter(Boolean).join("\n");
  return validateTeamAgentProfile({
    ...(base ?? createRoomChatProfile({ name })),
    name, roleDescription,
    modelPolicy: model
      ? { mode: "pinned", ...model, thinkingLevel: base?.modelPolicy.mode === "pinned" ? base.modelPolicy.thinkingLevel : "medium" }
      : { mode: "session" },
  });
}

/** The admission receipt determines the link; names and list order never identify people. */
export function linkNewRoster(roomId: string, memberIds: string[], roster: Identity[]) {
  return withRoomLockSync(roomId, () => {
    const room = getRoom(roomId);
    let changed = false;
    for (const [i, person] of roster.entries()) {
      const member = room.members.find(m => m.memberId === memberIds[i]);
      if (!member || (member.identity && member.identity.id !== person.id)) throw new IdentityError("成员已更改，请刷新。", 409);
      if (member.identity) continue;
      member.identity = identityLink(person);
      member.profile = effectiveProfile(person, {}, member.profile);
      changed = true;
    }
    if (changed) writeRoom(room);
    return room;
  });
}

export interface OverrideEdit {
  actor: string;
  memberId: string;
  revision: number;
  overrides: IdentityOverrides;
}
export function applyLinks(roomId: string, people: Identity[], busy: (member: RoomMember) => boolean, edit?: OverrideEdit) {
  const changedModels: string[] = [];
  let changed = false;
  const room = withRoomLockSync(roomId, () => {
    const current = getRoom(roomId);
    if (edit) {
      const actor = current.members.find(m => m.memberId === current.coordination.coordinatorMemberId);
      const target = current.members.find(m => m.memberId === edit.memberId);
      if (!actor || actor.binding.sessionId !== edit.actor) throw new IdentityError("需要群管理权限。", 403);
      if (!target?.identity || target.profile.revision !== edit.revision) throw new IdentityError("成员资料已变化，请刷新。", 409);
    }
    for (const member of current.members) {
      if (!member.identity) continue;
      const person = people.find(p => p.id === member.identity!.id);
      const changing = edit && member.memberId === edit.memberId;
      if (!person) {
        if (changing) throw new IdentityError("该智能体已不存在，请刷新后重试。", 404);
        continue;
      }
      if (!changing && member.identity.revision === person.revision) continue;
      if (member.binding.status !== "ready" || busy(member)) {
        if (changing) throw new IdentityError("成员正在工作，请在任务结束后再修改。", 409);
        continue;
      }
      const overrides = changing ? edit.overrides : member.identity.overrides;
      const next = effectiveProfile(person, overrides, member.profile);
      if (JSON.stringify(next.modelPolicy) !== JSON.stringify(member.profile.modelPolicy)) changedModels.push(member.binding.sessionId);
      member.identity = identityLink(person, overrides);
      member.profile = { ...next, revision: member.profile.revision + 1 };
      changed = true;
    }
    if (changed) { current.updatedAt = Date.now(); writeRoom(current); }
    return current;
  });
  if (changed) emitRoomEvent({ type: "room", roomId, room });
  return { room, changedModels };
}
