import { existsSync, readFileSync } from "node:fs";
import type { RoomMessage, RoomSearchHit } from "../room-types";
import { readRoomMessageFullContent } from "./messages";
import { getRoom, roomPaths } from "./storage";

export type { RoomSearchHit };

export interface RoomSearchOptions {
  query?: string;
  memberId?: string;
  hasImages?: boolean;
  includeSystem?: boolean;
  limit?: number;
}

function buildSnippet(content: string, tokens: readonly string[]): string {
  const clean = content.replace(/\s+/gu, " ").trim();
  if (clean.length <= 180) return clean;
  if (!tokens.length) return `${clean.slice(0, 177)}…`;
  const lower = clean.toLocaleLowerCase();
  let bestIndex = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) bestIndex = idx;
  }
  if (bestIndex < 0) return `${clean.slice(0, 177)}…`;
  const start = Math.max(0, bestIndex - 48);
  const end = Math.min(clean.length, start + 180);
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}

/**
 * Full-history in-room search across the entire `messages.jsonl` journal
 * (not limited to the 200 messages currently hydrated in the client viewport).
 */
export function searchRoomMessages(roomId: string, options: RoomSearchOptions = {}): RoomSearchHit[] {
  const room = getRoom(roomId);
  const path = roomPaths(roomId).messages;
  if (!existsSync(path)) return [];

  const tokens = (options.query ?? "")
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 8);
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(100, Math.floor(options.limit!))) : 40;
  const memberFilter = options.memberId?.trim() || undefined;
  const memberSessionIds = memberFilter
    ? new Set(room.members
      .filter((member) => member.memberId === memberFilter)
      .flatMap((member) => [member.binding.sessionId, ...(member.binding.previousSessionIds ?? [])]))
    : undefined;

  const lines = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean);
  const hits: RoomSearchHit[] = [];
  for (let index = lines.length - 1; index >= 0 && hits.length < limit; index -= 1) {
    let message: RoomMessage;
    try {
      message = JSON.parse(lines[index]!) as RoomMessage;
    } catch {
      continue;
    }
    if (message.roomId !== roomId) continue;
    if (!options.includeSystem && message.author.kind === "system") continue;
    if (options.hasImages && !message.images?.length) continue;
    if (memberFilter) {
      const matchedMember = message.author.memberId === memberFilter
        || (message.author.kind === "session" && Boolean(memberSessionIds?.has(message.author.id)));
      if (!matchedMember) continue;
    }
    let content = message.content;
    if (tokens.length && message.payload?.truncated) {
      try { content = readRoomMessageFullContent(roomId, message); }
      catch { /* A missing legacy blob still has a searchable preview. */ }
    }
    if (tokens.length > 0) {
      const haystack = [
        content,
        message.author.name ?? "",
        ...(message.attachments?.map((file) => file.name) ?? []),
      ].join("\n").toLocaleLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) continue;
    }
    hits.push({
      messageId: message.id,
      seq: message.seq,
      authorName: message.author.name ?? message.author.kind,
      authorKind: message.author.kind,
      memberId: message.author.memberId,
      threadRootId: message.threadRootId,
      createdAt: message.createdAt,
      snippet: buildSnippet(content, tokens),
      hasImages: Boolean(message.images?.length),
      attachmentCount: message.attachments?.length ?? 0,
    });
  }
  return hits;
}
