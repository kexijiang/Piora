import { readInWorker } from "../read-worker";
import { getRpcSession } from "../rpc-manager";
import type { SessionInfo } from "../types";
import { sessionIndexLocation } from "./location";

export async function readActivityPreviews(sessions: SessionInfo[], signal: AbortSignal) {
  const index = sessionIndexLocation();
  const items = await Promise.all(sessions.map(async session => {
    try {
      const leafId = getRpcSession(session.id)?.inner.sessionManager.getLeafId();
      if (leafId === null) return [{ id: session.id, text: "" }];
      const result = await readInWorker<{ text?: string; stale?: boolean }>(
        "sessionActivityPreview", { path: session.path, index, leafId }, signal,
      );
      if (result.stale) return [];
      return [{ id: session.id, text: result.text ?? "" }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && session.messageCount === 0) {
        return [{ id: session.id, text: "" }];
      }
      return [];
    }
  }));
  return items.flat();
}
