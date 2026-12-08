import { searchRoomMessages } from "@/lib/rooms/search";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    requireRoomMemberBySession(id, query.get("sessionId"));
    const hits = searchRoomMessages(id, {
      query: query.get("q") ?? undefined,
      memberId: query.get("memberId") ?? undefined,
      hasImages: query.get("hasImages") === "1" || query.get("hasImages") === "true",
      limit: query.has("limit") ? Number(query.get("limit")) : 40,
    });
    return Response.json({ hits }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return teamApiError(error);
  }
}
