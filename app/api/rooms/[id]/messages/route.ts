import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { requireRoomMemberBySession } from "@/lib/team-agent-api";
import { teamApiError } from "@/lib/team-api";
import { TeamError } from "@/lib/team-errors";
import { listRoomMessages } from "@/lib/room-store";
import { roomMessageWindow } from "@/lib/rooms/messages";
import { canRetryRoomSubmissionBySession, drainRoomSubmissions, listRoomSubmissions, submitRoomMessage, type RoomSubmissionInput } from "@/lib/room-submissions";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    requireRoomMemberBySession(id, query.get("sessionId"));
    // Classification can wait on several providers. Keep history/recovery
    // readable while its durable submission is being processed.
    void drainRoomSubmissions(id).catch(() => {});
    const aroundSeq = query.has("aroundSeq") ? Number(query.get("aroundSeq")) : undefined;
    const aroundMessageId = query.get("aroundMessageId");
    const afterSeq = Number(query.get("afterSeq"));
    const validAfter = Number.isSafeInteger(afterSeq) && afterSeq > 0 ? afterSeq : 0;
    const messages = aroundMessageId ? roomMessageWindow(id, aroundMessageId) : aroundSeq && Number.isFinite(aroundSeq) && aroundSeq > 0
      ? listRoomMessages(id, { afterSeq: Math.max(0, Math.floor(aroundSeq) - 40), beforeSeq: Math.floor(aroundSeq) + 40, limit: 120 })
      : listRoomMessages(id, { afterSeq: validAfter, oldestFirst: validAfter > 0, beforeSeq: query.has("beforeSeq") ? Number(query.get("beforeSeq")) : undefined, limit: 500 });
    return Response.json({ messages, submissions: listRoomSubmissions(id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return teamApiError(error); }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    // Allow base64 image attachments (up to 100 MiB decoded -> ~136 MiB base64 JSON).
    const body = await parseJsonWithinLimit(request, 140 * 1024 * 1024) as RoomSubmissionInput;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new TeamError("TEAM_INVALID_INPUT", "消息格式无效。");
    if (!canRetryRoomSubmissionBySession(id, body.clientPromptId, body.sessionId)) {
      requireRoomMemberBySession(id, body.sessionId);
    }
    const { message, submission } = await submitRoomMessage(id, body, undefined, true);
    const { input: _input, requestHash: _hash, autoTeamTask: _task, ...receipt } = submission;
    void _input; void _hash; void _task;
    return Response.json({ message, submission: receipt }, { status: 201 });
  } catch (error) { return teamApiError(error); }
}
