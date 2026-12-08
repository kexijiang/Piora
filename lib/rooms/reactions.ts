import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { ROOM_REACTION_EMOJIS, type RoomMessageReactions, type RoomReactionActor, type RoomReactionsMap } from "../room-types";
import { TeamError } from "../team-errors";
import { findRoomMessage } from "./messages";
import { emitRoomEvent, getRoom, roomPaths, withRoomLockSync } from "./storage";

export { ROOM_REACTION_EMOJIS };
const MAX_EMOJIS_PER_MESSAGE = 16;
const MAX_EMOJI_LENGTH = 16;
const MAX_REACTION_BYTES = 1_048_576;
const MAX_ACTORS_PER_EMOJI = 100;

export interface RoomReactionSnapshot {
  reactions: RoomReactionsMap;
  reactionRevision: number;
}

function normalizeEmoji(raw: unknown): string {
  if (typeof raw !== "string") throw new TeamError("TEAM_INVALID_INPUT", "表情格式无效。");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_EMOJI_LENGTH || /[\r\n\t\s<>]/u.test(trimmed)) {
    throw new TeamError("TEAM_INVALID_INPUT", "表情格式无效。");
  }
  return trimmed;
}

function readReactionsUnlocked(roomId: string): RoomReactionSnapshot {
  const path = roomPaths(roomId).reactions;
  const empty = { reactions: {}, reactionRevision: 0 };
  if (!existsSync(path)) return empty;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
    if ("reactionRevision" in raw && "reactions" in raw && Number.isSafeInteger(raw.reactionRevision)
      && raw.reactions && typeof raw.reactions === "object" && !Array.isArray(raw.reactions)) {
      return raw as RoomReactionSnapshot;
    }
    return { reactions: raw as RoomReactionsMap, reactionRevision: 0 };
  } catch {
    return empty;
  }
}

function writeReactionsUnlocked(roomId: string, snapshot: RoomReactionSnapshot, adding: boolean): void {
  const data = JSON.stringify(snapshot);
  if (adding && Buffer.byteLength(data, "utf8") > MAX_REACTION_BYTES) {
    throw new TeamError("TEAM_INPUT_TOO_LARGE", "该群已达表情回应存储上限，请先移除旧回应。");
  }
  const paths = roomPaths(roomId);
  mkdirSync(paths.shared, { recursive: true, mode: 0o700 });
  const temp = `${paths.reactions}.${randomUUID()}.tmp`;
  writeFileSync(temp, data, { encoding: "utf8", mode: 0o600, flush: true });
  renameSync(temp, paths.reactions);
}

export function listRoomReactions(roomId: string): RoomReactionsMap {
  return getRoomReactionSnapshot(roomId).reactions;
}

export function getRoomReactionSnapshot(roomId: string): RoomReactionSnapshot {
  getRoom(roomId);
  return readReactionsUnlocked(roomId);
}

export function toggleRoomReaction(roomId: string, input: {
  messageId: string;
  emoji: string;
  actor: Omit<RoomReactionActor, "at">;
  mode?: "toggle" | "add";
}): { reactions: RoomMessageReactions; reactionRevision: number; active: boolean } {
  getRoom(roomId);
  const emoji = normalizeEmoji(input.emoji);
  const message = findRoomMessage(roomId, input.messageId);
  if (!message) throw new TeamError("TEAM_INVALID_INPUT", "目标消息不存在。");
  const mode = input.mode ?? "toggle";

  let messageReactions: RoomMessageReactions = {};
  let active = true;
  let changed = false;
  let reactionRevision = 0;
  withRoomLockSync(roomId, () => {
    const snapshot = readReactionsUnlocked(roomId);
    const all = snapshot.reactions;
    reactionRevision = snapshot.reactionRevision;
    const current = { ...(all[input.messageId] ?? {}) };
    const existingList = [...(Object.hasOwn(current, emoji) ? current[emoji]! : [])];
    const index = existingList.findIndex((entry) => entry.actorKind === input.actor.actorKind && entry.actorId === input.actor.actorId);
    if (index >= 0) {
      if (mode === "toggle") {
        existingList.splice(index, 1);
        active = false;
        changed = true;
      } else {
        active = true;
      }
    } else {
      if (!Object.hasOwn(current, emoji) && Object.keys(current).length >= MAX_EMOJIS_PER_MESSAGE) {
        throw new TeamError("TEAM_INVALID_INPUT", "单条消息最多添加 16 种表情回应。");
      }
      if (existingList.length >= MAX_ACTORS_PER_EMOJI) throw new TeamError("TEAM_INPUT_TOO_LARGE", "该表情已达回应人数上限。");
      existingList.push({ ...input.actor, at: Date.now() });
      active = true;
      changed = true;
    }
    if (existingList.length > 0) Object.defineProperty(current, emoji, { value: existingList, enumerable: true, configurable: true, writable: true });
    else delete current[emoji];

    if (Object.keys(current).length > 0) all[input.messageId] = current;
    else delete all[input.messageId];

    if (changed) {
      reactionRevision += 1;
      writeReactionsUnlocked(roomId, { reactions: all, reactionRevision }, active);
    }
    messageReactions = current;
  });

  if (changed) {
    emitRoomEvent({ type: "reaction", roomId, messageId: input.messageId, reactions: messageReactions, reactionRevision });
  }
  return { reactions: messageReactions, reactionRevision, active };
}
