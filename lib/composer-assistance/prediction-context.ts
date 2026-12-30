import { predictionContext } from "../input-prediction";
import { estimatePromptTokens } from "../prompt-input-policy";

interface Message { role: string; content?: unknown }
interface PredictionInput { cwd: string; leaf: string; locale: string; conversation: string }
interface ModelLimits { contextWindow?: number; maxTokens?: number }
export interface PredictionRequest { content: string; maxTokens: number }

function textOf(message: Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(part => part?.type === "text" && typeof part.text === "string")
    .map(part => part.text).join("\n");
}

/** Used only if even the last exchange cannot fit. Never edit stored messages
 * or slice serialized JSON. Keep the goal at the start and the outcome at the end. */
export function predictionExcerpt(messages: readonly Message[], perMessage = 12_000): string {
  const answer = messages.findLastIndex(message => message.role === "assistant");
  const question = messages.findLastIndex((message, i) => i < answer && message.role === "user");
  return JSON.stringify([question, answer].filter(i => i >= 0).map(i => {
    const message = messages[i];
    const text = textOf(message);
    if (text.length <= perMessage) return { role: message.role, content: text };
    const head = Math.floor(perMessage / 3);
    const start = text.slice(0, head).replace(/[\uD800-\uDBFF]$/, "");
    const end = text.slice(head - perMessage).replace(/^[\uDC00-\uDFFF]/, "");
    return { role: message.role, content: start + "\n[…]\n" + end };
  }));
}

/** The snapshot is bounded in JSON characters. A model's context window is in
 * tokens and also includes the system prompt, envelope and completion. */
export function fitPredictionInput(
  input: PredictionInput, systemPrompt: string, model: ModelLimits, reasoning: boolean, previous?: PredictionRequest,
): PredictionRequest | null {
  const contextWindow = model.contextWindow && model.contextWindow > 0 ? model.contextWindow : 32_768;
  const output = reasoning ? 3_072 : 1_024;
  const maxTokens = Math.min(output, model.maxTokens && model.maxTokens > 0 ? model.maxTokens : output, Math.floor(contextWindow / 4));
  // Leave room for the provider's chat template and tokenizer differences.
  const budget = Math.floor(contextWindow * 0.85) - 64 - maxTokens - estimatePromptTokens(systemPrompt);
  if (budget < 1 || maxTokens < 1) return null;
  const encode = (conversation: string) => JSON.stringify({ ...input, conversation });
  const full = encode(input.conversation);
  const tokens = estimatePromptTokens(full);
  if (!previous && tokens <= budget) return { content: full, maxTokens };

  const history = JSON.parse(input.conversation) as Message[];
  if (!previous) {
    const limit = Math.floor(input.conversation.length * budget / tokens * 0.9);
    const suffix = predictionContext(history, limit);
    if (suffix) {
      const content = encode(suffix);
      if (estimatePromptTokens(content) <= budget) return { content, maxTokens };
    }
  }

  // A gateway may enforce a smaller window than the advertised one. For the
  // one recovery attempt, omit metadata, older turns and tool results entirely.
  const priorTokens = previous && estimatePromptTokens(previous.content);
  // Dropping a few JSON fields from an already short message is not a useful retry.
  const target = priorTokens === undefined ? budget : priorTokens - Math.max(64, Math.ceil(priorTokens * 0.3));
  if (target <= 0) return null;
  for (let size = previous ? 1_024 : 12_000; size >= 32; size = Math.floor(size / 2)) {
    const conversation = predictionExcerpt(history, size);
    const content = JSON.stringify({ conversation, locale: input.locale });
    if (estimatePromptTokens(content) <= target && (!previous || content.length < previous.content.length)) {
      return { content, maxTokens };
    }
  }
  return null;
}
