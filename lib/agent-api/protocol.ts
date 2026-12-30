import { validateAgentImages } from "../image-attachments";
import { normalizeUserInputAnswers } from "../user-input";
import type { ExtensionUiRequest, ExtensionUiResponse } from "../types";
import type { AgentEvent } from "../rpc/types";
import type { SessionMessageImage } from "../session-message-types";

export class BridgeError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export type JsonBody = Record<string, unknown>;

export function fields(body: JsonBody, keys: string[]) {
  if (Object.keys(body).some(k => !keys.includes(k))) throw new BridgeError(400, "unexpected_field");
}

export function parseMessage(body: JsonBody) {
  fields(body, ["message", "images", "idempotencyKey", "inputMode", "uiLocale"]);
  const { message, images, idempotencyKey, inputMode, uiLocale } = body;
  if (typeof message !== "string" || Buffer.byteLength(message) > 256 * 1024 ||
    typeof idempotencyKey !== "string" || !/^[a-zA-Z0-9._:-]{1,180}$/.test(idempotencyKey) ||
    (inputMode !== undefined && inputMode !== "text" && inputMode !== "auto") ||
    (uiLocale !== undefined && uiLocale !== "zh-CN" && uiLocale !== "en") ||
    validateAgentImages(images) || (!message.trim() && !(Array.isArray(images) && images.length))) {
    throw new BridgeError(400, "invalid_message");
  }
  const attachments = (images as SessionMessageImage[] | undefined)?.map(({ type, data, mimeType }) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mimeType)) throw new BridgeError(400, "invalid_image");
    return { type, data, mimeType };
  });
  // A normal chat message is literal. Slash-command execution is an explicit opt-in.
  return { message, inputMode: inputMode ?? "text", idempotencyKey: "agent-v1:" + idempotencyKey,
    uiLocale, ...(attachments?.length ? { images: attachments } : {}) };
}

export function pending(request: ExtensionUiRequest) {
  const { id } = request;
  if (request.method === "confirm" && request.toolApproval === true) {
    return { type: "approval", id, tool: request.title, message: request.message, expiresAt: request.expiresAt };
  }
  if (request.method === "request_user_input") {
    return { type: "questions", id, title: request.title, description: request.description,
      questions: request.questions, expiresAt: request.expiresAt };
  }
}

export function responseFor(body: JsonBody, requests: ExtensionUiRequest[]): ExtensionUiResponse {
  const { id } = body;
  if (typeof id !== "string" || !id) throw new BridgeError(400, "invalid_answer");
  const request = requests.find(r => r.id === id);
  if (!request || !pending(request)) throw new BridgeError(409, "no_longer_pending");
  const type = "extension_ui_response";
  if (request.method === "confirm") {
    fields(body, ["id", "confirmed"]);
    if (typeof body.confirmed === "boolean") return { type, id, confirmed: body.confirmed };
  }
  if (request.method === "request_user_input") {
    fields(body, ["id", "answers"]);
    try { return { type, id, answers: normalizeUserInputAnswers(request.questions, body.answers) }; }
    catch { throw new BridgeError(400, "invalid_answer"); }
  }
  throw new BridgeError(400, "invalid_answer");
}

// A stable projection, never a pass-through of internal RPC or SDK payloads.
export function publicEvent(event: AgentEvent) {
  if (event.type === "extension_ui_request") {
    if (event.method === "close") return { type: "resolved", id: event.id, reason: event.reason };
    return pending(event as ExtensionUiRequest);
  }
  if (event.type === "message_update") {
    const update = event.assistantMessageEvent as JsonBody | undefined;
    if (update?.type === "text_delta" && typeof update.delta === "string") return { type: "delta", text: update.delta };
  }
  if (event.type === "message_end") {
    const message = event.message as JsonBody | undefined;
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      const text = message.content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
      if (text) return { type: "reply", text };
    }
  }
  if (event.type === "prompt_started" || event.type === "prompt_done" || event.type === "prompt_error") {
    return { type: event.type, commandId: event.commandId, runId: event.runId };
  }
}
