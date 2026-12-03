import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { requireRoomCoordinatorBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { getTeamCoordinatorService } from "@/lib/team-coordinator-service";
import { parseRunDecision } from "@/lib/team/run-decisions";

export async function POST(request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  try {
    const { id, runId } = await params;
    const body = await parseJsonWithinLimit(request, 64 * 1024) as { sessionId?: unknown } | null;
    requireRoomCoordinatorBySession(id, body?.sessionId);
    const run = await getTeamCoordinatorService().decideRun(id, runId, parseRunDecision(body));
    return Response.json({ run });
  } catch (error) { return teamApiError(error); }
}
