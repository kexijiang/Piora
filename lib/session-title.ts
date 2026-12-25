import {
  Agent,
  type AgentMessage,
  type AgentOptions,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { createTrustedModelServices } from "./model-runtime-context";
import { resolveDefaultModelPreference } from "./model-policy";
import { resolveVisibleModels, selectInitialModelScope } from "./model-scope";
import { readDefaultModel } from "./default-model-store";
import { readPendingSessionModel } from "./session-model-selection";
import { projectSkillMessage } from "./read-runtime/skill-display.mjs";
import {
  SESSION_TITLE_PROMPT,
  buildQuerySessionTitlePrompt,
  buildSessionTitleRequest,
  normalizeSessionTitlePrompt,
} from "./session-title-prompt";

const TITLE_TIMEOUT_MS = 90_000;
const MAX_TITLE_LENGTH = 80;

export interface GeneratedSessionTitle {
  title: string;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

/** Read a saved transcript and provider context without starting a session's extensions or tools. */
export async function createSavedSessionTitleAgent(
  manager: SessionManager,
  requested?: { provider: string; modelId: string },
): Promise<Agent | null> {
  const { modelRuntime, settingsManager } = await createTrustedModelServices(manager.getCwd(), "system");
  const context = manager.buildSessionContext();
  let model: Model<Api> | undefined;
  if (requested) {
    model = modelRuntime.getModel(requested.provider, requested.modelId);
  } else {
    const scope = await resolveVisibleModels(modelRuntime, settingsManager.getEnabledModels());
    const defaultModel = resolveDefaultModelPreference({
      models: scope.visible,
      explicitDefault: readDefaultModel(),
      settingsProvider: settingsManager.getDefaultProvider(),
      settingsModel: settingsManager.getDefaultModel(),
      environment: process.env,
    });
    model = selectInitialModelScope(scope, {
      requestedModel: readPendingSessionModel(manager.getSessionId()) ?? context.model ?? undefined,
      defaultModel: defaultModel ?? undefined,
    }).model ?? undefined;
  }
  if (!model) return null;
  return new Agent({
    initialState: { model, messages: context.messages },
    streamFn: modelRuntime.streamSimple.bind(modelRuntime),
  });
}

function createShadowTools(tools: AgentTool[]): AgentTool[] {
  return tools.map((tool) => ({
    ...tool,
    execute: async () => {
      throw new Error("Tools cannot be executed while generating a session title");
    },
  }));
}

function waitForAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("Session title generation was cancelled"));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("Session title generation was cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * Build a temporary Agent configuration whose provider-facing prefix matches
 * the source Agent. Tool implementations are replaced without changing their
 * names, descriptions, or schemas, so a naming run cannot mutate the project.
 */
export function buildSessionTitleAgentOptions(
  source: Agent,
  options: { model?: Model<Api> } = {},
): AgentOptions {
  const state = source.state;
  return {
    initialState: {
      systemPrompt: state.systemPrompt,
      model: options.model ?? state.model,
      // Title generation is intentionally a lightweight utility request. A
      // separately selected model should not inherit the conversation's deep
      // reasoning level and turn a short rename into a long-running task.
      thinkingLevel: "off",
      tools: createShadowTools(state.tools),
      messages: state.messages,
    },
    convertToLlm: source.convertToLlm,
    transformContext: source.transformContext,
    streamFn: source.streamFunction,
    getApiKey: source.getApiKey,
    onPayload: source.onPayload,
    onResponse: source.onResponse,
    steeringMode: source.steeringMode,
    followUpMode: source.followUpMode,
    sessionId: source.sessionId,
    thinkingBudgets: source.thinkingBudgets,
    transport: source.transport,
    maxRetryDelayMs: source.maxRetryDelayMs,
    toolExecution: source.toolExecution,
  };
}

/**
 * Build a minimal standalone Agent configuration for immediate title generation
 * from the opening user query, running in parallel with the main turn without
 * sending the full session system prompt, tool schemas, or message history.
 */
export function buildQuerySessionTitleAgentOptions(
  source: Agent,
  options: { model?: Model<Api>; instructions?: string } = {},
): AgentOptions {
  return {
    initialState: {
      systemPrompt: normalizeSessionTitlePrompt(options.instructions),
      model: options.model ?? source.state.model,
      thinkingLevel: "off",
      tools: [],
      messages: [],
    },
    convertToLlm: source.convertToLlm,
    streamFn: source.streamFunction,
    getApiKey: source.getApiKey,
    onPayload: source.onPayload,
    onResponse: source.onResponse,
    steeringMode: source.steeringMode,
    followUpMode: source.followUpMode,
    sessionId: source.sessionId ? `${source.sessionId}:title` : undefined,
    thinkingBudgets: source.thinkingBudgets,
    transport: source.transport,
    maxRetryDelayMs: source.maxRetryDelayMs,
    toolExecution: source.toolExecution,
  };
}

/**
 * A running source session usually ends in the user message currently being
 * answered. Fold the title request into a copy of that message so the title
 * request does not send two consecutive user messages to the provider.
 */
export function appendTitleRequestToTrailingUser(
  messages: AgentMessage[],
  titleRequest = SESSION_TITLE_PROMPT,
): AgentMessage[] {
  const lastMessage = messages.at(-1);
  if (!lastMessage || lastMessage.role !== "user") return messages;

  const content = typeof lastMessage.content === "string"
    ? `${lastMessage.content}\n\n${titleRequest}`
    : [...lastMessage.content, { type: "text" as const, text: titleRequest }];

  return [
    ...messages.slice(0, -1),
    { ...lastMessage, content },
  ];
}

function stripWrappingQuotes(value: string): string {
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ["`", "`"],
    ["\u201c", "\u201d"],
    ["\u300c", "\u300d"],
    ["\u300e", "\u300f"],
  ];
  for (const [start, end] of pairs) {
    if (value.startsWith(start) && value.endsWith(end) && value.length > start.length + end.length) {
      return value.slice(start.length, -end.length).trim();
    }
  }
  return value;
}

export function parseGeneratedSessionTitle(raw: string): string {
  let value = raw.trim();
  const fenced = value.match(/^```(?:json|text)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) value = fenced[1].trim();

  if (value.startsWith("{")) {
    try {
      const parsed = JSON.parse(value) as { title?: unknown };
      if (typeof parsed.title === "string") value = parsed.title.trim();
    } catch {
      // Fall back to plain-text cleanup below.
    }
  }

  value = value.split(/\r?\n/, 1)[0] ?? "";
  value = value.replace(/^(?:session\s+title|title|标题)\s*[:：-]\s*/i, "");
  value = stripWrappingQuotes(value).replace(/\s+/g, " ").trim();
  value = value.replace(/[。.!]+$/u, "").trim();

  if (!/[\p{L}\p{N}]/u.test(value)) {
    throw new Error("The model did not return a usable session title");
  }

  const characters = Array.from(value);
  if (characters.length > MAX_TITLE_LENGTH) {
    value = characters.slice(0, MAX_TITLE_LENGTH).join("").trim();
  }
  return value;
}

function getAssistantResult(agent: Agent, historyLength: number): GeneratedSessionTitle {
  const generatedMessages = agent.state.messages.slice(historyLength);
  for (let i = generatedMessages.length - 1; i >= 0; i--) {
    const message = generatedMessages[i];
    if (message.role !== "assistant") continue;
    if (message.stopReason === "error") {
      throw new Error(message.errorMessage || "The title model request failed");
    }
    const text = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (!text) continue;
    return {
      title: parseGeneratedSessionTitle(text),
      ...(message.usage ? {
        usage: {
          input: message.usage.input,
          output: message.usage.output,
          cacheRead: message.usage.cacheRead,
          cacheWrite: message.usage.cacheWrite,
          total: message.usage.totalTokens,
        },
      } : {}),
    };
  }
  throw new Error("The model did not return a session title");
}

export function sanitizeTitleMessages(messages: AgentMessage[]): AgentMessage[] {
  const sanitized: AgentMessage[] = [];
  let expectedToolResultIds: Set<string> | undefined;

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];

    if (message.role === "assistant") {
      const followingToolResultIds = new Set<string>();
      for (let resultIndex = index + 1; resultIndex < messages.length; resultIndex++) {
        const resultMessage = messages[resultIndex];
        if (resultMessage.role !== "toolResult") break;
        followingToolResultIds.add(resultMessage.toolCallId);
      }

      expectedToolResultIds = new Set<string>();
      const content = message.content.filter((block) => {
        if (block.type !== "toolCall") return true;
        if (!followingToolResultIds.has(block.id)) return false;
        expectedToolResultIds!.add(block.id);
        return true;
      });

      if (content.length > 0) {
        sanitized.push({ ...message, content });
      }
      continue;
    }

    if (message.role === "toolResult") {
      if (expectedToolResultIds?.delete(message.toolCallId)) {
        sanitized.push(message);
      }
      continue;
    }

    expectedToolResultIds = undefined;
    sanitized.push(projectSkillMessage(message));
  }

  return sanitized;
}

export async function generateSessionTitle(
  source: Pick<AgentSession, "agent">,
  request: {
    instructions?: string;
    currentTitle?: string;
    seedQuery?: string;
    model?: Model<Api>;
    signal?: AbortSignal;
  } = {},
): Promise<GeneratedSessionTitle> {
  const sourceAgent = source.agent;
  const seedQuery = request.seedQuery?.trim();
  let agentOptions: AgentOptions;
  let historyLength = 0;
  let titleRequest: string;
  let continuesFromTrailingUser = false;

  if (seedQuery) {
    agentOptions = buildQuerySessionTitleAgentOptions(sourceAgent, {
      model: request.model,
      instructions: request.instructions,
    });
    titleRequest = buildQuerySessionTitlePrompt(seedQuery, request.currentTitle);
  } else {
    await waitForAbortable(sourceAgent.waitForIdle(), request.signal);

    const sanitizedMessages = sanitizeTitleMessages(sourceAgent.state.messages);
    historyLength = sanitizedMessages.length;
    if (!sanitizedMessages.some((message) => message.role === "user")) {
      throw new Error("The session has no user messages to name");
    }

    titleRequest = buildSessionTitleRequest(request.instructions ?? SESSION_TITLE_PROMPT, request.currentTitle);
    agentOptions = buildSessionTitleAgentOptions(sourceAgent, { model: request.model });
    agentOptions.initialState!.messages = sanitizedMessages;
    continuesFromTrailingUser = sanitizedMessages.at(-1)?.role === "user";
    if (continuesFromTrailingUser) {
      agentOptions.initialState!.messages = appendTitleRequestToTrailingUser(sanitizedMessages, titleRequest);
    }
  }

  const temporaryAgent = new Agent(agentOptions);
  const runPromise = continuesFromTrailingUser
    ? temporaryAgent.continue()
    : temporaryAgent.prompt(titleRequest);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let removeAbortListener: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    if (!request.signal) return;
    const abort = () => {
      temporaryAgent.abort();
      reject(new Error("Session title generation was cancelled"));
    };
    if (request.signal.aborted) {
      abort();
      return;
    }
    request.signal.addEventListener("abort", abort, { once: true });
    removeAbortListener = () => request.signal?.removeEventListener("abort", abort);
  });

  try {
    await Promise.race([
      runPromise,
      abortPromise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          temporaryAgent.abort();
          reject(new Error("Session title generation timed out"));
        }, TITLE_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    temporaryAgent.abort();
    await runPromise.catch(() => {});
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    removeAbortListener?.();
  }

  return getAssistantResult(temporaryAgent, historyLength);
}
