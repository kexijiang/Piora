import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike } from "./pi-types";
import { applyConfiguredImageInput } from "./model-capabilities";
import { resolveVisibleModels } from "./model-scope";
import { omitHistoricalImages } from "./image-context";
import { isModelBoundComputerResult } from "./computer/vision-frames";
import { logRunEvent } from "./rpc/run-telemetry";
import type { ModelFallbackNotice } from "./model-change-notices";

export const MAX_MODEL_FALLBACKS = 3;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Only expose a bounded status/category, never a provider body, in model context or switch events. */
function fallbackReason(error: unknown): string | undefined {
  const text = errorText(error);
  // A gateway can wrap a non-retryable upstream response in HTTP 500.
  if (/abort|cancel|content.?filter|safety|policy|refusal|拒绝生成|已取消/i.test(text)) return;
  if (/context.{0,25}(length|window|limit|overflow)|(?:input|prompt|request|payload).{0,20}too[_ -](?:long|large)|max(?:imum)?[_ -]input[_ -]length|too many tokens|(?:maximum (?:number of )?tokens|token limit).{0,20}exceed|InferSrv\.[\d.]+\.413\b|(?:上下文|输入).{0,16}(?:过长|超限|超出|超过)/i.test(text)) return;
  if (/bad[_ -]?request|invalid.{0,20}(request|argument|input|schema|tool|parameter|json|payload|message)|unsupported.{0,20}(image|tool|parameter|input)|validation[_ -](?:error|failed)|unprocessable entity|请求参数错误/i.test(text)) return;
  // Bare numbers in usage, request IDs or model names are not status codes.
  const statuses = Array.from(text.matchAll(/(?:^\s*|\b(?:http(?:\/[\d.]+)?|status(?:[_ ]?code)?|error(?: code)?|code)["':=\s(]+)([45]\d\d)\b/gi), match => match[1]);
  if (statuses.some(status => /^(400|413|415|422)$/.test(status))) return;
  const status = statuses.find(value => /^(401|402|403|404|408|429|5\d\d)$/.test(value));
  if (status) return "HTTP " + status;
  if (/rate.?limit|too many requests|限流/i.test(text)) return "rateLimit";
  if (/quota|insufficient.{0,20}(credit|balance|fund)|credit balance|billing|额度不足|余额不足/i.test(text)) return "quota";
  if (/no api key|invalid.{0,10}api.?key|authentication|unauthorized|token.{0,10}expired/i.test(text)) return "auth";
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return "timeout";
  if (/fetch failed|network error|connection (error|reset|refused)|ECONNRESET|ECONNREFUSED/i.test(text)) return "network";
  if (/overload|service unavailable|temporarily unavailable|at capacity|insufficient capacity|model.{0,60}(not found|does not exist|unavailable|not available|not supported|decommissioned|deprecated)|no model selected|模型.{0,20}(不可用|不存在)|服务不可用/i.test(text)) return "unavailable";
}

export function isModelUnavailable(error: unknown): boolean {
  return fallbackReason(error) !== undefined;
}

const key = (model: { provider: string; id: string }) => `${model.provider}/${model.id}`;

export async function availableFallbackModels(runtime: ModelRuntime, patterns?: string[]): Promise<Model<Api>[]> {
  const scope = await resolveVisibleModels(runtime, patterns);
  // Unlike the interactive selector, an invalid explicit scope must not silently
  // authorize every model for unattended execution.
  if (scope.unresolvedScope || patterns?.some((pattern) => pattern.trim()) && scope.scopedModels.length === 0) return [];
  const authenticated = new Set((await runtime.getAvailable()).map(key));
  return scope.visible.filter((model) => authenticated.has(key(model))).map((model) => applyConfiguredImageInput(model));
}

function lastMessage(session: AgentSessionLike): unknown {
  return session.agent.state?.messages?.at(-1);
}

function assistantError(message: unknown): string | undefined {
  const value = message as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
  return value?.role === "assistant" && value.stopReason === "error"
    ? value.errorMessage || "Model request failed"
    : undefined;
}

function hasImages(messages: readonly unknown[]): boolean {
  return omitHistoricalImages(messages).some((message) => {
    const content = (message as { content?: unknown } | null)?.content;
    return Array.isArray(content) && content.some((block) => block?.type === "image");
  });
}

/** Keep recovery inside the owning PromptRun, using the SDK's normal agent loop. */
export async function runPromptWithModelFallback(options: {
  session: AgentSessionLike;
  enabled: () => boolean;
  prompt: (admitted: () => void) => Promise<void>;
  assertActive: () => void;
  images?: boolean;
  onSwitch: (notice: ModelFallbackNotice) => void;
  lastAssistant?: () => unknown;
}): Promise<void> {
  const { session, assertActive } = options;
  const attempted = new Set<string>();
  // A follow-up/steer can add a new user message inside the same prompt.
  // Remember the starting set rather than relying on the last user boundary.
  const previousDesktopResults = new Set((session.agent.state?.messages ?? []).filter(isModelBoundComputerResult));
  if (session.model) attempted.add(key(session.model));
  let admitted = false;
  let switches = 0;
  let invoke = () => options.prompt(() => { admitted = true; });
  for (;;) {
    assertActive();
    const before = lastMessage(session);
    const beforeAssistant = options.lastAssistant?.();
    const currentFailure = () => {
      const assistant = options.lastAssistant?.();
      if (assistant !== beforeAssistant) return assistantError(assistant);
      const after = lastMessage(session);
      return after !== before ? assistantError(after) : undefined;
    };
    let failure: unknown;
    try {
      await invoke();
      assertActive();
      failure = currentFailure();
      if (!failure) return;
    } catch (error) {
      assertActive();
      // A thrown tool/extension/preflight error is not proof of a failed model
      // call. Only credential/model preflight errors may retry the original prompt.
      if (currentFailure()) failure = currentFailure();
      else if (!admitted && /no api key|no model selected|authentication|invalid.{0,10}api.?key|model.{0,50}(not found|not available)/i.test(errorText(error))) failure = error;
      else throw error;
    }
    const reason = fallbackReason(failure);
    if (reason && options.enabled() && session.agent.state?.messages?.some(message =>
      isModelBoundComputerResult(message) && !previousDesktopResults.has(message))) {
      // A general fallback preference does not authorize forwarding the
      // current desktop to another model, even at the same provider.
      throw new Error(`${errorText(failure)}\n本轮涉及电脑截图或窗口信息，已暂停自动切换模型。请确认使用的模型后重试。`);
    }
    if (!options.enabled() || !reason || switches >= MAX_MODEL_FALLBACKS) {
      if (options.enabled() && switches >= MAX_MODEL_FALLBACKS) {
        logRunEvent("warn", {
          sessionId: session.sessionId,
          reason: "model_fallback_exhausted",
          model: session.model ? key(session.model) : undefined,
          errorMessage: errorText(failure),
          extra: { switches },
        });
      }
      throw new Error(errorText(failure));
    }
    logRunEvent("warn", {
      sessionId: session.sessionId,
      reason: "model_fallback_triggered",
      model: session.model ? key(session.model) : undefined,
      errorMessage: errorText(failure),
      extra: { attempt: switches + 1 },
    });
    // Re-read scope for every switch so a model disabled between attempts is
    // not selected from an earlier snapshot.
    await session.settingsManager.reload();
    const candidates = await availableFallbackModels(session.modelRuntime, session.settingsManager.getEnabledModels());
    assertActive();
    const requiresImages = options.images || hasImages(session.agent.state?.messages ?? []);
    const contextTokens = session.getContextUsage()?.tokens;
    const current = session.model;
    // Prefer the same model through another provider, then another provider to
    // escape a shared outage/quota. Preserve catalog order within each group.
    const rank = (model: Model<Api>) => model.id === current?.id ? 0 : model.provider !== current?.provider ? 1 : 2;
    candidates.sort((a, b) => rank(a) - rank(b));
    let selected: Model<Api> | undefined;
    let skippedCount = 0;
    for (const candidate of candidates) {
      if (attempted.has(key(candidate)) || (requiresImages && !candidate.input.includes("image"))) { skippedCount += 1; continue; }
      if (contextTokens && candidate.contextWindow <= contextTokens + 4_096) { skippedCount += 1; continue; }
      if (switches >= MAX_MODEL_FALLBACKS) break;
      if (!options.enabled()) throw new Error(errorText(failure));
      attempted.add(key(candidate));
      switches += 1;
      assertActive();
      try {
        await session.setModel(candidate);
        assertActive();
        selected = candidate;
        break;
      } catch (error) {
        assertActive();
        if (!isModelUnavailable(error)) throw error;
      }
    }
    if (!selected) {
      logRunEvent("warn", {
        sessionId: session.sessionId,
        reason: "model_fallback_exhausted",
        model: current ? key(current) : undefined,
        errorMessage: errorText(failure),
        extra: { candidates: candidates.length, skipped: skippedCount, switches },
      });
      throw new Error(errorText(failure));
    }
    const from = current ? key(current) : "unavailable model";
    const to = key(selected);
    logRunEvent("warn", {
      sessionId: session.sessionId,
      reason: "model_fallback_switched",
      model: to,
      extra: { from, to, attempt: switches },
    });
    assertActive();
    const details = { from, to, attempt: switches, reason };
    options.onSwitch(details);
    const notice = {
      customType: "piora-model-fallback",
      content: `Model automatically switched: ${from} → ${to}. Continue the current task using the existing conversation and tool results. Check completed actions before taking further action; do not restart the task or repeat completed operations.`,
      display: true,
      details,
    };
    if (admitted) {
      // A custom continuation avoids resubmitting the user prompt or discarding
      // tool results, and still uses SDK retry/compaction/extension settlement.
      invoke = () => {
        assertActive();
        return session.sendCustomMessage(notice, { triggerTurn: true });
      };
    } else {
      await session.sendCustomMessage(notice, { triggerTurn: false });
      assertActive();
    }
  }
}
