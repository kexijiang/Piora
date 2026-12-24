import { fileReferenceKey, resolveWorkspaceFilePath } from "../file-links";
import { getFileName } from "../file-paths";
import { fileToolResult } from "../file-tool-result";
import type { AgentMessage, ToolCallContent, ToolResultMessage } from "../types";

export type TurnFiles = ReadonlyMap<string, readonly string[]>;

function key(name: string, cwd?: string) {
  return cwd && /^(?:[a-z]:|[\\/]{2})/i.test(cwd) ? name.toLowerCase() : name;
}

export function matchTurnFiles(files: TurnFiles | undefined, path: string, cwd?: string) {
  return /[\\/]/.test(path) ? undefined : files?.get(key(path, cwd));
}

function resultPath(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return;
  const details = value as Record<string, unknown>;
  for (const field of ["absolutePath", "filePath", "file_path", "path"]) {
    if (typeof details[field] === "string" && details[field]) return details[field];
  }
}

/** Only a completed file tool can establish provenance. A read's text is
 * file content and must never be interpreted as a list of output paths. */
function successfulPaths(call: ToolCallContent, result: ToolResultMessage, cwd?: string) {
  if (result.isError || result.isStreaming || (result.toolName && result.toolName !== call.toolName)) return [];
  if (["read", "write", "edit"].includes(call.toolName)) {
    const raw = resultPath(result.details) ?? resultPath(call.input);
    return raw ? [resolveWorkspaceFilePath(raw, cwd)] : [];
  }
  if (result.deferredPayload || !["find", "ls", "grep"].includes(call.toolName)) return [];
  const files = (result.details as { files?: unknown } | undefined)?.files;
  if (Array.isArray(files)) {
    const base = typeof call.input.path === "string" ? resolveWorkspaceFilePath(call.input.path, cwd) : cwd;
    return files.map(item => {
      const raw = typeof item === "string" ? item : resultPath(item);
      return raw && base ? resolveWorkspaceFilePath(raw, base) : undefined;
    });
  }
  const output = fileToolResult(call, result, cwd);
  if (!output || output.kind === "read") return [];
  return output.kind === "grep" ? output.groups.map(item => item.openPath)
    : output.entries.filter(item => !item.directory).map(item => item.openPath);
}

/** Index once per saved history change. Keep only paths, never file bytes.
 * Snapshots at assistant replies exclude later tools and other turns. */
export function indexTurnFiles(messages: readonly AgentMessage[], cwd?: string) {
  const replies = new Map<number, TurnFiles>();
  const calls = new Map<string, ToolCallContent>();
  let paths = new Map<string, string[]>();
  let shared = false;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (message.followsDeletedPrompt || (message.role === "user" && !message.sendUnconfirmed)) {
      calls.clear();
      paths = new Map();
      shared = false;
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      if (paths.size && message.content.some(block => block.type === "text")) {
        replies.set(index, paths);
        shared = true;
      }
      for (const block of message.content) {
        if (block.type === "toolCall" && block.toolCallId) calls.set(block.toolCallId, block);
      }
    }
    if (message.role !== "toolResult") continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    calls.delete(message.toolCallId);
    for (const path of successfulPaths(call, message, cwd)) {
      if (!path || !/^(?:[a-z]:\/|\/)/i.test(path) || /[\x00-\x1f]/.test(path)) continue;
      const name = key(getFileName(path), cwd);
      const existing = paths.get(name) ?? [];
      if (existing.some(other => fileReferenceKey(other) === fileReferenceKey(path))) continue;
      if (shared) { paths = new Map(paths); shared = false; }
      paths.set(name, [...existing, path]);
    }
  }
  // ChatHistory appends a live assistant row at this index. Its text can
  // change on every token without rebuilding the saved-history index.
  if (paths.size) replies.set(messages.length, paths);
  return replies;
}
