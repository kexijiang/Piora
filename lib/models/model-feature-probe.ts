import { setTimeout as delay } from "node:timers/promises";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { MODEL_PROBE_IMAGE } from "./probe-image";

export type Feature = "image" | "tools" | "reasoning";
export type Acceptance = "accepted" | "rejected" | "unknown";
export type ProbeFeatures = Record<Feature, Acceptance>;

const featureTerms = {
  image: /\b(?:images?(?: inputs?)?|image_url|input_image|multimodal|vision)\b|(?:图片|图像)(?:输入)?/gi,
  tools: /\b(?:tool calling|tools?|function calling|functions?|function_declarations)\b|工具(?:调用)?|函数调用/gi,
  reasoning: /\b(?:reasoning(?:_effort)?|thinking(?:_config|config)?|include_thoughts)\b|推理|思考/gi,
};
const rejectedBefore = /(?:\b(?:unsupported|unknown|unrecognized|unexpected)(?: (?:field|parameter|argument))?|\b(?:does not|doesnt|cannot) (?:support|accept)|不支持)[:\s]*$/i;
const rejectedAfter = /^[:\s]*(?:(?:is|are)\s+)?(?:not (?:supported|allowed|available|permitted|implemented)|unsupported|extra inputs are not permitted|不支持)/i;

function rejection(feature: Feature, status: number | undefined, message: string): Acceptance {
  if (status !== undefined && status !== 400 && status !== 422) return "unknown";
  const text = message.slice(0, 2048).replace(/["'“”’]/g, "").replace(/\s+/g, " ").trim();
  if (status === undefined && !/\b(?:400|422)\b/.test(text)) return "unknown";
  // Reject only when the message names the feature itself. A refused image
  // format, reasoning level, or unrelated parameter isn't a capability verdict.
  if (feature === "image" && /\b(?:image_url|input_image) is only supported by certain models\b/i.test(text)) return "rejected";
  for (const match of text.matchAll(featureTerms[feature])) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    if (feature === "reasoning" && /\badaptive $/i.test(before)) continue;
    if (rejectedAfter.test(after)) return "rejected";
    if (rejectedBefore.test(before) && /^(?:$|[.,;!}\]。，]| (?:for|on|in|with|at|by)\b)/i.test(after)) return "rejected";
  }
  return "unknown";
}

// Some SDK adapters omit reasoning when the current draft declares it disabled.
// Send a small, explicit probe in the selected protocol, without changing the draft.
function reasoningPayload(api: Api, raw: unknown) {
  const body = raw as Record<string, unknown>;
  switch (api) {
    case "google-generative-ai":
      return { ...body, config: { ...(body.config as object), thinkingConfig: { includeThoughts: true } } };
    case "anthropic-messages":
      return { ...body, thinking: { type: "adaptive" } };
    case "openai-responses":
      return { ...body, reasoning: { effort: "low" } };
    case "openai-completions":
      return { ...body, reasoning_effort: "low" };
  }
}

async function probeFeature(runtime: Pick<ModelRuntime, "streamSimple">, model: Model<Api>,
  feature: Feature, client: AbortSignal): Promise<Acceptance | "authentication"> {
  const stop = new AbortController();
  const signal = AbortSignal.any([client, stop.signal, AbortSignal.timeout(8_000)]);
  const content: Context["messages"][number] = {
    role: "user", timestamp: Date.now(), content: [
      { type: "text", text: "Reply OK." },
      ...(feature === "image" ? [MODEL_PROBE_IMAGE] : []),
    ],
  };
  const context: Context = { messages: [content] };
  if (feature === "tools") {
    context.tools = [{ name: "ping", description: "Probe only.", parameters: { type: "object", properties: {} } }];
  }
  let status: number | undefined;
  let sent = false;
  try {
    // The SDK reserves 4096 context tokens. Keep the requested 16-token cap
    // independent of unknown or small context estimates in the editor.
    const stream = runtime.streamSimple({ ...model, contextWindow: 8192, input: ["text", "image"], reasoning: false }, context, {
      signal, maxTokens: 16, maxRetries: 0, timeoutMs: 8000, cacheRetention: "none", disableContinuation: true,
      onPayload: payload => {
        if (feature === "reasoning") {
          const body = reasoningPayload(model.api, payload);
          sent = body !== undefined;
          return body;
        }
        // Do not claim acceptance when an adapter silently removed the field.
        const body = JSON.stringify(payload);
        sent = body.includes(feature === "image" ? MODEL_PROBE_IMAGE.data : '"ping"');
      },
      onResponse: response => { status = response.status; },
    });
    for await (const event of stream) {
      if (status === 401) return "authentication";
      if (signal.aborted || !sent) return "unknown";
      if (event.type === "error") return rejection(feature, status, event.error.errorMessage ?? "");
      if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_start" || event.type === "done") {
        return status === undefined || (status >= 200 && status < 300) ? "accepted" : "unknown";
      }
    }
  } catch (error) {
    if (status === 401) return "authentication";
    if (sent && !signal.aborted && error instanceof Error) return rejection(feature, status, error.message);
  } finally {
    stop.abort();
  }
  return status === 401 ? "authentication" : "unknown";
}

export async function probeFeatures(runtime: Pick<ModelRuntime, "streamSimple">, model: Model<Api>, signal: AbortSignal):
  Promise<{ features: ProbeFeatures; problem?: "authentication" }> {
  const features: ProbeFeatures = { image: "unknown", tools: "unknown", reasoning: "unknown" };
  for (const feature of ["image", "tools", "reasoning"] as const) {
    if (signal.aborted) break;
    await delay(150, undefined, { signal }).catch(() => {});
    if (signal.aborted) break;
    const result = await probeFeature(runtime, model, feature, signal);
    if (result === "authentication") return { features, problem: result };
    features[feature] = result;
  }
  return { features };
}
