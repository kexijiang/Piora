import { existsSync } from "node:fs";
import { getRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { isMissingSessionFileError, resolveSessionDetailSource } from "@/lib/session-detail-source";
import { isSessionHistoryPageError } from "@/lib/session-read-repository";
import { serveSessionHistory } from "@/lib/session-index/history-response";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const source = await resolveSessionDetailSource(id, { getLiveSession: getRpcSession, resolveSessionPath, sessionFileExists: existsSync });
    if (!source) return Response.json({ error: "Session not found" }, { status: 404 });
    try { return await serveSessionHistory(id, source, request, true); }
    catch (error) {
      const query = new URL(request.url).searchParams;
      if (!isSessionHistoryPageError(error) || error.status !== 409 || query.has("older") || query.has("newer")) throw error;
      return await serveSessionHistory(id, source, request, true);
    }
  } catch (error) {
    if (isMissingSessionFileError(error)) return Response.json({ error: "Session not found" }, { status: 404 });
    if (isSessionHistoryPageError(error)) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: String(error) }, { status: 500 });
  }
}
