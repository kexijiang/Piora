import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { MAX_ATTACHED_IMAGES, type Base64ImageAttachment } from "../image-attachments";
import { getActivePromptRun } from "../prompt-run-registry";
import { persistSessionImages, resolveSessionImagePath } from "./session-images";

interface ImageSession {
  readonly sessionFile?: string;
  readonly sessionId: string;
}

type FileRef = { storedName: string };
type UserMessage = Extract<AgentMessage, { role: "user" }> & { pioraImageFiles?: FileRef[] };

/** Project paths into model context only. Keep absolute paths out of user text,
 * UI history, command journals and the portable session metadata. */
export function createSessionImageProjection(session: ImageSession) {
  const legacy = new WeakMap<object, FileRef[]>();
  return (messages: AgentMessage[]): AgentMessage[] => {
    const file = session.sessionFile;
    if (!file || getActivePromptRun(session.sessionId)?.source === "room") return messages;
    const lastUser = messages.findLastIndex(message => message.role === "user");
    // Bound lazy recovery to the latest attached set. Do not extract an entire
    // old transcript on the first text follow-up or persist tool screenshots.
    const latestSet = messages.findLastIndex(message => message.role === "user"
      && Array.isArray(message.content) && message.content.some(block => block.type === "image"));
    return messages.map((message, index) => {
      if (message.role !== "user" || !Array.isArray(message.content)) return message;
      const { pioraImageFiles, ...user } = message as UserMessage;
      let refs = pioraImageFiles ?? legacy.get(message);
      // An empty list marks a room attachment, already owned by its room.
      if (refs !== undefined && (!Array.isArray(refs) || !refs.length || refs.length > MAX_ATTACHED_IMAGES)) return user;
      const resolvePaths = (names: FileRef[]) => names.map(ref => typeof ref?.storedName === "string"
        ? resolveSessionImagePath(file, ref.storedName) : undefined);
      let paths = refs ? resolvePaths(refs) : [];
      if (index === latestSet && (!refs || paths.some(path => !path))) {
        const images: Base64ImageAttachment[] = message.content.filter(block => block.type === "image");
        try {
          const saved = persistSessionImages(file, images);
          refs = saved.map(({ storedName }) => ({ storedName }));
          legacy.set(message, refs);
          paths = saved.map(image => image.path);
        } catch {
          // Missing or malformed legacy data must not block a new prompt.
        }
      }
      if (!paths.some(Boolean)) return pioraImageFiles ? user : message;
      const lines = paths.map((path, i) => `${i + 1}. ${path ? JSON.stringify(path) : "(file unavailable)"}`);
      const note = { type: "text" as const, text: [
        "[Attached image files on the local host, in order. Use these paths for file operations.]",
        ...lines,
      ].join("\n") };
      const content = index < lastUser && paths.every(Boolean)
        ? message.content.filter(block => block.type !== "image")
        : message.content;
      return { ...user, content: [...content, note] };
    });
  };
}
