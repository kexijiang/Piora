import { StringDecoder } from "node:string_decoder";
import {
  createBashToolDefinition,
  createLocalBashOperations,
  createLocalPowerShellOperations,
  createPowerShellToolDefinition,
  type BashOperations,
  type ModelRuntime,
  type SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike } from "../pi-types";
import { listRooms } from "../room-store";
import { getRegistry, invalidateServicesCache } from "../rpc/registry";
import { projectKey } from "./memory";
import { directoryFile, readDirectory } from "./store";
import { existsSync } from "node:fs";
import {
  mergeProcessEnv,
  resolveEffectiveEnv,
  type EnvScope,
  type ResolvedSessionEnv,
} from "./env-store";

const ENV_TOOL_WRAPPED = Symbol.for("piora.identities.env-tool-wrapped");
const ENV_MODEL_WRAPPED = Symbol.for("piora.identities.env-model-wrapped");

function expandSecretForms(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    forms.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded.length >= 4) forms.add(encoded);
    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    if (jsonEscaped.length >= 4) forms.add(jsonEscaped);
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

export function redactTextSecrets(text: string, secrets: readonly string[]): string {
  if (!text || secrets.length === 0) return text;
  const forms = expandSecretForms(secrets);
  let output = text;
  for (const form of forms) {
    if (output.includes(form)) output = output.split(form).join("[redacted]");
  }
  return output;
}

/**
 * Streaming redactor that holds a sliding tail window so secrets split across
 * adjacent stdout/stderr chunks are still redacted before reaching temp files,
 * SSE streams, terminal registries, or model context.
 */
export function createSecretStreamRedactor(
  secrets: readonly string[],
  emit: (chunk: Buffer) => void,
): { push(chunk: Buffer): void; flush(): void } {
  const forms = expandSecretForms(secrets);
  if (forms.length === 0) {
    return { push: emit, flush: () => {} };
  }
  const maxHold = Math.max(...forms.map((form) => form.length)) - 1;
  const decoder = new StringDecoder("utf8");
  let pending = "";

  const redactAll = (input: string): string => {
    let text = input;
    for (const form of forms) {
      if (text.includes(form)) text = text.split(form).join("[redacted]");
    }
    return text;
  };

  return {
    push(chunk: Buffer) {
      pending = redactAll(pending + decoder.write(chunk));
      if (pending.length > maxHold) {
        const safeLength = pending.length - maxHold;
        const safe = pending.slice(0, safeLength);
        pending = pending.slice(safeLength);
        if (safe.length > 0) emit(Buffer.from(safe, "utf8"));
      }
    },
    flush() {
      pending = redactAll(pending + decoder.end());
      if (pending.length > 0) {
        const out = pending;
        pending = "";
        emit(Buffer.from(out, "utf8"));
      }
    },
  };
}

function redactToolResultValue<T>(value: T, secrets: readonly string[]): T {
  if (secrets.length === 0 || !value || typeof value !== "object") return value;
  const result = value as { content?: unknown[] };
  if (!Array.isArray(result.content)) return value;
  let mutated = false;
  const content = result.content.map((block) => {
    if (block && typeof block === "object" && (block as { type?: string }).type === "text") {
      const textBlock = block as { type: "text"; text: string };
      const cleaned = redactTextSecrets(textBlock.text, secrets);
      if (cleaned !== textBlock.text) {
        mutated = true;
        return { ...textBlock, text: cleaned };
      }
    }
    return block;
  });
  return mutated ? { ...value, content } : value;
}

export function resolveIdentityIdForSession(sessionId: string): string | undefined {
  if (!sessionId) return undefined;
  try {
    if (existsSync(directoryFile())) {
      const data = readDirectory();
      const direct = data.directs.find((item) => item.sessionId === sessionId);
      if (direct) return direct.identityId;
    }
  } catch {
    // Fall through to rooms / workspace-only resolution.
  }
  try {
    for (const room of listRooms()) {
      const member = room.members.find((item) => item.binding.sessionId === sessionId);
      if (member?.identity?.id) return member.identity.id;
    }
  } catch {
    // Rooms unavailable; workspace env vars still apply.
  }
  return undefined;
}

export function resolveSessionRuntimeEnv(
  sessionId: string,
  projectRoot?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): ResolvedSessionEnv {
  try {
    const identityId = resolveIdentityIdForSession(sessionId);
    return resolveEffectiveEnv({ identityId, projectRoot, baseEnv });
  } catch {
    return { overrides: {}, merged: { ...baseEnv }, secrets: [], effective: [] };
  }
}

export function createEnvAwareBashOperations(
  baseOperations: BashOperations,
  resolveEnv: () => ResolvedSessionEnv,
  platform: NodeJS.Platform = process.platform,
): BashOperations {
  return {
    async exec(command, cwd, options) {
      const resolved = resolveEnv();
      const hasOverrides = Object.keys(resolved.overrides).length > 0;
      const mergedEnv = hasOverrides
        ? mergeProcessEnv(options.env ?? process.env, resolved.overrides, platform)
        : options.env;
      const redactor = resolved.secrets.length > 0
        ? createSecretStreamRedactor(resolved.secrets, options.onData)
        : undefined;
      try {
        return await baseOperations.exec(command, cwd, {
          ...options,
          ...(mergedEnv ? { env: mergedEnv } : {}),
          onData: redactor ? (data) => redactor.push(data) : options.onData,
        });
      } catch (error) {
        if (resolved.secrets.length > 0 && error instanceof Error) {
          error.message = redactTextSecrets(error.message, resolved.secrets);
        }
        throw error;
      } finally {
        redactor?.flush();
      }
    },
  };
}

export function createUserBashEnvOperations(
  sessionId: string,
  projectRoot: string | undefined,
  settingsManager: SettingsManager,
): BashOperations | undefined {
  const snapshot = resolveSessionRuntimeEnv(sessionId, projectRoot);
  if (Object.keys(snapshot.overrides).length === 0 && snapshot.secrets.length === 0) return undefined;
  const shellPath = settingsManager.getShellPath();
  return createEnvAwareBashOperations(
    createLocalBashOperations({ shellPath }),
    () => resolveSessionRuntimeEnv(sessionId, projectRoot),
  );
}

/**
 * Patches built-in `bash` and `powershell` tool `.execute` handlers in place so
 * `sourceInfo.source === "builtin"` stays untouched (preserving shell call
 * descriptions, shell guard, and tool-review evidence).
 */
export function installSessionEnvTools(
  inner: AgentSessionLike,
  sessionId: string,
  cwd: string,
  projectRoot?: string,
): void {
  const resolveEnv = () => resolveSessionRuntimeEnv(sessionId, projectRoot);
  for (const info of inner.getAllTools()) {
    if (info.name !== "bash" && info.name !== "powershell") continue;
    if (info.sourceInfo?.source !== "builtin" || info.sourceInfo.path !== `builtin:${info.name}`) continue;
    const tool = inner.getToolDefinition?.(info.name) as {
      execute?: (...args: unknown[]) => Promise<unknown>;
      [ENV_TOOL_WRAPPED]?: boolean;
    } | undefined;
    if (!tool || typeof tool.execute !== "function" || tool[ENV_TOOL_WRAPPED]) continue;
    tool[ENV_TOOL_WRAPPED] = true;
    const originalExecute = tool.execute.bind(tool);
    const toolName = info.name;

    tool.execute = async (...args: unknown[]) => {
      const resolved = resolveEnv();
      if (Object.keys(resolved.overrides).length === 0 && resolved.secrets.length === 0) {
        return originalExecute(...args);
      }
      const delegate = toolName === "bash"
        ? createBashToolDefinition(cwd, {
          shellPath: inner.settingsManager.getShellPath(),
          commandPrefix: inner.settingsManager.getShellCommandPrefix(),
          operations: createEnvAwareBashOperations(
            createLocalBashOperations({ shellPath: inner.settingsManager.getShellPath() }),
            resolveEnv,
          ),
        })
        : createPowerShellToolDefinition(cwd, {
          operations: createEnvAwareBashOperations(
            createLocalPowerShellOperations(),
            resolveEnv,
          ),
        });
      try {
        const result = await (delegate.execute as (...params: unknown[]) => Promise<unknown>)(...args);
        return redactToolResultValue(result, resolved.secrets);
      } catch (error) {
        if (resolved.secrets.length > 0 && error instanceof Error) {
          error.message = redactTextSecrets(error.message, resolved.secrets);
        }
        throw error;
      }
    };
  }
}

/**
 * Overlays configured agent/workspace env vars into ModelRuntime auth & stream
 * options so provider env vars (e.g. ANTHROPIC_API_KEY / ANTHROPIC_BASE_URL)
 * work per-agent without mutating process.env.
 */
export function installSessionEnvModelOverlay(
  modelRuntime: ModelRuntime,
  sessionId: string,
  projectRoot?: string,
): void {
  const target = modelRuntime as ModelRuntime & { [ENV_MODEL_WRAPPED]?: boolean };
  if (target[ENV_MODEL_WRAPPED]) return;
  target[ENV_MODEL_WRAPPED] = true;

  const withEnvOverlay = <T extends { env?: Record<string, string> } | undefined>(options: T): T => {
    const resolved = resolveSessionRuntimeEnv(sessionId, projectRoot);
    if (Object.keys(resolved.overrides).length === 0) return options;
    return {
      ...(options ?? {}),
      env: { ...resolved.overrides, ...(options?.env ?? {}) },
    } as T;
  };

  const originalGetAuth = modelRuntime.getAuth.bind(modelRuntime) as (
    providerOrModel: unknown,
    overrides?: { env?: Record<string, string> },
  ) => ReturnType<ModelRuntime["getAuth"]>;
  (modelRuntime as unknown as Record<string, unknown>).getAuth = (
    providerOrModel: unknown,
    overrides?: { env?: Record<string, string> },
  ) => originalGetAuth(providerOrModel, withEnvOverlay(overrides));

  for (const method of ["streamSimple", "stream", "completeSimple", "complete"] as const) {
    const original = modelRuntime[method]?.bind(modelRuntime);
    if (typeof original !== "function") continue;
    (modelRuntime as unknown as Record<string, unknown>)[method] = (
      model: unknown,
      context: unknown,
      options?: { env?: Record<string, string> },
    ) => (original as (m: unknown, c: unknown, o?: unknown) => unknown)(model, context, withEnvOverlay(options));
  }
}

export interface AffectedSessionsSummary {
  total: number;
  idle: number;
  busy: number;
  idleSessionIds: string[];
  busySessionIds: string[];
}

export function inspectAffectedEnvSessions(scope: EnvScope, target: string): AffectedSessionsSummary {
  const registry = getRegistry();
  const normalizedWorkspace = scope === "workspace" ? projectKey(target) : "";
  const idleSessionIds: string[] = [];
  const busySessionIds: string[] = [];

  for (const [sessionId, wrapper] of registry.entries()) {
    if (!wrapper.isAlive()) continue;
    const matches = scope === "identity"
      ? resolveIdentityIdForSession(sessionId) === target
      : Boolean(normalizedWorkspace && projectKey(wrapper.projectRoot) === normalizedWorkspace);
    if (!matches) continue;
    if (wrapper.isRunning()) busySessionIds.push(sessionId);
    else idleSessionIds.push(sessionId);
  }

  return {
    total: idleSessionIds.length + busySessionIds.length,
    idle: idleSessionIds.length,
    busy: busySessionIds.length,
    idleSessionIds,
    busySessionIds,
  };
}

export function applyEnvChangesToLiveSessions(
  scope: EnvScope,
  target: string,
): { restartedCount: number; busyCount: number; busySessionIds: string[] } {
  invalidateServicesCache();
  const registry = getRegistry();
  const affected = inspectAffectedEnvSessions(scope, target);
  let restartedCount = 0;
  for (const sessionId of affected.idleSessionIds) {
    const wrapper = registry.get(sessionId);
    if (wrapper?.isAlive() && !wrapper.isRunning()) {
      wrapper.destroy();
      restartedCount += 1;
    }
  }
  return {
    restartedCount,
    busyCount: affected.busy,
    busySessionIds: affected.busySessionIds,
  };
}
