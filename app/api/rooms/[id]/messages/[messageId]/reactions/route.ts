import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { localRoomUserAuthor } from "@/lib/room-local-user";
import { toggleRoomReaction } from "@/lib/rooms/reactions";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { TeamError } from "@/lib/team-errors";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const { id, messageId } = await params;
    const body = await parseJsonWithinLimit(request, 16 * 1024) as {
      sessionId?: unknown;
      emoji?: unknown;
      mode?: unknown;
    };
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.sessionId !== "string" || !body.sessionId) {
      throw new TeamError("TEAM_INVALID_INPUT", "请求参数无效。");
    }
    requireRoomMemberBySession(id, body.sessionId);
    if (typeof body.emoji !== "string" || !body.emoji.trim()) {
      throw new TeamError("TEAM_INVALID_INPUT", "请选择表情。");
    }
    const user = localRoomUserAuthor();
    const result = toggleRoomReaction(id, {
      messageId,
      emoji: body.emoji,
      mode: body.mode === "add" ? "add" : "toggle",
      actor: { actorKind: "user", actorId: user.authorId, actorName: user.authorName },
    });
    return Response.json({ messageId, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return teamApiError(error);
  }
}
