import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { localRoomUserAuthor } from "@/lib/room-local-user";
import { addRoomMemoryFact, getRoomMemory, removeRoomMemoryFact, updateRoomMemorySummary } from "@/lib/rooms/memory";
import { compactRoomMemory } from "@/lib/rooms/memory-compactor";
import type { RoomMemoryFactKind } from "@/lib/room-types";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { TeamError } from "@/lib/team-errors";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    requireRoomMemberBySession(id, new URL(request.url).searchParams.get("sessionId"));
    return Response.json({ memory: getRoomMemory(id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return teamApiError(error);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await parseJsonWithinLimit(request, 64 * 1024) as {
      sessionId?: unknown;
      action?: unknown;
      kind?: unknown;
      content?: unknown;
      sourceMessageId?: unknown;
      factId?: unknown;
      rollingSummary?: unknown;
    };
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.sessionId !== "string" || !body.sessionId) {
      throw new TeamError("TEAM_INVALID_INPUT", "请求参数无效。");
    }
    requireRoomMemberBySession(id, body.sessionId);

    if (body.action === "add_fact") {
      if (typeof body.content !== "string" || !body.content.trim()) {
        throw new TeamError("TEAM_INVALID_INPUT", "记忆内容不能为空。");
      }
      const user = localRoomUserAuthor();
      const { memory, fact } = addRoomMemoryFact(id, {
        kind: (typeof body.kind === "string" ? body.kind : "fact") as RoomMemoryFactKind,
        content: body.content,
        authorName: user.authorName,
        sourceMessageId: typeof body.sourceMessageId === "string" ? body.sourceMessageId : undefined,
      });
      return Response.json({ memory, fact }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }

    if (body.action === "remove_fact") {
      if (typeof body.factId !== "string" || !body.factId.trim()) {
        throw new TeamError("TEAM_INVALID_INPUT", "缺少要删除的记忆编号。");
      }
      return Response.json({ memory: removeRoomMemoryFact(id, body.factId) }, { headers: { "Cache-Control": "no-store" } });
    }

    if (body.action === "update_summary") {
      if (typeof body.rollingSummary !== "string") {
        throw new TeamError("TEAM_INVALID_INPUT", "摘要内容无效。");
      }
      return Response.json({
        memory: updateRoomMemorySummary(id, { rollingSummary: body.rollingSummary }),
      }, { headers: { "Cache-Control": "no-store" } });
    }

    if (body.action === "compact") {
      const compacted = await compactRoomMemory(id, { force: true });
      return Response.json({
        memory: compacted ?? getRoomMemory(id),
        compacted: Boolean(compacted),
      }, { headers: { "Cache-Control": "no-store" } });
    }

    throw new TeamError("TEAM_INVALID_INPUT", "不支持的记忆操作。");
  } catch (error) {
    return teamApiError(error);
  }
}
