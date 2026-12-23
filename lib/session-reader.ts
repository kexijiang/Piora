import {
  SessionManager,
  buildContextEntries as piBuildContextEntries,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import { closeSync, openSync, readSync } from "node:fs";
import { join, normalize as normalizePath } from "node:path";
import type { AgentMessage, SessionEntry, SessionHeader, SessionInfo, SessionContext } from "./types";
import { collectModelChangeNotices } from "./model-change-notices";
import type { SessionEntry as PiSessionEntry } from "@earendil-works/pi-coding-agent";
import { SessionCatalogIndex, type SessionCatalogEntry } from "./session-catalog-index";
import { normalizeToolCalls } from "./normalize";
import { sessionPathKey } from "./session-path";
import { historyPath } from "./session-history";
import { isDeletedUserMessage } from "./session-message-delete";
import { resolveProject, type ProjectInfo } from "./worktree";
import { getPromptMaterialDisplayMetadata, restorePromptMaterialDisplayPreview } from "./prompt-materials";
import { isProjectlessChatCwd } from "./projectless-chat-path";
import { getProjectlessChatWorkspace } from "./projectless-chat-server";
import { SIDE_BOUNDARY_CUSTOM_TYPE } from "./side-chat/policy";
import { WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE } from "./workflow/goal-continuation";
import { resolveSideChatPath } from "./side-chat/store";
import { isSubagentTool, projectSubagentMessageDetails } from "./subagent-types";

export { getAgentDir };

async function loadAllSessions(): Promise<SessionInfo[]> {
  const index = globalThis.__pioraSessionCatalogIndex ??= new SessionCatalogIndex();
  return projectCatalog(await index.list(join(getAgentDir(), "sessions")));
}

export async function readSidebarCatalogSnapshot(): Promise<SessionInfo[] | null> {
  const cached = globalThis.__piSessionListCache;
  if (cached && Date.now() - cached.ts < SESSION_LIST_CACHE_TTL_MS) return null;
  const index = globalThis.__pioraSessionCatalogIndex ??= new SessionCatalogIndex();
  const stored = await index.readStored(join(getAgentDir(), "sessions"));
  return stored ? projectCatalog(stored) : null;
}

async function projectCatalog(piSessions: SessionCatalogEntry[]): Promise<SessionInfo[]> {
  const pathToId = new Map<string, string>();
  for (const s of piSessions) pathToId.set(sessionPathKey(s.path), s.id);

  // Resolve each unique cwd to its project root (main repo shared by all
  // worktrees). resolveProject caches per-cwd, so this is cheap after warmup.
  const uniqueCwds = [...new Set(piSessions.map((s) => s.cwd).filter((cwd) => cwd && !isProjectlessChatCwd(cwd)))];
  const projectByCwd = new Map<string, ProjectInfo>();
  await Promise.all(uniqueCwds.map(async (cwd) => {
    projectByCwd.set(cwd, await resolveProject(cwd));
  }));

  return piSessions.map((s) => {
    const projectless = isProjectlessChatCwd(s.cwd);
    const cwd = projectless ? getProjectlessChatWorkspace() : s.cwd;
    const project = !projectless && s.cwd ? projectByCwd.get(s.cwd) : undefined;
    return {
      path: s.path,
      id: s.id,
      cwd,
      name: s.name,
      created: s.created instanceof Date ? s.created.toISOString() : String(s.created),
      modified: s.modified instanceof Date ? s.modified.toISOString() : String(s.modified),
      messageCount: s.messageCount,
      firstMessage: s.firstMessage ? restorePromptMaterialDisplayPreview(s.firstMessage, 240) : "",
      parentSessionId: s.parentSessionPath ? pathToId.get(sessionPathKey(s.parentSessionPath)) : undefined,
      ...(!projectless ? { projectRoot: project?.projectRoot ?? s.cwd } : {}),
      ...(projectless ? { projectless: true } : {}),
      ...(project?.isWorktree && project.branch ? { worktreeBranch: project.branch } : {}),
      ...(project?.isTopLevel && !project.isWorktree && project.branch ? { mainBranch: project.branch } : {}),
    };
  });
}

export async function listAllSessions(): Promise<SessionInfo[]> {
  const generation = globalThis.__piSessionListGeneration ?? 0;

  // Return cached result if still fresh (avoids re-scanning session files
  // and re-spawning git processes on every page load).
  if (globalThis.__piSessionListCache && Date.now() - globalThis.__piSessionListCache.ts < SESSION_LIST_CACHE_TTL_MS) {
    return globalThis.__piSessionListCache.data;
  }

  // Coalescing dedup: concurrent callers share the same in-flight promise
  // only while it belongs to the current cache generation.
  if (globalThis.__piSessionListPromise && globalThis.__piSessionListPromiseGeneration === generation) {
    return globalThis.__piSessionListPromise;
  }

  const loadPromise = loadAllSessions().then((data) => {
    // An invalidation may happen while the scan is in flight. Do not let that
    // older result repopulate the cache after a session mutation.
    if ((globalThis.__piSessionListGeneration ?? 0) !== generation) return listAllSessions();
    for (const session of data) cacheSessionPath(session.id, session.path);
    globalThis.__piSessionListCache = { data, ts: Date.now() };
    return data;
  });
  const trackedPromise = loadPromise.finally(() => {
    if (globalThis.__piSessionListPromise === trackedPromise) {
      globalThis.__piSessionListPromise = undefined;
      globalThis.__piSessionListPromiseGeneration = undefined;
    }
  });

  globalThis.__piSessionListPromise = trackedPromise;
  globalThis.__piSessionListPromiseGeneration = generation;
  return trackedPromise;
}

// ============================================================================
// Session path caches, stored in globalThis for hot-reload safety.
// ============================================================================
declare global {
  var __pioraSessionCatalogIndex: SessionCatalogIndex | undefined;
  var __piSessionPathCache: Map<string, string> | undefined;
  var __piPathToSessionIdCache: Map<string, string> | undefined;
  var __piSessionListPromise: Promise<SessionInfo[]> | undefined;
  var __piSessionListPromiseGeneration: number | undefined;
  var __piSessionListGeneration: number | undefined;
  var __piSessionListCache: { data: SessionInfo[]; ts: number } | undefined;
}

const SESSION_LIST_CACHE_TTL_MS = 30_000;

export function invalidateSessionListCache(): void {
  globalThis.__piSessionListGeneration = (globalThis.__piSessionListGeneration ?? 0) + 1;
  globalThis.__piSessionListCache = undefined;
}

function getPathCache(): Map<string, string> {
  if (!globalThis.__piSessionPathCache) globalThis.__piSessionPathCache = new Map();
  return globalThis.__piSessionPathCache;
}

function getPathToIdCache(): Map<string, string> {
  if (!globalThis.__piPathToSessionIdCache) globalThis.__piPathToSessionIdCache = new Map();
  return globalThis.__piPathToSessionIdCache;
}

export async function resolveSessionPath(sessionId: string): Promise<string | null> {
  const cached = getPathCache().get(sessionId);
  if (cached) return cached;

  // A click on the sidebar snapshot can resolve a verified header while the catalog scan runs.
  const index = globalThis.__pioraSessionCatalogIndex ??= new SessionCatalogIndex();
  const hint = index.storedPath(sessionId);
  if (hint) {
    try { if (readSessionHeader(hint)?.id === sessionId) return hint; }
    catch { /* The file may have moved since the last catalog scan. */ }
  }
  const piSessions = await index.list(join(getAgentDir(), "sessions"));
  for (const session of piSessions) cacheSessionPath(session.id, session.path);
  const resolved = getPathCache().get(sessionId);
  if (resolved) return resolved;

  const sideChatPath = resolveSideChatPath(sessionId);
  if (sideChatPath) {
    cacheSessionPath(sessionId, sideChatPath);
    return sideChatPath;
  }
  return null;
}

export async function resolveSessionIdByPath(filePath: string): Promise<string | undefined> {
  const pathKey = sessionPathKey(filePath);
  const cached = getPathToIdCache().get(pathKey);
  if (cached) return cached;

  await listAllSessions();
  return getPathToIdCache().get(pathKey);
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  const normalizedPath = normalizePath(filePath);
  const pathKey = sessionPathKey(normalizedPath);
  const pathCache = getPathCache();
  const reverseCache = getPathToIdCache();
  const previousPath = pathCache.get(sessionId);
  const previousPathKey = previousPath ? sessionPathKey(previousPath) : undefined;
  const previousSessionId = reverseCache.get(pathKey);
  const previousOwnerPath = previousSessionId ? pathCache.get(previousSessionId) : undefined;
  if (previousPathKey && previousPathKey !== pathKey && reverseCache.get(previousPathKey) === sessionId) {
    reverseCache.delete(previousPathKey);
  }
  if (
    previousSessionId &&
    previousSessionId !== sessionId &&
    previousOwnerPath &&
    sessionPathKey(previousOwnerPath) === pathKey
  ) {
    pathCache.delete(previousSessionId);
  }
  pathCache.set(sessionId, normalizedPath);
  reverseCache.set(pathKey, sessionId);
}

export function invalidateSessionPathCache(sessionId: string): void {
  const pathCache = getPathCache();
  const reverseCache = getPathToIdCache();
  const filePath = pathCache.get(sessionId);
  pathCache.delete(sessionId);
  const pathKey = filePath ? sessionPathKey(filePath) : undefined;
  if (pathKey && reverseCache.get(pathKey) === sessionId) {
    reverseCache.delete(pathKey);
  }
}

export function readSessionHeader(filePath: string): SessionHeader | null {
  const fd = openSync(filePath, "r");
  try {
    const chunks: Buffer[] = [];
    const maxHeaderBytes = 64 * 1024;
    let position = 0;
    let foundNewline = false;

    while (position < maxHeaderBytes && !foundNewline) {
      const buffer = Buffer.allocUnsafe(Math.min(4096, maxHeaderBytes - position));
      const bytesRead = readSync(fd, buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      const data = buffer.subarray(0, bytesRead);
      const newlineIndex = data.indexOf(0x0a);
      chunks.push(newlineIndex === -1 ? data : data.subarray(0, newlineIndex));
      position += bytesRead;
      foundNewline = newlineIndex !== -1;
    }

    if (!foundNewline && position >= maxHeaderBytes) return null;
    const firstLine = Buffer.concat(chunks).toString("utf8").trimEnd();
    if (!firstLine) return null;
    try {
      const header = JSON.parse(firstLine) as SessionHeader;
      return header.type === "session" ? header : null;
    } catch {
      return null;
    }
  } finally {
    closeSync(fd);
  }
}

export function getSessionEntries(filePath: string): SessionEntry[] {
  const entries = SessionManager.open(filePath).getEntries();
  return entries as unknown as SessionEntry[];
}

function resolveActiveSessionSettings(
  entries: SessionEntry[],
  leafId: string | null | undefined,
  byId: Map<string, SessionEntry>,
): Pick<SessionContext, "thinkingLevel" | "model"> {
  if (leafId === null) return { thinkingLevel: "off", model: null };

  let current = leafId ? byId.get(leafId) : undefined;
  current ??= entries.at(-1);

  let thinkingLevel: string | undefined;
  let model: SessionContext["model"] | undefined;
  while (current && (thinkingLevel === undefined || model === undefined)) {
    if (thinkingLevel === undefined && current.type === "thinking_level_change") {
      thinkingLevel = current.thinkingLevel;
    }
    if (model === undefined) {
      if (current.type === "model_change") {
        model = { provider: current.provider, modelId: current.modelId };
      } else if (current.type === "message" && current.message.role === "assistant") {
        model = { provider: current.message.provider, modelId: current.message.model };
      }
    }
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }

  return {
    thinkingLevel: thinkingLevel ?? "off",
    model: model ?? null,
  };
}

export function buildSessionContext(
  entries: SessionEntry[],
  leafId?: string | null,
  options: { deferThinking?: boolean; deferToolResultImages?: boolean; includeCompactedMessages?: boolean } = {},
): SessionContext {
  const byId = new Map<string, SessionEntry>();
  for (const e of entries) byId.set(e.id, e);

  const piEntries = entries as unknown as PiSessionEntry[];
  // The SDK context helper traverses the active path once for settings and a
  // second time for compaction-aware entries. We already need those entries to
  // keep UI entry IDs aligned, so resolve the two scalar settings directly and
  // avoid constructing the SDK message context only to discard its messages.
  const settings = resolveActiveSessionSettings(entries, leafId, byId);

  const rawContextEntries = options.includeCompactedMessages
    ? historyPath(entries, leafId === undefined ? entries.at(-1)?.id ?? null : leafId)
    : piBuildContextEntries(piEntries, leafId, byId as unknown as Map<string, PiSessionEntry>);

  let boundaryIndex = -1;
  for (let i = rawContextEntries.length - 1; i >= 0; i--) {
    const candidate = rawContextEntries[i] as { type?: unknown; customType?: unknown };
    if (candidate.type === "custom_message" && candidate.customType === SIDE_BOUNDARY_CUSTOM_TYPE) {
      boundaryIndex = i;
      break;
    }
  }
  const contextEntries = boundaryIndex >= 0 ? rawContextEntries.slice(boundaryIndex + 1) : rawContextEntries;

  // Convert entries and their IDs together to keep fork and navigation targets aligned.
  const messages: AgentMessage[] = [];
  const entryIds: string[] = [];
  let followsDeletedPrompt = false;
  for (const entry of contextEntries) {
    if (isDeletedUserMessage(entry)) {
      followsDeletedPrompt = true;
      continue;
    }
    const localEntry = entry as unknown as SessionEntry;
    const m = entryToUiMessage(localEntry, options);
    if (m) {
      messages.push(followsDeletedPrompt && m.role !== "user" ? { ...m, followsDeletedPrompt } : m);
      entryIds.push(localEntry.id);
      followsDeletedPrompt = false;
    }
  }

  return {
    messages,
    entryIds,
    modelChanges: collectModelChangeNotices(entries, leafId, entryIds),
    thinkingLevel: settings.thinkingLevel,
    model: settings.model,
  };
}

function parseEntryTimestamp(timestamp: string): number | undefined {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64ImageInfo(block: unknown): { bytes: number; mime?: string } | null {
  if (!isRecord(block) || block.type !== "image") return null;

  let data: string | undefined;
  let mime: string | undefined;
  if (typeof block.data === "string") {
    data = block.data;
    mime = typeof block.mimeType === "string" ? block.mimeType : undefined;
  } else if (isRecord(block.source) && block.source.type === "base64" && typeof block.source.data === "string") {
    data = block.source.data;
    mime = typeof block.source.media_type === "string" ? block.source.media_type : undefined;
  }
  if (!data) return null;

  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return { bytes: Math.max(0, Math.floor(data.length * 3 / 4) - padding), mime };
}

function omitToolResultBase64Images(message: AgentMessage): AgentMessage {
  if (message.role !== "toolResult") return message;

  let omitted = 0;
  let bytes = 0;
  const mimes = new Set<string>();
  const content = message.content.filter((block) => {
    const image = base64ImageInfo(block);
    if (!image) return true;
    omitted += 1;
    bytes += image.bytes;
    if (image.mime) mimes.add(image.mime);
    return false;
  });
  if (omitted === 0) return message;

  const mimeText = mimes.size > 0 ? `: ${[...mimes].join(", ")}` : "";
  content.push({
    type: "text",
    text: `[${omitted} tool result image${omitted === 1 ? "" : "s"} omitted from initial history payload${mimeText}, ~${bytes} bytes]`,
  });
  return { ...message, content };
}

// Convert a session entry on the active branch into a UI message.
// Returns null for entries that do not map to chat history (metadata, non-message types).
export function entryToUiMessage(
  entry: SessionEntry,
  options: { deferThinking?: boolean; deferToolResultImages?: boolean; normalizedAssistantContent?: boolean },
): AgentMessage | null {
  // Supported message roles: user, assistant, toolResult, bashExecution.
  // bashExecution messages enter the case "message" branch (entry.type === "message").
  // The early return at line below ("!options.deferThinking || message.role !== "assistant"")
  // passes non-assistant messages — including bashExecution — through unchanged.
  // normalizeToolCalls is a secondary guard (returns non-assistant messages as-is).
  switch (entry.type) {
    case "message": {
      // Pi 1.0 persists structured prompt/tool loadout messages in the raw
      // transcript. They are provider context, not chat rows or fork targets.
      if ((entry.message as { role: string }).role === "system") return null;
      const normalized = options.normalizedAssistantContent && entry.message.role === "assistant"
        ? entry.message : normalizeToolCalls(entry.message);
      let message = options.deferToolResultImages ? omitToolResultBase64Images(normalized) : normalized;
      if (message.role === "user") {
        if (typeof message.content === "string") {
          const metadata = getPromptMaterialDisplayMetadata(message.content);
          message = metadata
            ? {
                ...message,
                content: restorePromptMaterialDisplayPreview(message.content),
                deferredContent: true,
                deferredByteLength: metadata.byteLength,
                deferredLineCount: metadata.lineCount,
              }
            : message;
        } else if (Array.isArray(message.content)) {
          const deferredMetadata = message.content.reduce<{ byteLength: number; lineCount: number } | null>(
            (found, block) => found ?? (block.type === "text" ? getPromptMaterialDisplayMetadata(block.text) : null),
            null,
          );
          message = {
            ...message,
            content: message.content.map((block) => {
              if (block.type !== "text") return block;
              const metadata = getPromptMaterialDisplayMetadata(block.text);
              if (!metadata) return block;
              return { ...block, text: restorePromptMaterialDisplayPreview(block.text) };
            }),
          };
          if (deferredMetadata) {
            message = {
              ...message,
              deferredContent: true,
              deferredByteLength: deferredMetadata.byteLength,
              deferredLineCount: deferredMetadata.lineCount,
            };
          }
        }
      }
      if (message.role === "toolResult" && message.toolName && isSubagentTool(message.toolName)) {
        return { ...message, details: projectSubagentMessageDetails(message.details) };
      }
      if (message.role === "custom" && message.customType === "piora-subagent-completion") {
        return { ...message, details: projectSubagentMessageDetails(message.details) };
      }
      if (!options.deferThinking || message.role !== "assistant") return message;
      return {
        ...message,
        content: message.content.map((block, blockIndex) => (
          block.type === "thinking" && block.thinking.trim() !== ""
            ? { ...block, thinking: "", deferred: true, deferredBlockIndex: blockIndex }
            : block
        )),
      };
    }
    case "compaction":
      return {
        role: "custom",
        customType: "compaction",
        content: entry.summary,
        display: true,
        details: {
          tokensBefore: entry.tokensBefore,
          firstKeptEntryId: entry.firstKeptEntryId,
        },
        timestamp: parseEntryTimestamp(entry.timestamp),
      };
    case "branch_summary":
      if (!entry.summary) return null;
      return {
        role: "user",
        content: `*The conversation briefly explored another branch and returned with this summary:*\n\n${entry.summary}`,
        timestamp: parseEntryTimestamp(entry.timestamp),
      };
    case "custom_message":
      if (entry.customType === SIDE_BOUNDARY_CUSTOM_TYPE || entry.customType === WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE) return null;
      return {
        role: "custom",
        customType: entry.customType,
        content: entry.content,
        display: entry.display,
        details: entry.customType === "piora-subagent-completion" ? projectSubagentMessageDetails(entry.details) : entry.details,
        timestamp: parseEntryTimestamp(entry.timestamp),
      };
    default:
      return null;
  }
}
