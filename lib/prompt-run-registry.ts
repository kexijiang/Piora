import { APP_DISPLAY_NAME } from "./branding.ts";
import { randomUUID } from "node:crypto";
import { beginAnalyticsRun, finishAnalyticsRun } from "./analytics-telemetry.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getRuntimeAgentDataDirectory } from "./runtime-home.ts";
import type { Locale } from "./i18n/types";
import type { SessionMessageSourceKind, SessionRoomContext } from "./session-message-types";
import type { BrowserPreviewRun } from "./browser/preview-run";
import type { GeneratedTheme, ThemeReviewPhase } from "./three-wallpaper/generated/contract";

export interface ThemeReceiver {
  readonly referenceImages?: readonly import("@earendil-works/pi-ai").ImageContent[];
  visionAgentLoaded: boolean;
  phase(phase: ThemeReviewPhase): void;
  accept(theme: GeneratedTheme): void;
}

export type PromptRunFinishReason = "idle" | "error" | "abort" | "destroy" | "fork";

export interface PromptRunIdentity {
  sessionId: string;
  runId: string;
  source?: SessionMessageSourceKind;
  roomContext?: SessionRoomContext;
}

export interface PromptToolIdentity extends PromptRunIdentity {
  toolCallId: string;
}

type PromptRunCleanup = (reason: PromptRunFinishReason) => void | Promise<void>;

interface PromptRunRecord extends PromptRunIdentity {
  browserPreview?: BrowserPreviewRun;
  receiveTheme?: ThemeReceiver;
  uiLocale?: Locale;
  startedAt: number;
  cleanups: Set<PromptRunCleanup>;
}

declare global {
  var __pioraPromptRuns: Map<string, PromptRunRecord> | undefined;
  var __pioraDesktopUpdateLease: { token: string; expiresAt: number } | undefined;
}

/** Synchronous admission fence between the final idle check and desktop shutdown. */
export function acquireDesktopUpdateLease(): string | undefined {
  if (getRuns().size > 0 || (globalThis.__pioraDesktopUpdateLease?.expiresAt ?? 0) > Date.now()) return undefined;
  const token = randomUUID();
  globalThis.__pioraDesktopUpdateLease = { token, expiresAt: Date.now() + 120_000 };
  return token;
}
export function releaseDesktopUpdateLease(token: string): void {
  if (globalThis.__pioraDesktopUpdateLease?.token === token) globalThis.__pioraDesktopUpdateLease = undefined;
}

function getRuns(): Map<string, PromptRunRecord> {
  return globalThis.__pioraPromptRuns ??= new Map();
}

export function beginPromptRun(
  sessionId: string,
  context: { source?: SessionMessageSourceKind; roomContext?: SessionRoomContext; uiLocale?: Locale; receiveTheme?: ThemeReceiver } = {},
): PromptRunIdentity {
  if (existsSync(join(`${getRuntimeAgentDataDirectory()}.piora-transfer`, "pending.json"))) throw new Error(`${APP_DISPLAY_NAME} data import is ready. Restart the application before starting another task.`);
  if ((globalThis.__pioraDesktopUpdateLease?.expiresAt ?? 0) > Date.now()) {
    throw new Error(`${APP_DISPLAY_NAME} is installing an update. Retry after the application reopens.`);
  }
  if (!sessionId) throw new Error("Cannot begin a prompt run without a session id.");
  const runs = getRuns();
  if (runs.has(sessionId)) {
    throw new Error(`Session ${sessionId} already has an active prompt run.`);
  }
  const record: PromptRunRecord = {
    sessionId,
    runId: randomUUID(),
    ...(context.source ? { source: context.source } : {}),
    ...(context.roomContext ? { roomContext: context.roomContext } : {}),
    uiLocale: context.uiLocale,
    receiveTheme: context.receiveTheme,
    startedAt: Date.now(),
    cleanups: new Set(),
  };
  runs.set(sessionId, record);
  try { beginAnalyticsRun(sessionId, record.runId, record.source); } catch { /* analytics cannot block task admission */ }
  return {
    sessionId,
    runId: record.runId,
    ...(record.source ? { source: record.source } : {}),
    ...(record.roomContext ? { roomContext: record.roomContext } : {}),
  };
}

export function getActivePromptRun(sessionId: string): PromptRunIdentity | undefined {
  const record = getRuns().get(sessionId);
  return record ? {
    sessionId: record.sessionId,
    runId: record.runId,
    ...(record.source ? { source: record.source } : {}),
    ...(record.roomContext ? { roomContext: record.roomContext } : {}),
  } : undefined;
}

export function getActivePromptRunStartedAt(sessionId: string): number | undefined {
  return getRuns().get(sessionId)?.startedAt;
}

/** Shared by the SDK-loaded extension and Next, scoped to the admitted prompt. */
export function promptBrowserPreview(sessionId: string, create?: (run: PromptRunIdentity) => BrowserPreviewRun) {
  const run = getRuns().get(sessionId);
  if (!run || run.roomContext) return;
  if (!run.browserPreview && create) {
    const preview = create({ sessionId, runId: run.runId });
    run.browserPreview = preview;
    run.cleanups.add(() => preview.dispose());
  }
  return run.browserPreview;
}

/** Only an admitted /Theme operation may receive a wallpaper from its SDK handler. */
export function getThemeReceiver(sessionId: string): ThemeReceiver | undefined {
  return getRuns().get(sessionId)?.receiveTheme;
}

export function getActivePromptLocale(sessionId: string): Locale | undefined {
  return getRuns().get(sessionId)?.uiLocale;
}

export function requirePromptToolIdentity(sessionId: string, toolCallId: string): PromptToolIdentity {
  if (!toolCallId) throw new Error("Harmony tool execution is missing its tool-call identity.");
  const run = getRuns().get(sessionId);
  if (!run) {
    throw new Error(`Harmony tool execution is not attached to an active prompt run for session ${sessionId}.`);
  }
  return { sessionId, runId: run.runId, toolCallId };
}

export function registerPromptRunCleanup(
  identity: PromptRunIdentity,
  cleanup: PromptRunCleanup,
): () => void {
  const run = getRuns().get(identity.sessionId);
  if (!run || run.runId !== identity.runId) {
    throw new Error(`Prompt run ${identity.runId} is no longer active.`);
  }
  run.cleanups.add(cleanup);
  return () => { run.cleanups.delete(cleanup); };
}

export async function finishPromptRun(
  identity: PromptRunIdentity | undefined,
  reason: PromptRunFinishReason,
): Promise<void> {
  if (!identity) return;
  const runs = getRuns();
  const record = runs.get(identity.sessionId);
  if (!record || record.runId !== identity.runId) return;

  // Delete before cleanup so no late tool call can renew or acquire a lease
  // while the run is being torn down.
  runs.delete(identity.sessionId);
  try { finishAnalyticsRun(identity.runId, reason); } catch { /* preserve normal task cleanup */ }
  const failures: unknown[] = [];
  for (const cleanup of record.cleanups) {
    try {
      await cleanup(reason);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    console.error(`[pi-web] ${failures.length} prompt-run cleanup operation(s) failed for ${identity.runId}.`);
  }
}

export function resetPromptRunRegistryForTests(): void {
  getRuns().clear();
  globalThis.__pioraDesktopUpdateLease = undefined;
}
