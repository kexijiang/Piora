import { delegationDisabled } from "@/lib/identities/delegation";
import { listSubagentRecords } from "@/lib/subagent-store";
import { saveSpecialist } from "@/lib/identities/store";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { teamApiError } from "@/lib/team-api";
import { createManagedRoom } from "@/lib/room-creation";
import { requireRoomCoordinatorBySession } from "@/lib/team-agent-api";
import { directNotesContext, identityWorkspace, openDirect } from "@/lib/identities/direct";
import { deleteIdentityEnv } from "@/lib/identities/env-store";
import { archiveIdentity, deleteIdentity, IdentityError, identityText, parseOverrides, previewDeleteIdentity, readDirectory, requireIdentity, saveIdentity, selectIdentities } from "@/lib/identities/store";
import { changeNote, projectKey, visibleNotes, type NoteContext } from "@/lib/identities/memory";
import { countRoomsForIdentity, detachDeletedIdentity, inviteIdentities, reconcileIdentities, refreshIdentity } from "@/lib/identities/rooms";
import { listAllSessions } from "@/lib/session-reader";
import type { NoteScope } from "@/lib/identities/types";

export const dynamic = "force-dynamic";
const json = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });

function failure(error: unknown) {
  // SDK extensions and route handlers can load separate copies of the same class.
  if (error instanceof Error && error.name === "IdentityError" && "status" in error &&
      typeof error.status === "number" && Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
    return jsonError(error.message, error.status);
  }
  return teamApiError(error);
}
function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status });
}
export function GET(request?: Request) {
  try {
    const session = request && new URL(request.url).searchParams.get("activity");
    const { identities, directs } = readDirectory();
    if (session) return json({ updatedAt: directs.find(d => d.sessionId === session)?.memoryUpdatedAt ?? 0 });
    return json({ identities, delegationDisabled: delegationDisabled() });
  } catch (error) { return failure(error); }
}

type RequestData = Record<string, unknown>;
const str = (data: RequestData, field: string) => identityText(data[field], 160);
async function noteContext(data: RequestData): Promise<NoteContext> {
  const identityId = str(data, "id");
  if (data.roomId) {
    const { room } = requireRoomCoordinatorBySession(str(data, "roomId"), data.actor);
    if (!room.members.some(m => m.identity?.id === identityId)) throw new IdentityError("已不在群聊中。", 409);
    return { identityId, room: room.id, project: projectKey(room.projectRoot) };
  }
  const { project, cwd } = await identityWorkspace(data.cwd);
  return directNotesContext(identityId, project, data.sessionId ? str(data, "sessionId") : undefined, cwd);
}

export async function POST(request: Request) {
  try {
    const data = await parseJsonWithinLimit(request, 64 * 1024) as RequestData;
    const zh = data?.locale !== "en";
    switch (data?.action) {
      case "specialist": {
        const parent = str(data, "sessionId");
        const agentId = str(data, "agentId");
        if (!/^[a-z0-9_-]{1,128}$/i.test(parent)) throw new IdentityError("无效的会话。");
        const task = listSubagentRecords(parent).find(t => t.agentId === agentId && t.assignment);
        if (!task?.agentType.startsWith("expert:")) throw new IdentityError("找不到这位临时专家。", 404);
        return json({ identity: saveSpecialist(task.agentType.slice(7)) });
      }
      case "save": {
        const old = data.id ? requireIdentity(readDirectory(), data.id) : undefined;
        const identity = saveIdentity(data.profile, old?.id, Number(data.revision));
        const modelSessionIds = old ? refreshIdentity(identity, old) : [];
        return json({ identity, modelSessionIds });
      }
      case "archive": {
        if (typeof data.archived !== "boolean") throw new IdentityError("请指定归档或恢复。");
        return json({ identity: archiveIdentity(str(data, "id"), Number(data.revision), data.archived) });
      }
      case "deletionPreview": {
        const id = str(data, "id");
        let liveSessionIds = new Set<string>();
        try {
          liveSessionIds = new Set((await listAllSessions()).map((session) => session.id));
        } catch {
          // Session index unavailable; still return accurate room count and revision.
        }
        const roomCount = countRoomsForIdentity(id);
        return json({ preview: previewDeleteIdentity(id, liveSessionIds, roomCount) });
      }
      case "delete": {
        const id = str(data, "id");
        const { deleted, directSessionIds } = deleteIdentity(id, Number(data.revision));
        try {
          deleteIdentityEnv(id);
        } catch {
          // Do not abort identity deletion if env file cleanup hits a transient error.
        }
        const { roomCount } = detachDeletedIdentity(id, directSessionIds);
        return json({ deletedId: deleted.id, directSessionIds, roomCount });
      }
      case "direct": {
        const workspace = await identityWorkspace(data.cwd);
        const [person] = selectIdentities([data.key], zh);
        const session = await openDirect(person.id, workspace, data.fresh === true);
        return json({ session });
      }
      case "createRoom": {
        const clientCreationId = str(data, "clientCreationId");
        const { cwd } = await identityWorkspace(data.cwd);
        const people = selectIdentities(data.keys, zh);
        const name = identityText(data.name, 120, true) || people.map(p => p.name).slice(0, 3).join(zh ? "、" : ", ").slice(0, 100)
          + (people.length > 3 ? (zh ? " 等" : " +") + people.length : "") + (people.length === 1 ? (zh ? "的协作群" : " group") : "");
        const room = await createManagedRoom({
          clientCreationId, name, cwd, template: "custom",
          agents: people.map(p => ({ name: p.name, roleDescription: p.specialty })),
        }, undefined, people);
        return json({ room });
      }
      case "invite":
        return json({ room: await inviteIdentities(str(data, "roomId"), str(data, "actor"), data.keys, zh) });
      case "override": {
        const actor = str(data, "actor");
        const { room } = requireRoomCoordinatorBySession(str(data, "roomId"), actor);
        return json({ room: reconcileIdentities(room, {
          actor, memberId: str(data, "memberId"), revision: Number(data.revision), overrides: parseOverrides(data.overrides),
        }) });
      }
      case "copyMember": {
        const { room } = requireRoomCoordinatorBySession(str(data, "roomId"), data.actor);
        const member = room.members.find(m => m.memberId === data.memberId);
        if (!member || member.identity) throw new IdentityError("成员资料已经变化，请刷新。", 409);
        const { name, roleDescription, modelPolicy } = member.profile;
        return json({ identity: saveIdentity({
          name: name.slice(0, 60), specialty: roleDescription.slice(0, 1600), tone: "ocean",
          model: modelPolicy.mode === "pinned" ? modelPolicy : undefined,
        }) });
      }
      case "notes":
      case "note": {
        const ctx = await noteContext(data);
        if (data.action === "note") {
          changeNote(ctx, {
            id: data.noteId ? str(data, "noteId") : undefined, revision: Number(data.revision),
            scope: data.scope as NoteScope, text: data.text as string, remove: data.remove === true,
          });
        }
        const notes = visibleNotes(readDirectory(), ctx).map(({ id, revision, updatedAt, source, text, scope }) =>
          ({ id, revision, updatedAt, source, text, scope }));
        return json({ notes, scopes: [
          "identity", "user", ...(ctx.project ? ["project"] : []), ...(ctx.room ? ["room"] : []), ...(ctx.direct ? ["direct"] : []),
        ] });
      }
      default: throw new IdentityError("不支持的智能体操作。");
    }
  } catch (error) { return failure(error); }
}
