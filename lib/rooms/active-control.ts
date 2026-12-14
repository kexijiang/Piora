import type { PromptRunIdentity } from "../prompt-run-registry";

/**
 * Cohesive in-process control registry for active free-form room operations
 * (routing calls, active member commands, handoff chains, and multi-stage discussions).
 *
 * Uses a single globalThis registry to survive Next.js HMR cleanly and ensure
 * abort/stop operations reliably cancel in-flight work and fence late callbacks.
 */

export interface TrackedRoomCommand {
  commandId: string;
  sessionId: string;
  messageId: string;
  generation: number;
  registeredAt: number;
}

interface RoomControlState {
  generation: number;
  memberGenerations: Map<string, number>;
  controllers: Set<AbortController>;
  commands: Map<string, TrackedRoomCommand & { explicitReply?: boolean }>;
  regenerations?: Set<string>;
}

declare global {
  var __pioraRoomActiveControl: Map<string, RoomControlState> | undefined;
}

function registry(): Map<string, RoomControlState> {
  return globalThis.__pioraRoomActiveControl ??= new Map();
}

function getOrCreate(roomId: string): RoomControlState {
  let state = registry().get(roomId);
  if (!state) {
    state = {
      generation: 0,
      memberGenerations: new Map(),
      controllers: new Set(),
      commands: new Map(),
    };
    registry().set(roomId, state);
  }
  return state;
}

function pruneIfEmpty(roomId: string, state: RoomControlState): void {
  if (state.controllers.size === 0 && state.commands.size === 0 && !state.regenerations?.size && state.generation === 0 && state.memberGenerations.size === 0) {
    registry().delete(roomId);
  }
}

export function reserveRoomRegeneration(roomId: string, key: string): (() => void) | undefined {
  const state = getOrCreate(roomId);
  const reservations = state.regenerations ??= new Set();
  if (reservations.has(key)) return undefined;
  reservations.add(key);
  return () => {
    reservations.delete(key);
    pruneIfEmpty(roomId, state);
  };
}

export function getRoomStopGeneration(roomId: string, sessionId?: string): number {
  const state = registry().get(roomId);
  if (!state) return 0;
  const roomGen = state.generation;
  if (!sessionId) return roomGen;
  return roomGen + (state.memberGenerations.get(sessionId) ?? 0);
}

export function isRoomGenerationStale(roomId: string, capturedGeneration: number, sessionId?: string): boolean {
  return getRoomStopGeneration(roomId, sessionId) !== capturedGeneration;
}

export interface RoomStopSnapshot {
  roomGeneration: number;
  memberGenerations: ReadonlyMap<string, number>;
}

export function captureRoomStopSnapshot(roomId: string): RoomStopSnapshot {
  const state = registry().get(roomId);
  return { roomGeneration: state?.generation ?? 0, memberGenerations: new Map(state?.memberGenerations) };
}

export function capturedRoomGeneration(snapshot: RoomStopSnapshot, sessionId?: string): number {
  return snapshot.roomGeneration + (sessionId ? snapshot.memberGenerations.get(sessionId) ?? 0 : 0);
}

export function registerRoomController(roomId: string, controller: AbortController): () => void {
  const state = getOrCreate(roomId);
  state.controllers.add(controller);
  return () => {
    state.controllers.delete(controller);
    pruneIfEmpty(roomId, state);
  };
}

export function isRoomReplyTool(name: string, input: unknown): boolean {
  if (name !== "piora_room" || !input || typeof input !== "object") return false;
  const { action } = input as { action?: unknown };
  return action === "send_shared" || action === "react";
}

// Capture the attempt before validation or permission can reject it. Neither a denied
// draft nor a reaction gives permission to publish the assistant's closing narration.
export function noteRoomReplyAttempt(run: PromptRunIdentity | undefined, commandId: string | undefined, name: string, input: unknown): void {
  if (!commandId || run?.source !== "room" || !run.roomContext || !isRoomReplyTool(name, input)) return;
  const { roomId, messageId } = run.roomContext;
  const tracked = registry().get(roomId)?.commands.get(commandId);
  if (tracked?.sessionId === run.sessionId && tracked.messageId === messageId) tracked.explicitReply = true;
}

/** The owner unregisters the command and learns whether an explicit response was attempted. */
export function registerRoomCommand(roomId: string, command: Omit<TrackedRoomCommand, "registeredAt">): () => boolean {
  const state = getOrCreate(roomId);
  // An idempotent replay can observe the original command but must not replace or remove it.
  const current = state.commands.get(command.commandId);
  if (current) return () => Boolean(current.explicitReply);
  const tracked: TrackedRoomCommand & { explicitReply?: boolean } = { ...command, registeredAt: Date.now() };
  state.commands.set(command.commandId, tracked);
  return () => {
    if (state.commands.get(command.commandId) === tracked) state.commands.delete(command.commandId);
    pruneIfEmpty(roomId, state);
    return Boolean(tracked.explicitReply);
  };
}

export function listTrackedRoomCommands(roomId: string, sessionId?: string): TrackedRoomCommand[] {
  const state = registry().get(roomId);
  if (!state) return [];
  const all = [...state.commands.values()];
  return sessionId ? all.filter((entry) => entry.sessionId === sessionId) : all;
}

export function bumpRoomStopGeneration(roomId: string, targetSessionId?: string): {
  commands: TrackedRoomCommand[];
  abortedControllers: number;
} {
  const state = getOrCreate(roomId);
  let abortedControllers = 0;
  if (targetSessionId) {
    state.memberGenerations.set(targetSessionId, (state.memberGenerations.get(targetSessionId) ?? 0) + 1);
  } else {
    state.generation += 1;
    for (const controller of [...state.controllers]) {
      if (!controller.signal.aborted) {
        controller.abort(new Error("User stopped room activity."));
        abortedControllers += 1;
      }
    }
    state.controllers.clear();
  }
  const commands = listTrackedRoomCommands(roomId, targetSessionId);
  for (const command of commands) state.commands.delete(command.commandId);
  return { commands, abortedControllers };
}

export function hasActiveRoomControl(roomId: string): boolean {
  const state = registry().get(roomId);
  return Boolean(state && (state.controllers.size > 0 || state.commands.size > 0));
}

export function resetRoomActiveControlForTests(): void {
  const map = registry();
  for (const state of map.values()) {
    for (const controller of state.controllers) {
      if (!controller.signal.aborted) controller.abort(new Error("Test reset"));
    }
  }
  map.clear();
}
