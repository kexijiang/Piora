import type { Identity, IdentityNote, NoteScope } from "@/lib/identities/types";
import type { IdentityDeletionPreview } from "@/lib/identities/store";
import type { EffectiveEnvPreviewItem, EnvScope, MaskedEnvEntry } from "@/lib/identities/env-store";
import type { SessionInfo } from "@/lib/types";
import type { CollaborationRoom } from "@/lib/room-types";

export type NoteView = Pick<IdentityNote, "id" | "revision" | "updatedAt" | "source" | "text" | "scope">;
export type NotesResult = { notes: NoteView[]; scopes: NoteScope[] };
export interface IdentityEnvSnapshot {
  identityEntries: MaskedEnvEntry[];
  workspaceEntries: MaskedEnvEntry[];
  workspaceRoot?: string;
  workspaceLabel?: string;
  effective: EffectiveEnvPreviewItem[];
  liveSessions: {
    identity: { total: number; idle: number; busy: number };
    workspace: { total: number; idle: number; busy: number };
  };
}
type Results = {
  specialist: { identity: Identity };
  save: { identity: Identity; modelSessionIds: string[] };
  archive: { identity: Identity };
  deletionPreview: { preview: IdentityDeletionPreview };
  delete: { deletedId: string; directSessionIds: string[]; roomCount: number };
  direct: { session: SessionInfo };
  createRoom: { room: CollaborationRoom }; invite: { room: CollaborationRoom }; override: { room: CollaborationRoom };
  notes: NotesResult; note: NotesResult; copyMember: { identity: Identity };
};
type EnvResults = {
  save: IdentityEnvSnapshot;
  reveal: { key: string; value: string };
  systemKeys: { keys: Array<{ key: string; sensitive: boolean }> };
  importSystem: IdentityEnvSnapshot & { importedCount: number };
  export: { format: "dotenv" | "json"; content: string };
  import: IdentityEnvSnapshot & { importedCount: number; skippedRedactedCount: number };
  apply: IdentityEnvSnapshot & { restartedCount: number; busyCount: number };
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
export async function loadIdentityEnv(identityId: string, cwd?: string, signal?: AbortSignal): Promise<IdentityEnvSnapshot> {
  const params = new URLSearchParams({ identityId });
  if (cwd) params.set("cwd", cwd);
  const response = await fetch(`/api/identities/env?${params.toString()}`, { signal, cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !data) throw new Error(data?.error?.message || data?.error || "HTTP " + response.status);
  return data as IdentityEnvSnapshot;
}
export async function identityEnvAction<A extends keyof EnvResults>(
  action: A,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<EnvResults[A]> {
  const response = await fetch("/api/identities/env", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, action }),
    signal,
  });
  const data = await response.json();
  if (!response.ok || !data) throw new Error(data?.error?.message || data?.error || "HTTP " + response.status);
  return data as EnvResults[A];
}
export type { EnvScope, MaskedEnvEntry, EffectiveEnvPreviewItem, IdentityDeletionPreview };
export const actorOf = (room: CollaborationRoom) =>
  room.members.find(member => member.memberId === room.coordination.coordinatorMemberId)?.binding.sessionId;
