import { isRoomReplyTool } from "./rooms/active-control.ts";

/** Bounded, display-only projection of a member's current room turn. */
export interface RoomActivity {
  sessionId: string;
  model?: string;
  runId: string;
  status: "working" | "ended" | "error";
  phase: string;
  text: string;
  thinking: string;
  tools: Array<{ id: string; name: string; status: "running" | "completed" | "error"; input: string; output: string; collaborator?: string; specialistId?: string }>;
  browser: boolean;
  startedAt?: number;
  updatedAt: number;
}

type RuntimeMessage = { model?: string; provider?: string; role?: string; content?: unknown; toolCallId?: string; isError?: boolean; timestamp?: number; details?: unknown };
function completedSpecialist(result: RuntimeMessage | undefined, sessionId: string, type: unknown) {
  if (!result || result.isError || typeof type !== "string" || !type.startsWith("expert:")) return;
  const record = (result.details as { subagent?: Record<string, unknown> } | undefined)?.subagent;
  if (record?.parentSessionId === sessionId && record.status === "completed" && record.agentType === type &&
      typeof record.agentId === "string" && /^[a-z0-9_-]{1,128}$/iu.test(record.agentId)) return record.agentId;
}
const tail = (value: unknown, limit = 12_000) => typeof value === "string" ? value.slice(-limit) : "";
const blocks = (message?: RuntimeMessage): Array<Record<string, unknown>> => Array.isArray(message?.content) ? message.content : [];
const runtimeMessage = (value: unknown): RuntimeMessage => value && typeof value === "object" ? value as RuntimeMessage : {};

export function projectRoomActivity(input: {
  sessionId: string; runId: string; messages: readonly unknown[];
  streamingMessage?: unknown; pendingToolCalls: ReadonlySet<string>; compacting?: boolean; startedAt?: number;
}): RoomActivity {
  // Never include prompts, system instructions, or previous turns in the room feed.
  let start = input.messages.length;
  while (start > 0 && runtimeMessage(input.messages[start - 1]).role !== "user") start--;
  if (input.startedAt !== undefined && (runtimeMessage(input.messages[start - 1]).timestamp ?? 0) < input.startedAt) start = input.messages.length;
  if (start === 0) start = input.messages.length;
  const firstDetail = Math.max(start, input.messages.length - 32);
  const recent = input.messages.slice(firstDetail).map(runtimeMessage);
  if (input.streamingMessage && !recent.includes(runtimeMessage(input.streamingMessage))) recent.push(runtimeMessage(input.streamingMessage));
  const results = new Map(recent.filter((message) => message.role === "toolResult").map((message) => [message.toolCallId, message]));
  const tools: RoomActivity["tools"] = [];
  let text = "", thinking = "";
  let explicitReply = false;
  let model: string | undefined;
  for (const message of recent) {
    if (message.role !== "assistant") continue;
    if (typeof message.model === "string") model = [message.provider, message.model].filter(Boolean).join("/").slice(0, 512);
    for (const block of blocks(message)) {
      if (block.type === "text") text = tail(text + tail(block.text));
      if (block.type === "thinking") thinking = tail(thinking + tail(block.thinking));
      if (block.type === "toolCall") {
        const id = String(block.id ?? block.toolCallId ?? "");
        const result = results.get(id);
        const name = String(block.name ?? block.toolName ?? "tool");
        const args = (block.arguments ?? block.input ?? {}) as Record<string, unknown>;
        // While arguments stream, content can arrive before the action that identifies a draft.
        const response = isRoomReplyTool(name, args) || (name === "piora_room" && message === input.streamingMessage);
        explicitReply ||= response;
        const delegated = name === "Agent" || name === "SendMessage";
        tools.push({ id, name,
          status: result ? result.isError ? "error" : "completed" : "running",
          ...(delegated && { collaborator: tail(args.subagent_type, 200) || "Agent",
            specialistId: completedSpecialist(result, input.sessionId, args.subagent_type) }),
          input: response ? "" : delegated ? tail(args.description, 260) : tail(JSON.stringify(args), 2_000),
          output: delegated || response ? "" : tail(blocks(result).filter((item) => item.type === "text").map((item) => tail(item.text, 2_000)).join("\n"), 2_000),
        });
      }
    }
  }
  // Older tool details fall outside the display window. A send decision still
  // applies to the whole turn, including any later narration or process details.
  for (let i = firstDetail - 1; !explicitReply && i >= start; i--) {
    const message = runtimeMessage(input.messages[i]);
    explicitReply = message.role === "assistant" && blocks(message).some(block =>
      block.type === "toolCall" && isRoomReplyTool(String(block.name ?? block.toolName), block.arguments ?? block.input));
  }
  const active = tools.filter((tool) => input.pendingToolCalls.has(tool.id));
  return { sessionId: input.sessionId, runId: input.runId, status: "working",
    phase: input.compacting ? "正在整理上下文" : active.some(tool => tool.collaborator) ? "正在协作" : active.length ? `正在使用 ${active.map((tool) => tool.name).join("、")}` : input.streamingMessage ? blocks(runtimeMessage(input.streamingMessage)).at(-1)?.type === "thinking" ? "正在思考" : "正在回复" : "正在处理",
    model, text: explicitReply ? "" : text, thinking: explicitReply ? "" : thinking,
    tools: tools.slice(-12), browser: tools.some((tool) => /browser/i.test(tool.name)),
    startedAt: input.startedAt ?? runtimeMessage(input.messages[start - 1]).timestamp, updatedAt: Date.now() };
}
