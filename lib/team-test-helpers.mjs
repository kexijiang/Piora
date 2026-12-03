import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

const soakSeed = process.env.PIORA_TEAM_TEST_SEED?.trim();
let deterministicUuidCounter = 0;

export function testUuid() {
  if (!soakSeed) return randomUUID();
  const hex = createHash("sha256")
    .update(`${soakSeed}:${deterministicUuidCounter++}`)
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export class FakeRouter {
  commands = [];
  cancelled = [];
  listeners = new Map();

  async dispatchSessionMessage(input) {
    const commandId = `cmd_${testUuid()}`;
    this.commands.push({ commandId, input });
    return { accepted: true, commandId, sessionId: input.targetSessionId, status: "queued" };
  }

  async cancelCommand(commandId) {
    this.cancelled.push(commandId);
    const command = this.commands.find((item) => item.commandId === commandId);
    return { accepted: true, sessionId: command?.input.targetSessionId ?? "", status: "cancelled", commandId };
  }

  subscribeEvents(sessionId, listener) {
    const set = this.listeners.get(sessionId) ?? new Set();
    set.add(listener);
    this.listeners.set(sessionId, set);
    return () => set.delete(listener);
  }
}

export async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!await predicate()) {
    if (Date.now() >= deadline) assert.fail(`Timed out after ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function createTeamTestRoom(rooms, { name, creator, members = [], coordination = {} }) {
  const room = rooms.createRoom({ name, creator });
  for (const member of members) rooms.addRoomMember(room.id, member);
  return rooms.configureRoomCoordination(room.id, { mode: "team", coordinatorSessionId: creator.sessionId, ...coordination });
}
