import type { AgentMessage, ImageContent, ToolResultMessage } from "./types";
import type { Base64ImageAttachment } from "./image-attachments";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Accept both Pi's persisted/SSE format and the composer's optimistic format. */
export function getMessageImageSource(block: unknown): ImageContent["source"] | null {
  const image = record(block);
  if (image?.type !== "image") return null;
  const source = record(image.source);
  if (source?.type === "url" && typeof source.url === "string" && source.url) {
    return { type: "url", url: source.url };
  }
  if (source?.type === "base64" && typeof source.data === "string" && source.data) {
    return {
      type: "base64", data: source.data,
      media_type: typeof source.media_type === "string" && source.media_type ? source.media_type : "image/png",
    };
  }
  if (typeof image.data === "string" && image.data) {
    return {
      type: "base64", data: image.data,
      media_type: typeof image.mimeType === "string" && image.mimeType ? image.mimeType : "image/png",
    };
  }
  return null;
}

export function messageImageUrl(block: unknown): string {
  const source = getMessageImageSource(block);
  if (!source) return "";
  return source.type === "base64" ? `data:${source.media_type};base64,${source.data}` : source.url ?? "";
}

export function toolResultImages(result?: ToolResultMessage): ImageContent[] {
  if (!Array.isArray(result?.content)) return [];
  const images = result.content.filter((block): block is ImageContent => block?.type === "image" && !!getMessageImageSource(block));
  if (images.length < 2) return images;
  // Some tools return the same image in both SDK and provider formats.
  // Keep separate tool calls independent, even when their screenshots match.
  const seen = new Set<string>();
  return images.filter(block => {
    const url = messageImageUrl(block);
    if (seen.has(url)) return false;
    seen.add(url);
    return true;
  });
}

/** Keep diagnostic JSON readable without copying image bytes into the text. */
export function summarizeDiagnosticImage(_key: string, value: unknown) {
  const source = getMessageImageSource(value);
  if (!source) return value;
  if (source.type === "url" && !source.url?.startsWith("data:")) {
    // A projected URL can coexist with the provider's original inline bytes.
    const image = record(value);
    return { type: "image", mimeType: image?.mimeType, bytes: image?.bytes, source };
  }
  const data = source.data ?? source.url?.split(",", 2)[1] ?? "";
  const mimeType = source.media_type ?? source.url?.match(/^data:([^;,]+)/)?.[1];
  const bytes = Math.max(0, Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0));
  return { type: "image", mimeType, bytes };
}

export interface VisionRetryPayload {
  message: string;
  images?: Array<Base64ImageAttachment & { previewUrl: string }>;
}

/** Read the user's original image bytes, without rewriting persisted history. */
export function getVisionRetryPayload(messages: readonly AgentMessage[]): VisionRetryPayload | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user") continue;
    const blocks = Array.isArray(message.content) ? message.content : [];
    const text = (typeof message.content === "string" ? message.content : blocks
      .flatMap((block) => block?.type === "text" && typeof block.text === "string" ? [block.text] : [])
      .join("\n")).trim();
    const images = blocks.flatMap((block) => {
      const source = getMessageImageSource(block);
      if (source?.type !== "base64" || !source.data) return [];
      const mimeType = source.media_type ?? "image/png";
      return [{ data: source.data, mimeType, previewUrl: `data:${mimeType};base64,${source.data}` }];
    });
    if (text || images.length > 0) return { message: text, ...(images.length > 0 ? { images } : {}) };
  }
  return null;
}
