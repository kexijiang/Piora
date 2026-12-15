import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { compactMemberContext } from "@/lib/rooms/member-context";
import { teamApiError } from "@/lib/team-api";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; memberId: string }> }) {
  try {
    const { id, memberId } = await params;
    const body = await parseJsonWithinLimit(request, 4096) as { sessionId?: unknown; expectedRevision?: unknown; mode?: unknown };
    await compactMemberContext({ roomId: id, actor: body.sessionId, memberId, expectedRevision: body.expectedRevision }, body.mode);
    return Response.json({ ok: true });
  } catch (error) { return teamApiError(error); }
}
