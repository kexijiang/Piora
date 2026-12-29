import type { Agent } from "@earendil-works/pi-agent-core";
import type { Api, Model, ToolResultMessage } from "@earendil-works/pi-ai";
import { isComputerFrame } from "./vision-frames";

type Endpoint = Pick<Model<Api>, "api" | "baseUrl">;

function usesDeepSeekChat(model: Endpoint): boolean {
  if (model.api !== "openai-completions") return false;
  try { return new URL(model.baseUrl).origin === "https://api.deepseek.com"; }
  catch { return false; }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Pi 1.10 groups tool images in a synthetic user message. DeepSeek's Chat
 * Completions accepts images in tool.content. Only reattach a desktop frame
 * when both the tool call ID and the actual image bytes match; leave unfamiliar
 * layouts, user attachments and other gateways in their SDK representation. */
export function computerVisionPayload(payload: unknown, model: Endpoint, messages: readonly unknown[]): unknown {
  if (!usesDeepSeekChat(model) || !record(payload) || !Array.isArray(payload.messages)) return payload;
  const frames = new Map<string, string>();
  for (const message of messages) {
    if (!isComputerFrame(message)) continue;
    const frame = message as ToolResultMessage;
    const images = frame.content.filter(block => block.type === "image");
    if (frame.toolCallId && images.length === 1) {
      frames.set(frame.toolCallId, `data:${images[0].mimeType};base64,${images[0].data}`);
    }
  }
  if (!frames.size) return payload;
  const out = [...payload.messages];
  let changed = false;
  for (let i = out.length - 1; i >= 1; i--) {
    const attachment = out[i];
    if (attachment?.role !== "user" || !Array.isArray(attachment.content)
      || attachment.content[0]?.type !== "text" || attachment.content[0].text !== "Attached image(s) from tool result:") continue;
    const remaining = attachment.content.slice(1);
    for (let j = i - 1; j >= 0 && out[j]?.role === "tool"; j--) {
      const tool = out[j];
      const url = frames.get(tool.tool_call_id);
      if (!url || typeof tool.content !== "string") continue;
      const index = remaining.findIndex((part: unknown) =>
        record(part) && part.type === "image_url" && record(part.image_url) && part.image_url.url === url);
      if (index === -1) continue;
      const [image] = remaining.splice(index, 1);
      out[j] = { ...tool, content: [
        { type: "text", text: tool.content },
        { ...image, image_url: { ...image.image_url, detail: "original" } },
      ] };
      changed = true;
    }
    if (remaining.length === attachment.content.length - 1) continue;
    if (remaining.length) out[i] = { ...attachment, content: [attachment.content[0], ...remaining] };
    else out.splice(i, 1);
  }
  return changed ? { ...payload, messages: out } : payload;
}

/** Capture the context of this specific request, including after compaction.
 * Existing before_provider_request hooks still get the final say. */
export function installComputerVisionTransport(agent: Partial<Pick<Agent, "streamFunction">>): void {
  const stream = agent.streamFunction?.bind(agent);
  if (!stream) return;
  agent.streamFunction = (model, context, options) => {
    if (!context.messages.some(isComputerFrame)) return stream(model, context, options);
    if (!usesDeepSeekChat(model)) return stream(model, context, { ...options, cacheRetention: "none" });
    return stream(model, context, {
      ...options,
      cacheRetention: "none",
      onPayload: async (payload, target) => {
        const next = computerVisionPayload(payload, target, context.messages);
        return (await options?.onPayload?.(next, target)) ?? next;
      },
    });
  };
}
