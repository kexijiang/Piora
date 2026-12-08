import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { RoomMemoryFact, RoomMemoryFactKind, RoomSharedMemory } from "../room-types";
import { TeamError } from "../team-errors";
import { listPrivateNotes } from "./messages";
import { emitRoomEvent, getRoom, roomPaths, withRoomLockSync } from "./storage";

const MAX_SUMMARY_CHARS = 4_000;
const MAX_FACT_CHARS = 500;
const MAX_FACTS = 50;
const MAX_REMOVED_FACTS = 200;
const MAX_MEMORY_BLOCK_BYTES = 8 * 1024;
const MAX_PRIVATE_NOTES_BLOCK_BYTES = 4 * 1024;
const VALID_KINDS = new Set<RoomMemoryFactKind>(["decision", "fact", "open_question"]);

interface StoredRoomMemory extends RoomSharedMemory {
  removedFactKeys?: string[];
}

function factKey(kind: RoomMemoryFactKind, content: string): string {
  return createHash("sha256").update(kind).update("\0").update(content.toLowerCase()).digest("hex");
}

function publicMemory({ removedFactKeys: _removed, ...memory }: StoredRoomMemory): RoomSharedMemory {
  void _removed;
  return memory;
}

function emptyMemory(): StoredRoomMemory {
  return {
    schemaVersion: 1,
    rollingSummary: "",
    summarizedThroughSeq: 0,
    facts: [],
    updatedAt: 0,
  };
}

function normalizeFact(value: unknown): RoomMemoryFact | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Partial<RoomMemoryFact>;
  if (typeof item.id !== "string" || !item.id || typeof item.content !== "string" || !item.content.trim()) return null;
  const kind: RoomMemoryFactKind = VALID_KINDS.has(item.kind as RoomMemoryFactKind) ? item.kind as RoomMemoryFactKind : "fact";
  return {
    id: item.id,
    kind,
    content: item.content.trim().slice(0, MAX_FACT_CHARS),
    ...(typeof item.authorName === "string" && item.authorName.trim() ? { authorName: item.authorName.trim().slice(0, 120) } : {}),
    ...(typeof item.sourceMessageId === "string" && item.sourceMessageId.trim() ? { sourceMessageId: item.sourceMessageId.trim().slice(0, 120) } : {}),
    createdAt: typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
  };
}

function readMemoryUnlocked(roomId: string): StoredRoomMemory {
  const path = roomPaths(roomId).memory;
  if (!existsSync(path)) return emptyMemory();
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<StoredRoomMemory>;
    if (!raw || typeof raw !== "object") return emptyMemory();
    return {
      schemaVersion: 1,
      rollingSummary: typeof raw.rollingSummary === "string" ? raw.rollingSummary.trim().slice(0, MAX_SUMMARY_CHARS) : "",
      summarizedThroughSeq: typeof raw.summarizedThroughSeq === "number" && Number.isFinite(raw.summarizedThroughSeq)
        ? Math.max(0, Math.floor(raw.summarizedThroughSeq))
        : 0,
      facts: Array.isArray(raw.facts)
        ? raw.facts.map(normalizeFact).filter((item): item is RoomMemoryFact => item !== null).slice(-MAX_FACTS)
        : [],
      updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
      ...(Array.isArray(raw.removedFactKeys) ? {
        removedFactKeys: raw.removedFactKeys.filter(key => typeof key === "string" && /^[0-9a-f]{64}$/.test(key)).slice(-MAX_REMOVED_FACTS),
      } : {}),
    };
  } catch {
    return emptyMemory();
  }
}

function writeMemoryUnlocked(roomId: string, memory: StoredRoomMemory): RoomSharedMemory {
  const paths = roomPaths(roomId);
  mkdirSync(paths.shared, { recursive: true, mode: 0o700 });
  const temp = `${paths.memory}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(memory, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flush: true });
  renameSync(temp, paths.memory);
  return publicMemory(memory);
}

export function getRoomMemory(roomId: string): RoomSharedMemory {
  getRoom(roomId);
  return publicMemory(readMemoryUnlocked(roomId));
}

export function addRoomMemoryFact(roomId: string, input: {
  kind?: RoomMemoryFactKind;
  content: string;
  authorName?: string;
  sourceMessageId?: string;
}): { memory: RoomSharedMemory; fact: RoomMemoryFact } {
  getRoom(roomId);
  const content = typeof input.content === "string" ? input.content.trim().slice(0, MAX_FACT_CHARS) : "";
  if (!content) throw new TeamError("TEAM_INVALID_INPUT", "记忆内容不能为空。");
  const kind: RoomMemoryFactKind = input.kind && VALID_KINDS.has(input.kind) ? input.kind : "fact";
  let saved!: RoomSharedMemory;
  let fact!: RoomMemoryFact;
  withRoomLockSync(roomId, () => {
    const memory = readMemoryUnlocked(roomId);
    const now = Math.max(Date.now(), memory.updatedAt + 1);
    const key = factKey(kind, content);
    const sourceMessageId = input.sourceMessageId?.trim().slice(0, 120);
    const duplicate = memory.facts.find((item) => item.kind === kind && item.content.toLowerCase() === content.toLowerCase());
    if (memory.removedFactKeys) memory.removedFactKeys = memory.removedFactKeys.filter(removed => removed !== key);
    if (duplicate) {
      duplicate.updatedAt = now;
      if (sourceMessageId && !duplicate.sourceMessageId) duplicate.sourceMessageId = sourceMessageId;
      fact = duplicate;
    } else {
      fact = {
        id: randomUUID(),
        kind,
        content,
        ...(input.authorName?.trim() ? { authorName: input.authorName.trim().slice(0, 120) } : {}),
        ...(sourceMessageId ? { sourceMessageId } : {}),
        createdAt: now,
        updatedAt: now,
      };
      memory.facts.push(fact);
      if (memory.facts.length > MAX_FACTS) memory.facts = memory.facts.slice(-MAX_FACTS);
    }
    memory.updatedAt = now;
    saved = writeMemoryUnlocked(roomId, memory);
  });
  emitRoomEvent({ type: "memory", roomId, memory: saved });
  return { memory: saved, fact };
}

export function removeRoomMemoryFact(roomId: string, factId: string): RoomSharedMemory {
  getRoom(roomId);
  if (typeof factId !== "string" || !factId.trim()) throw new TeamError("TEAM_INVALID_INPUT", "缺少记忆条目编号。");
  let saved!: RoomSharedMemory;
  let removed = false;
  withRoomLockSync(roomId, () => {
    const memory = readMemoryUnlocked(roomId);
    const fact = memory.facts.find(item => item.id === factId);
    if (fact) {
      removed = true;
      memory.facts = memory.facts.filter((item) => item.id !== factId);
      memory.removedFactKeys = [...new Set([...(memory.removedFactKeys ?? []), factKey(fact.kind, fact.content)])].slice(-MAX_REMOVED_FACTS);
      memory.updatedAt = Math.max(Date.now(), memory.updatedAt + 1);
      saved = writeMemoryUnlocked(roomId, memory);
    } else {
      saved = publicMemory(memory);
    }
  });
  if (removed) emitRoomEvent({ type: "memory", roomId, memory: saved });
  return saved;
}

interface RoomMemorySummaryUpdate {
  rollingSummary: string;
  summarizedThroughSeq?: number;
  extractedFacts?: Array<{ kind: RoomMemoryFactKind; content: string; authorName?: string }>;
}

export function updateRoomMemorySummary(roomId: string, input: RoomMemorySummaryUpdate): RoomSharedMemory;
export function updateRoomMemorySummary(roomId: string, input: RoomMemorySummaryUpdate, expectedUpdatedAt: number): RoomSharedMemory | null;
export function updateRoomMemorySummary(roomId: string, input: RoomMemorySummaryUpdate, expectedUpdatedAt?: number): RoomSharedMemory | null {
  getRoom(roomId);
  const summary = typeof input.rollingSummary === "string" ? input.rollingSummary.trim().slice(0, MAX_SUMMARY_CHARS) : "";
  const saved = withRoomLockSync(roomId, () => {
    const memory = readMemoryUnlocked(roomId);
    if (expectedUpdatedAt !== undefined && memory.updatedAt !== expectedUpdatedAt) return null;
    const now = Math.max(Date.now(), memory.updatedAt + 1);
    memory.rollingSummary = summary;
    if (typeof input.summarizedThroughSeq === "number" && Number.isFinite(input.summarizedThroughSeq)) {
      memory.summarizedThroughSeq = Math.max(memory.summarizedThroughSeq, Math.floor(input.summarizedThroughSeq));
    }
    if (input.extractedFacts?.length) {
      for (const item of input.extractedFacts) {
        if (memory.facts.length >= MAX_FACTS) break;
        const cleaned = item.content.trim().slice(0, MAX_FACT_CHARS);
        if (!cleaned) continue;
        const kind = VALID_KINDS.has(item.kind) ? item.kind : "fact";
        const exists = memory.facts.some((existing) => existing.content.toLocaleLowerCase() === cleaned.toLocaleLowerCase());
        if (exists || memory.removedFactKeys?.includes(factKey(kind, cleaned))) continue;
        memory.facts.push({
          id: randomUUID(),
          kind,
          content: cleaned,
          ...(item.authorName ? { authorName: item.authorName } : {}),
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    memory.updatedAt = now;
    return writeMemoryUnlocked(roomId, memory);
  });
  if (saved) emitRoomEvent({ type: "memory", roomId, memory: saved });
  return saved;
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let end = text.length;
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > maxBytes - 4) {
    end = Math.floor(end * 0.85);
  }
  return `${text.slice(0, end)}…`;
}

/** Format L2 shared room memory (rolling summary + pinned blackboard) for prompt injection. */
export function formatRoomMemoryBlock(roomId: string): string | null {
  const memory = readMemoryUnlocked(roomId);
  if (!memory.rollingSummary && memory.facts.length === 0) return null;
  const decisions = memory.facts.filter((item) => item.kind === "decision");
  const facts = memory.facts.filter((item) => item.kind === "fact");
  const questions = memory.facts.filter((item) => item.kind === "open_question");
  const sections: string[] = ["Room shared memory (persistent blackboard & rolling summary; context only):"];
  if (memory.rollingSummary) {
    sections.push(`Rolling summary (through #${memory.summarizedThroughSeq}):`, memory.rollingSummary);
  }
  if (decisions.length) {
    sections.push("Agreed decisions:", ...decisions.slice(-15).map((item) => `- ${item.content}`));
  }
  if (facts.length) {
    sections.push("Pinned facts & conventions:", ...facts.slice(-15).map((item) => `- ${item.content}`));
  }
  if (questions.length) {
    sections.push("Open questions:", ...questions.slice(-10).map((item) => `- ${item.content}`));
  }
  return truncateUtf8Bytes(sections.join("\n"), MAX_MEMORY_BLOCK_BYTES);
}

/** Format L3 member private notes when `memoryPolicy.includePrivateNotes` is enabled. */
export function formatPrivateNotesBlock(roomId: string, sessionId: string): string | null {
  let notes;
  try {
    notes = listPrivateNotes(roomId, sessionId, 12);
  } catch {
    return null;
  }
  if (!notes.length) return null;
  const lines = [
    "Private working notes. Never quote or forward them in shared messages, handoffs, or artifacts:",
    ...notes.map((note) => `- [${new Date(note.createdAt).toISOString().slice(0, 16)}] ${note.content.slice(0, 600)}`),
  ];
  return truncateUtf8Bytes(lines.join("\n"), MAX_PRIVATE_NOTES_BLOCK_BYTES);
}
