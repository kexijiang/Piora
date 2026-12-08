import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { stopRoomActivity } from "@/lib/rooms/abort";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { TeamError } from "@/lib/team-errors";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await parseJsonWithinLimit(request, 64 * 1024) as {
      sessionId?: unknown;
      targetSessionId?: unknown;
    };
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new TeamError("TEAM_INVALID_INPUT", "请求格式无效。");
    }
    if (typeof body.sessionId !== "string" || !body.sessionId) {
      throw new TeamError("TEAM_INVALID_INPUT", "缺少会话标识。");
    }
    if (body.targetSessionId !== undefined && typeof body.targetSessionId !== "string") {
      throw new TeamError("TEAM_INVALID_INPUT", "目标成员会话标识无效。");
    }
    requireRoomMemberBySession(id, body.sessionId);
    const result = await stopRoomActivity(id, {
      targetSessionId: body.targetSessionId || undefined,
    });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return teamApiError(error);
  }
}
