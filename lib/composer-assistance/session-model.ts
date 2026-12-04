import { readPendingSessionModel } from "../session-model-selection";
import type { ReplyModel } from "../reply-suggestions";

export function getComposerSessionModel(
  id: string,
  live: { provider: string; id: string } | undefined,
  saved: ReplyModel | null,
): ReplyModel | null {
  const pending = readPendingSessionModel(id);
  if (pending) return { provider: pending.provider, modelId: pending.modelId };
  return live ? { provider: live.provider, modelId: live.id } : saved;
}
