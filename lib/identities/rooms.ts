import { randomUUID } from "node:crypto";
import { getRpcSession } from "../rpc-manager";
import { getTeamRunStore } from "../team-run-store";
import { requireRoomCoordinatorBySession } from "../team-agent-api";
import { provisionTeamAgentSession, rollbackProvisionedTeamAgentSession } from "../team-agent-provisioner";
import { addManagedRoomMember, listRooms } from "../room-store";
import { emitRoomEvent, getRoom, withRoomLockSync, writeRoom } from "../rooms/storage";
import type { CollaborationRoom } from "../room-types";
import { clearPendingSessionModel, readPendingSessionModel, scheduleSessionModels } from "../session-model-selection";
import { applyLinks, effectiveProfile, identityLink, type OverrideEdit } from "./room-links";
import { IdentityError, readDirectory, selectIdentities } from "./store";
import type { Identity, IdentityDirectory } from "./types";

/** Read one snapshot for a whole sidebar load. Keep the last applied room
 * profiles available if the directory needs repair. Explicit edits still fail. */
export function reconcileRoomList(rooms: CollaborationRoom[]) {
  if (!rooms.some(room => room.members.some(m => m.identity))) return rooms;
  let data: IdentityDirectory;
  try { data = readDirectory(); }
  catch { return rooms; }
  return rooms.map(room => reconcileIdentities(room, undefined, data));
}

export function reconcileIdentities(room: CollaborationRoom, edit?: OverrideEdit, data?: IdentityDirectory) {
  if (!edit && !room.members.some(m => m.identity)) return room;
  const people = (data ?? readDirectory()).identities;
  if (!edit && !room.members.some(m => m.identity && people.some(p => p.id === m.identity?.id && p.revision !== m.identity.revision))) return room;
  const running = !!getTeamRunStore().listTeamRuns(room.id, { includeTerminal: false, limit: 1 }).length;
  const result = applyLinks(room.id, people, m => running || Boolean(getRpcSession(m.binding.sessionId)?.isRunning()), edit);
  for (const id of result.changedModels) {
    // Let the existing managed session resolver re-apply the effective model
    // and its fallback policy without rewriting history or restarting busy work.
    const live = getRpcSession(id);
    if (live && !live.isRunning()) live.destroy();
  }
  return result.room;
}
/** Return only direct sessions whose next model changed, including cancelled selections. */
export function refreshIdentity(person: Identity, previous?: Identity): string[] {
  const data = readDirectory();
  const ids: string[] = [];
  if (previous && JSON.stringify(person.model) !== JSON.stringify(previous.model)) {
    for (const direct of data.directs) {
      if (direct.identityId !== person.id || direct.manualModel) continue;
      const pending = readPendingSessionModel(direct.sessionId);
      if (pending && pending.origin !== "identity") continue;
      if (!person.model) {
        if (!pending) continue;
        clearPendingSessionModel(direct.sessionId, pending.revision);
      }
      ids.push(direct.sessionId);
    }
    if (ids.length && person.model) scheduleSessionModels(ids, { ...person.model, origin: "identity" });
  }
  for (const room of listRooms()) {
    if (room.members.some(m => m.identity?.id === person.id)) reconcileIdentities(room, undefined, data);
  }
  return ids;
}

export function countRoomsForIdentity(identityId: string): number {
  let count = 0;
  for (const room of listRooms()) {
    if (room.members.some((member) => member.identity?.id === identityId)) count += 1;
  }
  return count;
}

/** Detach a permanently deleted identity from rooms and clear pending identity-origin models. */
export function detachDeletedIdentity(identityId: string, directSessionIds: readonly string[]): { roomCount: number } {
  for (const sessionId of directSessionIds) {
    try {
      const pending = readPendingSessionModel(sessionId);
      if (pending?.origin === "identity") clearPendingSessionModel(sessionId, pending.revision);
    } catch {
      // Keep deletion resilient even if a pending model record changed concurrently.
    }
  }
  let roomCount = 0;
  for (const room of listRooms()) {
    if (!room.members.some((member) => member.identity?.id === identityId)) continue;
    let changed = false;
    const updated = withRoomLockSync(room.id, () => {
      const current = getRoom(room.id);
      for (const member of current.members) {
        if (member.identity?.id !== identityId) continue;
        delete member.identity;
        changed = true;
      }
      if (changed) {
        current.updatedAt = Date.now();
        writeRoom(current);
      }
      return current;
    });
    if (changed) {
      roomCount += 1;
      emitRoomEvent({ type: "room", roomId: room.id, room: updated });
    }
  }
  return { roomCount };
}

export async function inviteIdentities(roomId: string, actor: string, keys: unknown, zh: boolean) {
  const { room } = requireRoomCoordinatorBySession(roomId, actor);
  const people = selectIdentities(keys, zh);
  const pending = people.filter(p => !room.members.some(m => m.identity?.id === p.id));
  if (pending.length + room.members.length > 12) throw new IdentityError("每个群最多 12 位智能体。");
  let saved = room;
  for (const person of pending) {
    const profile = effectiveProfile(person);
    const memberId = randomUUID();
    const binding = await provisionTeamAgentSession(saved, profile, memberId, true);
    try {
      saved = addManagedRoomMember(roomId, { memberId, profile, identity: identityLink(person), binding, requestedBy: actor });
    } catch (err) {
      await rollbackProvisionedTeamAgentSession(saved, binding);
      throw err;
    }
  }
  return saved;
}
