import { MAX_ATTACHED_IMAGE_BYTES } from "../image-attachments";
import { getMessageImageSource } from "../message-images";
import type { UserMessage } from "../types";

function toBase64(bytes: Uint8Array): string {
  const encoded: string[] = [];
  // Each group has a multiple of three bytes so concatenation needs no padding repair.
  const chunkSize = 12 * 1024;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    encoded.push(btoa(String.fromCharCode(...bytes.subarray(i, i + chunkSize))));
  }
  return encoded.join("");
}

export async function restoreDeferredUserImages(
  message: UserMessage, sessionId: string, entryId: string, signal?: AbortSignal, fetchImage = fetch,
): Promise<UserMessage> {
  if (!Array.isArray(message.content) || !message.content.some(block => block.type === "image" && block.deferredImage)) return message;
  const localPath = "/api/sessions/" + encodeURIComponent(sessionId) + "/entries/" + encodeURIComponent(entryId) + "/media?";
  const content = await Promise.all(message.content.map(async block => {
    if (block.type !== "image" || !block.deferredImage) return block;
    const source = getMessageImageSource(block);
    if (source?.type !== "url" || !source.url?.startsWith(localPath)) throw new Error("Invalid history image reference");
    const response = await fetchImage(source.url, { signal });
    const mime = response.headers.get("content-type");
    if (!response.ok || !mime?.startsWith("image/")) throw new Error("Could not restore the original image");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_ATTACHED_IMAGE_BYTES || block.bytes !== undefined && block.bytes !== bytes.length) {
      throw new Error("The original image changed or exceeds the attachment limit");
    }
    return { type: "image" as const, source: { type: "base64" as const, data: toBase64(bytes), media_type: mime } };
  }));
  return { ...message, content };
}
