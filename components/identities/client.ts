import type { Identity, IdentityNote, NoteScope } from "@/lib/identities/types";
import type { SessionInfo } from "@/lib/types";
import type { CollaborationRoom } from "@/lib/room-types";

export type NoteView = Pick<IdentityNote, "id" | "revision" | "updatedAt" | "source" | "text" | "scope">;
export type NotesResult = { notes: NoteView[]; scopes: NoteScope[] };
type Results = {
  specialist: { identity: Identity };
  save: { identity: Identity; modelSessionIds: string[] };
  archive: { identity: Identity }; direct: { session: SessionInfo };
  createRoom: { room: CollaborationRoom }; invite: { room: CollaborationRoom }; override: { room: CollaborationRoom };
  notes: NotesResult; note: NotesResult; copyMember: { identity: Identity };
};
export async function directory(signal: AbortSignal): Promise<{ identities: Identity[]; delegationDisabled?: boolean }> {
  const response = await fetch("/api/identities", { signal, cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !Array.isArray(data?.identities)) throw new Error("Invalid directory");
  return data;
}
export async function identityAction<A extends keyof Results>(action: A, body: Record<string, unknown>, signal?: AbortSignal): Promise<Results[A]> {
  const response = await fetch("/api/identities", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, action }), signal,
  });
  const data = await response.json();
  if (!response.ok || !data) throw new Error(data?.error?.message || data?.error || "HTTP " + response.status);
  return data;
}
export const actorOf = (room: CollaborationRoom) =>
  room.members.find(member => member.memberId === room.coordination.coordinatorMemberId)?.binding.sessionId;
