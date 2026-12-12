import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelLimitField } from "../model-limits";
import { probeFeatures, type ProbeFeatures } from "./model-feature-probe";

const MAX_PROBE_OUTPUT = 1_048_576;
const PROBE_TIMEOUT_MS = 12_000;
type Limits = Partial<Record<ModelLimitField, number>>;
type Problem = "unsupported" | "authentication" | "timeout" | "network" | "unknown";

export function readModelProbeLimits(message: string): Limits {
  // A truncated suffix (e.g. "8" cut from "8K") must not look like the end
  // of a valid count. Only accept whole numbers, with optional thousands groups.
  const text = message.length > 8_192 ? message.slice(0, 8_192) + "…" : message;
  function read(pattern: RegExp): number | undefined {
    const prefix = pattern.exec(text);
    if (!prefix) return undefined;
    const tail = text.slice(prefix.index + prefix[0].length);
    const count = /^(?:\d{1,3}(?:,\d{3})+|\d+)/.exec(tail)?.[0];
    if (!count) return undefined;
    // Bare limits are common in SDK errors. Require a delimiter or an
    // explicit token unit so a decimal or a character count cannot slip in.
    const suffix = tail.slice(count.length).trimStart();
    if (suffix && !/^tokens?\b/i.test(suffix) && !/^[.,;:]?(?:["'}\])]|$)|^[.,;:]\s/.test(suffix)) return undefined;
    const value = Number(count.replaceAll(",", ""));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  const contextWindow = read(/\b(?:maximum context length|context window(?: size)?|context length limit)\s*(?:(?:is|of|[:=])\s*)?(?=\d)/i);
  const maxTokens = read(/\b(?:maximum output(?: length)?|(?:output|completion) (?:token )?limit)\s*(?:(?:is|of|[:=])\s*)?(?=\d)/i)
    ?? read(/\b(?:max_tokens|max_completion_tokens|max_output_tokens)\b["']?\s*(?:must be less than or equal to|must be at most|cannot exceed|must not exceed|<=|maximum(?: is)?)\s*(?=\d)/i);
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined || (contextWindow !== undefined && maxTokens > contextWindow) ? {} : { maxTokens }),
  };
}

export function supportsModelLimitProbe(api: string): boolean {
  return ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"].includes(api);
}

interface Attempt {
  limits: Limits;
  problem?: Problem;
}

async function attempt(
  runtime: Pick<ModelRuntime, "streamSimple">,
  model: Model<Api>,
  maxTokens: number,
  signal: AbortSignal,
): Promise<Attempt> {
  const stop = new AbortController();
  let status: number | undefined;
  const combined = AbortSignal.any([stop.signal, signal]);
  const attemptModel = { ...model, contextWindow: MAX_PROBE_OUTPUT * 2, maxTokens: MAX_PROBE_OUTPUT };
  let errorText = "";
  try {
    const stream = runtime.streamSimple(attemptModel, {
      messages: [{ role: "user", content: "Reply with OK only.", timestamp: Date.now() }],
    }, {
      maxTokens,
      signal: combined,
      timeoutMs: PROBE_TIMEOUT_MS,
      maxRetries: 0,
      cacheRetention: "none",
      disableContinuation: true,
      onResponse: response => { status = response.status; },
    });
    for await (const event of stream) {
      if (event.type === "error") errorText = event.error.errorMessage ?? "";
      if (event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_start") {
        stop.abort();
        return { limits: {}, problem: "unknown" };
      }
    }
  } catch (error) {
    errorText = error instanceof Error ? error.message : "";
  } finally {
    stop.abort();
  }
  if (signal.aborted || /timed?\s*out|timeout/i.test(errorText)) return { limits: {}, problem: "timeout" };
  if (status === 401 || status === 403 || /(?:missing|invalid|no) (?:api key|credential)/i.test(errorText)) {
    return { limits: {}, problem: "authentication" };
  }
  const limits = status === undefined || status === 400 || status === 413 || status === 422
    ? readModelProbeLimits(errorText) : {};
  if (limits.contextWindow !== undefined || limits.maxTokens !== undefined) return { limits };
  if (status === 404 || status === 405 || status === 501) return { limits, problem: "unsupported" };
  if (status === undefined && /fetch failed|network|disconnect|connection|socket/i.test(errorText)) return { limits, problem: "network" };
  return { limits, problem: "unknown" };
}

export async function probeModelLimits(
  runtime: Pick<ModelRuntime, "streamSimple">,
  model: Model<Api>,
  clientSignal: AbortSignal,
  includeFeatures = false,
): Promise<Attempt & { features?: ProbeFeatures }> {
  if (!supportsModelLimitProbe(model.api)) return { limits: {}, problem: "unsupported" };
  const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
  const first = await attempt(runtime, model, MAX_PROBE_OUTPUT, signal);
  // The combined check has a four-request budget. Only the dedicated limits
  // check retries the output cap when the server reports just context length.
  if (includeFeatures) {
    if (first.problem === "authentication" || clientSignal.aborted) return first;
    return { ...first, features: await probeFeatures(runtime, model, clientSignal) };
  }
  const context = first.limits.contextWindow;
  // A gateway that rejected the context size may report its independent output limit
  // on the next request. Leave room for the tiny prompt and the provider's framing.
  if (first.limits.maxTokens !== undefined || !context || context <= 512 || signal.aborted) return first;
  const second = await attempt(runtime, model, Math.min(MAX_PROBE_OUTPUT - 1, context - 256), signal);
  const output = second.limits.maxTokens;
  return { limits: { contextWindow: context, ...(output !== undefined && output <= context ? { maxTokens: output } : {}) } };
}
