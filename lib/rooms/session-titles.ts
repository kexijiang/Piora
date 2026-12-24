import { SessionManager } from "@earendil-works/pi-coding-agent";
import { getRpcSession } from "../rpc-manager";
import { assertSessionNotMutating } from "../session-mutation";
import { invalidateSessionListCache, resolveSessionPath } from "../session-reader";
import { assertRoomSessionIsolated } from "./members";
import { getRoom } from "./storage";

/** Update only titles created by the team provisioner. A reused private
 * conversation or a member with a custom title must keep its own name. */
export async function refreshRoomSessionTitles(roomId: string, previousName: string) {
  const room = getRoom(roomId);
  if (room.name === previousName) return;
  for (const { binding } of room.members) {
    if (!binding.managedByPiora) continue;
    const id = binding.sessionId;
    try {
      const path = await resolveSessionPath(id);
      const latest = getRoom(roomId);
      const member = latest.members.find(item => item.binding.managedByPiora && item.binding.sessionId === id);
      if (!member) continue;
      assertRoomSessionIsolated(roomId, id);
      assertSessionNotMutating(id);
      const session = getRpcSession(id);
      const live = session?.isAlive() ? session : null;
      const manager = live?.inner.sessionManager ?? (path ? SessionManager.open(path) : null);
      if (!manager || manager.getSessionId() !== id || manager.getSessionName() !== `${previousName} · ${member.profile.name}`) continue;
      const title = `${latest.name} · ${member.profile.name}`;
      if (live) live.setSessionName(title);
      else manager.appendSessionInfo(title);
      invalidateSessionListCache();
    } catch (error) {
      // The room profile has already been saved. A missing or moving member
      // must not prevent the other task snapshots from being updated.
      console.warn("[rooms] Could not refresh member title", id, error);
    }
  }
}
