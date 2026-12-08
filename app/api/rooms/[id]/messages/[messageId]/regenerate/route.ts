import { NextResponse } from "next/server";
import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { ensureRoomSessionIsolation } from "@/lib/room-session-isolation";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { regenerateRoomMessage } from "@/lib/rooms/regenerate";
import { teamApiError } from "@/lib/team-api";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const { id, messageId } = await params;
    const body = await parseJsonWithinLimit(request, 16 * 1024) as {
      sessionId?: string;
      targetMemberId?: string;
      requestId?: string;
    };
    if (!body?.sessionId || typeof body.sessionId !== "string") {
      return NextResponse.json({ error: "sessionId is required" }, { status: 400 });
    }
    const { member } = requireRoomMemberBySession(id, body.sessionId);
    const room = ensureRoomSessionIsolation(id);
    const actor = room.members.find(candidate => candidate.memberId === member.memberId) ?? member;
    const result = await regenerateRoomMessage(id, {
      sessionId: actor.binding.sessionId,
      messageId,
      requestId: body.requestId,
      ...(typeof body.targetMemberId === "string" && body.targetMemberId.trim()
        ? { targetMemberId: body.targetMemberId.trim() }
        : {}),
    });
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    return teamApiError(error);
  }
}
