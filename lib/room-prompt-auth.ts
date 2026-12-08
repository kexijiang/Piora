import { getActivePromptRun } from "./prompt-run-registry.ts";
import { isRoomGenerationStale } from "./rooms/active-control.ts";

export function assertSharedRoomReplyAllowed(sessionId: string, roomId: string): void {
  const prompt = getActivePromptRun(sessionId);
  if (prompt?.source === "room" && prompt.roomContext?.roomId === roomId) {
    const { stopGeneration } = prompt.roomContext;
    if (stopGeneration !== undefined && isRoomGenerationStale(roomId, stopGeneration, sessionId)) {
      throw new Error("This room turn was stopped.");
    }
    return;
  }
  throw new Error(
    "Shared Room replies are only allowed while handling a message dispatched from that Room. Direct Session chats remain private.",
  );
}
