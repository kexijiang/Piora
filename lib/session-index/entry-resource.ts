import { existsSync } from "node:fs";
import { getRpcSession } from "../rpc-manager";
import { isMissingSessionFileError } from "../session-detail-source";
import { isSessionHistoryPageError, readSessionHistoryEntry, SessionHistoryPageError } from "../session-read-repository";
import { resolveSessionPath } from "../session-reader";
import type { SessionEntry } from "../types";

export async function readEntryResource(
  id: string, entryId: string, request: Request, operation: "sessionPayload" | "sessionMedia",
): Promise<SessionEntry | undefined> {
  if (!entryId || entryId.length > 128) throw new SessionHistoryPageError(400, "Invalid history entry");
  const live = getRpcSession(id);
  if (live?.isAlive() && (live.isRunning() || !live.sessionFile || !existsSync(live.sessionFile))) {
    const entry = live.inner.sessionManager.getEntry(entryId);
    if (entry) return entry as unknown as SessionEntry;
  }
  const path = await resolveSessionPath(id);
  return path ? readSessionHistoryEntry(path, entryId, request.signal, operation) : undefined;
}

export function entryResourceError(error: unknown) {
  if (isSessionHistoryPageError(error)) return Response.json({ error: error.message }, { status: error.status });
  if (isMissingSessionFileError(error)) return Response.json({ error: "History entry not found" }, { status: 404 });
  return Response.json({ error: "Could not read the history entry" }, { status: 500 });
}
