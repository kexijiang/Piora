import { setTimeout as delay } from "node:timers/promises";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export type Feature = "image" | "tools" | "reasoning";
export type Acceptance = "accepted" | "rejected" | "unknown";
export type ProbeFeatures = Record<Feature, Acceptance>;

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const featureTerms = {
  image: /\b(images?|image_url|input_image|multimodal|vision|image input)\b/i,
  tools: /\b(tools?|tool_choice|function(?:s| calling)?|function_declarations)\b/i,
  reasoning: /\b(reasoning(?:_effort)?|thinking(?:_config|config)?|include_thoughts|adaptive)\b/i,
};
const unavailable = /(?:not (?:a )?(?:supported|allowed|available|permitted)|does(?:n't| not) (?:support|accept)|unsupported|unknown (?:field|parameter|argument)|unrecognized|not implemented|extra inputs are not permitted|不支持)/i;

function rejection(feature: Feature, status: number | undefined, message: string): Acceptance {
  if (status !== undefined && status !== 400 && status !== 422) return "unknown";
  const text = message.slice(0, 2048);
  if (status === undefined && !/\b(?:400|422)\b/.test(text)) return "unknown";
  return featureTerms[feature].test(text) && unavailable.test(text) ? "rejected" : "unknown";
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
  feature: Feature, client: AbortSignal): Promise<Acceptance> {
  const stop = new AbortController();
  const signal = AbortSignal.any([client, stop.signal, AbortSignal.timeout(8_000)]);
  const content: Context["messages"][number] = {
    role: "user", timestamp: Date.now(), content: [
      { type: "text", text: "Reply OK." },
      ...(feature === "image" ? [{ type: "image" as const, mimeType: "image/png", data: PNG }] : []),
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
        sent = body.includes(feature === "image" ? PNG : '"ping"');
      },
      onResponse: response => { status = response.status; },
    });
    for await (const event of stream) {
      if (signal.aborted || !sent) return "unknown";
      if (event.type === "error") return rejection(feature, status, event.error.errorMessage ?? "");
      if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_start" || event.type === "done") {
        return status === undefined || (status >= 200 && status < 300) ? "accepted" : "unknown";
      }
    }
  } catch (error) {
    if (sent && !signal.aborted && error instanceof Error) return rejection(feature, status, error.message);
  } finally {
    stop.abort();
  }
  return "unknown";
}

export async function probeFeatures(runtime: Pick<ModelRuntime, "streamSimple">, model: Model<Api>, signal: AbortSignal) {
  const features: ProbeFeatures = { image: "unknown", tools: "unknown", reasoning: "unknown" };
  for (const feature of ["image", "tools", "reasoning"] as const) {
    if (signal.aborted) break;
    await delay(150, undefined, { signal }).catch(() => {});
    if (signal.aborted) break;
    features[feature] = await probeFeature(runtime, model, feature, signal);
  }
  return features;
}
