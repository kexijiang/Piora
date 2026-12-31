import type {
  AgentSessionEvent,
  ModelRegistry,
  ModelRuntime,
  PromptOptions,
  AgentSession,
  SessionManager,
  SettingsManager,
  SlashCommandInfo,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { UserInputQuestion, UserInputResult } from "./user-input";
import type { Agent } from "@earendil-works/pi-agent-core";

export interface ContextUsage {
  percent: number | null;
  contextWindow: number;
  tokens: number | null;
  breakdown?: ContextUsageBreakdown;
}

export interface ContextUsageBreakdown {
  /** All fields are local estimates reconciled to the provider-reported total. */
  conversationMessages: number;
  otherRuntime: number;
  projectInstructions: number;
  systemPrompt: number;
  toolDefinitions: number;
  skills?: number;
  addendum?: number;
}

export interface ModelLike {
  id: string;
  provider: string;
  name?: string;
  contextWindow?: number;
  input?: readonly ("text" | "image")[];
}

export interface ToolInfo {
  name: string;
  description: string;
  exposure?: string;
  defaultActive?: boolean;
  defaultEnabled?: boolean;
  parameters?: unknown;
  inputSchema?: unknown;
  promptGuidelines?: readonly string[];
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export interface NavigateTreeResult {
  editorText?: string;
  cancelled: boolean;
  aborted?: boolean;
}

export interface SessionStatsInfo {
  scope?: "session";
  costStatus?: "known" | "partial" | "unknown";
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: ContextUsage;
}

interface PromptTemplateLike {
  name: string;
  description?: string;
  argumentHint?: string;
  content?: string;
  sourceInfo: SlashCommandInfo["sourceInfo"];
}

interface SkillLike {
  name: string;
  description?: string;
  sourceInfo: SlashCommandInfo["sourceInfo"];
}

interface ResourceDiagnosticLike {
  type?: string;
  message?: string;
  path?: string;
}

interface ResourceLoaderLike {
  getSkills(): { skills: SkillLike[]; diagnostics?: ResourceDiagnosticLike[] };
  getExtensions(): {
    extensions: Array<{ resolvedPath: string }>;
    errors: Array<{ path: string; error: string }>;
  };
}

interface ExtensionRunnerLike {
  hasHandlers?(eventType: string): boolean;
  getModelRegistry?(): ModelRegistry;
  emitToolCall?(event: { type: "tool_call"; toolName: string; toolCallId: string; input: unknown }): Promise<{ block?: boolean; reason?: string } | undefined>;
  getRegisteredCommands(): Array<{
    invocationName: string;
    description?: string;
    sourceInfo: SlashCommandInfo["sourceInfo"];
  }>;
  setUIContext?(uiContext?: unknown, mode?: "tui" | "rpc" | "json" | "print"): void;
  emit?(event: unknown): Promise<unknown>;
}

type DialogOptionsLike = {
  signal?: AbortSignal;
  timeout?: number;
};

type WidgetOptionsLike = {
  placement?: "aboveEditor" | "belowEditor";
};

export interface ExtensionUiContextLike {
  requestUserInput(title: string, description: string | undefined, questions: UserInputQuestion[], opts?: DialogOptionsLike): Promise<UserInputResult>;
  select(title: string, options: string[], opts?: DialogOptionsLike): Promise<string | undefined>;
  confirm(title: string, message: string, opts?: DialogOptionsLike): Promise<boolean>;
  input(title: string, placeholder?: string, opts?: DialogOptionsLike): Promise<string | undefined>;
  editor(title: string, prefill?: string, opts?: DialogOptionsLike): Promise<string | undefined>;
  notify(message: string, type?: "info" | "warning" | "error"): void;
  onTerminalInput(): () => void;
  setStatus(key: string, text: string | undefined): void;
  setWorkingMessage(message?: string): void;
  setWorkingVisible(visible: boolean): void;
  setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }): void;
  setHiddenThinkingLabel(label?: string): void;
  setWidget(key: string, content: string[] | ((...args: never[]) => unknown) | undefined, options?: WidgetOptionsLike): void;
  setFooter(factory: unknown): void;
  setHeader(factory: unknown): void;
  setTitle(title: string): void;
  custom<T = unknown>(...args: unknown[]): Promise<T>;
  pasteToEditor(text: string): void;
  setEditorText(text: string): void;
  getEditorText(): string;
  addAutocompleteProvider(): void;
  setEditorComponent(): void;
  getEditorComponent(): undefined;
  readonly theme: Theme;
  getAllThemes(): unknown[];
  getTheme(name: string): undefined;
  setTheme(theme: unknown): { success: boolean; error?: string };
  getToolsExpanded(): boolean;
  setToolsExpanded(expanded: boolean): void;
}

export interface AgentSessionLike {
  readonly sessionId: string;
  readonly systemPrompt?: string;
  readonly sessionFile: string | undefined;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly isRetrying?: boolean;
  readonly autoCompactionEnabled: boolean;
  readonly autoRetryEnabled: boolean;
  readonly model: ModelLike | undefined;
  readonly modelRuntime: ModelRuntime;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly agent: {
    prompt?: Agent["prompt"];
    continue?: Agent["continue"];
    steer?: Agent["steer"];
    followUp?: Agent["followUp"];
    peekQueuedMessages?: Agent["peekQueuedMessages"];
    clearSteeringQueue?: Agent["clearSteeringQueue"];
    clearFollowUpQueue?: Agent["clearFollowUpQueue"];
    steeringMode?: Agent["steeringMode"];
    followUpMode?: Agent["followUpMode"];
    transformContext?: Agent["transformContext"];
    maxRetryDelayMs?: number;
    state?: {
      messages?: unknown[];
      streamingMessage?: unknown;
      pendingToolCalls?: ReadonlySet<string>;
      errorMessage?: string;
      systemPrompt?: string;
      thinkingLevel?: string;
      tools?: unknown[];
    };
  };
  readonly extensionRunner: ExtensionRunnerLike;
  readonly promptTemplates: readonly PromptTemplateLike[];
  readonly resourceLoader: ResourceLoaderLike;

  readonly bindExtensions?: unknown;
  reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void>;
  /** Release the SDK session, extension runner, and event subscriptions. */
  dispose?(): void;
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
  prompt(text: string, options?: {
    expandPromptTemplates?: boolean;
    images?: Array<{ type: "image"; data: string; mimeType: string }>;
    streamingBehavior?: "steer" | "followUp";
    source?: "interactive" | "rpc" | "extension";
    preflightResult?: PromptOptions["preflightResult"];
  }): Promise<void>;
  abort(): Promise<void>;
  abortRetry?(): void;
  waitForIdle?(): Promise<void>;
  sendCustomMessage(message: { customType: string; content: string; display: boolean; details?: Record<string, unknown> }, options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" }): Promise<void>;
  executeBash(command: string, onChunk?: (chunk: string) => void, options?: { excludeFromContext?: boolean; operations?: unknown }): Promise<{ output: string; exitCode?: number; cancelled?: boolean; truncated?: boolean; fullOutputPath?: string }>;
  abortBash(): void;
  readonly isBashRunning: boolean;
  setModel(model: ModelLike): Promise<void>;
  navigateTree(targetId: string, options?: { summarize?: boolean }): Promise<NavigateTreeResult>;
  setThinkingLevel(level: string): void;
  compact(customInstructions?: string): Promise<unknown>;
  setSessionName(name: string): void;
  getSessionStats(): Omit<SessionStatsInfo, "sessionName">;
  getLastAssistantText(): string | undefined;
  setAutoCompactionEnabled(enabled: boolean): void;
  setAutoRetryEnabled(enabled: boolean): void;
  steer: AgentSession["steer"];
  followUp: AgentSession["followUp"];
  readonly pendingMessageCount: number;
  getSteeringMessages(): readonly string[];
  getFollowUpMessages(): readonly string[];
  clearQueue(): { steering: string[]; followUp: string[] };
  getAllTools(): ToolInfo[];
  getToolDefinition?(name: string): { defaultActive?: boolean } | undefined;
  getActiveToolNames(): string[];
  setActiveToolsByName(names: string[]): void;
  abortCompaction(): void;
  getContextUsage(): ContextUsage | undefined;
}
