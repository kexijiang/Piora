import { NextResponse } from "next/server";
import { ensureRoomSessionIsolation } from "@/lib/room-session-isolation";
import { getRoomUsageSummary } from "@/lib/rooms/usage";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const sessionId = new URL(request.url).searchParams.get("sessionId");
    requireRoomMemberBySession(id, sessionId);
    ensureRoomSessionIsolation(id);
    const usage = await getRoomUsageSummary(id);
    return NextResponse.json({ usage }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return teamApiError(error);
  }
}
