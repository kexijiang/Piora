import { findRoomMessage } from "@/lib/room-store";
import { serveStoredRoomImage } from "@/lib/rooms/images";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { TeamError } from "@/lib/team-errors";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; messageId: string; index: string }> },
) {
  try {
    const { id, messageId, index } = await params;
    requireRoomMemberBySession(id, new URL(request.url).searchParams.get("sessionId"));
    if (!/^\d{1,2}$/u.test(index)) throw new TeamError("TEAM_INVALID_INPUT", "图片编号无效。");
    const image = findRoomMessage(id, messageId)?.images?.[Number(index)];
    if (!image) throw new TeamError("TEAM_INVALID_INPUT", "图片不存在。");
    return serveStoredRoomImage(id, image);
  } catch (error) {
    return teamApiError(error);
  }
}
