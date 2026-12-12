import { parseJsonWithinLimit } from "@/lib/bounded-json";
import { readLaboratorySettings } from "@/lib/laboratory-settings";
import { getRpcSession } from "@/lib/rpc-manager";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const runtime = "nodejs";

function reply(status: string, code: number) {
  return Response.json({ status }, { status: code, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!request.headers.get("origin") || !isApiRequestAllowed(request) || request.headers.get("x-piora-action") !== "card"
    || !hasJsonContentType(request)) return reply("blocked", 403);
  try {
    if (!readLaboratorySettings().intelligentUiEnabled) return reply("blocked", 403);
    const { id } = await params;
    // Only the current session with an established event channel can present approvals.
    const session = getRpcSession(id);
    if (!session || session.sessionId !== id || !session.isAlive()) return reply("stale", 409);
    const { parseCommand, performCardAction } = await import("@/lib/intelligent-ui/actions");
    const command = parseCommand(await parseJsonWithinLimit(request, 64_000));
    if (!command) return reply("invalid", 400);
    const result = await performCardAction(session, command, AbortSignal.any([request.signal, AbortSignal.timeout(600_000)]));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return reply("failed", 400);
  }
}
