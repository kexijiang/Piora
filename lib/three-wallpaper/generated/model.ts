import type { UserMessage } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { GENERATED_THEME_MAX_BYTES } from "./contract.ts";

export type ThemeModel = NonNullable<ExtensionCommandContext["model"]>;
export type ThemeContext = Pick<ExtensionCommandContext, "model" | "modelRegistry" | "sessionManager">;

export class DraftInterrupted extends Error {
  constructor(readonly reason: "length" | "timeout", readonly text: string) {
    super(reason);
  }
}

function timedOut(message = "", status?: number): boolean {
  if (status && status >= 400) return status === 408 || status === 504;
  const summary = message.slice(0, 2048);
  return !/\b(?:401|403|429)\b|quota|rate limit|authentication|unauthorized/i.test(summary)
    && /\b(?:timed? ?out|ETIMEDOUT|TimeoutError)\b|请求超时/i.test(summary);
}

// Some providers stop producing events on abort without ever settling result().
// Release the command promptly even then. Late completions have no receiver.
export function waitForOutput<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

// DeepSeek's Chat Completions endpoint defaults to thinking on. For a custom
// model with no reasoning metadata Pi omits the switch, which can spend the
// entire wallpaper budget without emitting any JavaScript. Scope the default
// to this request and keep explicit provider choices intact.
function themePayload(model: ThemeModel) {
  if (model.api !== "openai-completions" || model.thinkingLevelMap?.off === null
    || !/^https:\/\/api\.deepseek\.com(?::443)?(?:\/|$)/i.test(model.baseUrl)) return undefined;
  return (payload: unknown) => {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)
      || "thinking" in payload || "reasoning_effort" in payload) return undefined;
    return { ...payload, thinking: { type: "disabled" } };
  };
}

export class ImageInputRejected extends Error {}

// A genuine unsupported-input response may use the enabled visual agent.
// A timeout, auth failure, bad image format or rate limit must never reroute data.
function rejectsImages(message = "", status?: number): boolean {
  if (status !== undefined && status >= 300 && status !== 400 && status !== 422) return false;
  const text = message.slice(0, 2048).replace(/[`"'“”]/g, "").replace(/\s+/g, " ").trim();
  if (/\b(?:4(?!00|22)\d\d|5\d\d)\b|rate limit|quota|authentication|unauthorized|timed? ?out/i.test(text)) return false;
  if (/\b(?:mime|base64|image type|format|size|resolution|dimensions?|width|height|encoding|bytes?)\b/i.test(text)) return false;
  if (/unknown variant (?:image_url|input_image).{0,60}expected (?:one of )?text\b/i.test(text)) return true;
  const rejection = /\b(?:does not support|cannot accept|unsupported) (?:images|image inputs?|image_url|input_image|vision)\b/i.exec(text)
    ?? /\b(?:image_url|input_image|image inputs?|images?) (?:is |are )?(?:not supported|unsupported|only supported by certain models)\b/i.exec(text)
    ?? /不支持(?:图片|图像)输入/.exec(text);
  if (!rejection) return false;
  const suffix = text.slice(rejection.index + rejection[0].length);
  return /^(?:$|[.,;!}\]。，；！]| (?:for|by|on|in) (?:this |the )?models?\b)/i.test(suffix);
}

export async function requestThemeModel(
  registry: ThemeContext["modelRegistry"], model: ThemeModel,
  systemPrompt: string, content: UserMessage["content"], signal: AbortSignal, zh: boolean,
  options: { review?: boolean; draft?: { timeoutMs: number; maxTokens: number } } = {},
): Promise<string> {
  const { review, draft } = options;
  const hasImages = Array.isArray(content) && content.some(block => block.type === "image");
  const unsupported = () => new Error(zh ? "当前模型不支持图片输入，请切换到支持图片的模型或移除参考图。" : "This model does not support image input. Choose an image model or remove the reference.");
  if (!review && hasImages && !model.input?.includes("image")) throw unsupported();
  const timeoutMs = draft?.timeoutMs ?? (review ? 60_000 : 150_000);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([signal, timeout]);
  combined.throwIfAborted();
  let status: number | undefined;
  let partial = "";
  let finished = false;
  try {
    const stream = registry.streamSimple(model, {
      systemPrompt, messages: [{ role: "user", content, timestamp: Date.now() }],
    }, {
      signal: combined, timeoutMs, maxRetries: 0, cacheRetention: "none",
      maxTokens: Math.min(draft?.maxTokens ?? (review ? 2_048 : 12_288), model.maxTokens || 12_288),
      onPayload: themePayload(model),
      onResponse: response => { status = response.status; },
    });
    // result() may never settle on a deadline. Keep only visible text, never
    // thinking or tool events. Some registry adapters only implement result().
    if (draft && typeof stream[Symbol.asyncIterator] === "function") {
      const collect = async () => {
        for await (const event of stream) {
          if (combined.aborted || finished) break;
          if (event.type !== "text_delta") continue;
          if (partial.length + event.delta.length > GENERATED_THEME_MAX_BYTES) {
            partial = "";
            break;
          }
          partial += event.delta;
        }
      };
      void collect().catch(() => { /* result() owns provider errors. */ });
    }
    const response = await waitForOutput(stream.result(), combined);
    combined.throwIfAborted();
    const text = response.content?.flatMap(p => p.type === "text" ? [p.text] : []).join("\n") ?? "";
    if (response.stopReason === "length") {
      if (draft) throw new DraftInterrupted("length", text || partial);
      throw new Error(zh ? "模型输出被截断。" : "The output was truncated.");
    }
    if (draft && response.stopReason === "error" && timedOut(response.errorMessage, status)) {
      throw new DraftInterrupted("timeout", text || partial);
    }
    if (response.stopReason !== "stop") {
      if (hasImages && response.stopReason === "error" && rejectsImages(response.errorMessage, status)) throw review ? new ImageInputRejected() : unsupported();
      throw new Error(zh ? "模型未能完成主题，请检查模型配置后重试。" : "The model could not finish the theme. Check the selected model and retry.");
    }
    return text;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DraftInterrupted) throw error;
    if (draft && (timeout.aborted || (error instanceof Error && error.name !== "AbortError"
      && timedOut(error.name + " " + error.message, status)))) {
      throw new DraftInterrupted("timeout", partial);
    }
    if (timeout.aborted) throw new Error(zh ? "生成主题超时，请重试。" : "Theme generation timed out. Please retry.");
    if (hasImages && error instanceof Error && rejectsImages(error.message, status)) throw review ? new ImageInputRejected() : unsupported();
    throw error;
  } finally {
    finished = true;
  }
}
