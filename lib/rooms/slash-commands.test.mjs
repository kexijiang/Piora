import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-slash-commands-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { parseRoomSlashCommand } = await jiti.import("./slash-commands.ts");
const { submitRoomMessage } = await jiti.import("../room-submissions.ts");
const { stopRoomActivity } = await jiti.import("./abort.ts");
const { resetRoomActiveControlForTests } = await jiti.import("./active-control.ts");

const commands = new Map();
const listeners = new Map();
let autoComplete = true;
const dispatches = [];

globalThis.__pioraSessionMessageRouter = {
  async dispatchSessionMessage(input) {
    const command = { ...input, commandId: randomUUID(), status: "queued" };
    commands.set(command.commandId, command);
    dispatches.push(command);
    if (autoComplete) {
      queueMicrotask(() => {
        const room = rooms.getRoom(input.roomContext.roomId);
        const member = room.members.find((m) => m.binding.sessionId === input.targetSessionId);
        if (member) {
          rooms.appendRoomMessage(room.id, {
            authorKind: "session",
            authorId: member.binding.sessionId,
            authorName: member.profile.name,
            content: `${member.profile.name} 的发言`,
            replyTo: input.roomContext.messageId,
          });
        }
        command.status = "completed";
        for (const listener of listeners.get(input.targetSessionId) ?? []) {
          listener({ type: "command_completed", commandId: command.commandId, sessionId: input.targetSessionId, timestamp: Date.now(), cursor: 1 });
        }
      });
    }
    return command;
  },
  async getCommand(id) { return commands.get(id); },
  subscribeEvents(sessionId, listener) {
    const set = listeners.get(sessionId) ?? new Set();
    set.add(listener);
    listeners.set(sessionId, set);
    return () => set.delete(listener);
  },
  async cancelCommand(id) {
    const cmd = commands.get(id);
    if (cmd) {
      cmd.status = "cancelled";
      for (const listener of listeners.get(cmd.targetSessionId) ?? []) {
        listener({ type: "command_cancelled", commandId: cmd.commandId, sessionId: cmd.targetSessionId, timestamp: Date.now(), cursor: 2 });
      }
    }
  },
  async abortSessionRun() { return { accepted: true, status: "idle" }; },
};

test.after(() => {
  resetRoomActiveControlForTests();
  delete globalThis.__pioraSessionMessageRouter;
  delete globalThis.__pioraRoomSubmissionFlights;
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

function createGroup() {
  let r = rooms.createRoom({ name: "圆桌群", creator: { sessionId: randomUUID(), name: "阿策", role: "coordinator", cwd: root } });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "正方", role: "participant", cwd: root });
  r = rooms.addRoomMember(r.id, { sessionId: randomUUID(), name: "反方", role: "participant", cwd: root });
  return ensureRoomSessionIsolation(r.id);
}

test("parseRoomSlashCommand parses /debate, /council, /summary, /stop and ignores normal messages", () => {
  assert.deepEqual(parseRoomSlashCommand("/debate 微服务 vs 单体"), { command: "debate", args: "微服务 vs 单体", raw: "/debate 微服务 vs 单体" });
  assert.deepEqual(parseRoomSlashCommand("/COUNCIL   是否切 Rust "), { command: "council", args: "是否切 Rust", raw: "/COUNCIL   是否切 Rust" });
  assert.deepEqual(parseRoomSlashCommand("/summary"), { command: "summary", args: "", raw: "/summary" });
  assert.deepEqual(parseRoomSlashCommand("/stop"), { command: "stop", args: "", raw: "/stop" });
  assert.equal(parseRoomSlashCommand("普通消息 /debate"), null);
  assert.equal(parseRoomSlashCommand("/unknown hi"), null);
});

test("/debate runs Round 1 opening stances, Round 2 rebuttal, and Round 3 moderator synthesis", async () => {
  const r = createGroup();
  dispatches.length = 0;
  autoComplete = true;
  const result = await submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "/debate 是否应该引入 GraphQL",
  });
  assert.equal(result.submission.status, "delivered");
  assert.equal(result.submission.routeDecision?.command, "debate");
  // 2 debaters * Round 1 + 2 debaters * Round 2 + 1 moderator synthesis = 5 dispatches
  assert.equal(dispatches.length, 5);
  assert.match(dispatches[0].content, /辩论第 1 轮/);
  assert.match(dispatches[2].content, /辩论第 2 轮/);
  assert.match(dispatches[4].content, /辩论终局总结/);
});

test("/council collects independent parallel opinions then runs coordinator synthesis", async () => {
  const r = createGroup();
  dispatches.length = 0;
  autoComplete = true;
  const result = await submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "/council 下一代状态管理选型",
  });
  assert.equal(result.submission.status, "delivered");
  assert.equal(result.submission.routeDecision?.command, "council");
  // 3 independent opinions + 1 coordinator synthesis = 4 dispatches
  assert.equal(dispatches.length, 4);
  assert.match(dispatches[0].content, /独立意见/);
  assert.match(dispatches[3].content, /圆桌综合裁决/);
});

test("/summary dispatches a focused recap without calling Fast Router", async () => {
  const r = createGroup();
  dispatches.length = 0;
  autoComplete = true;
  let routeCalled = false;
  const result = await submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "/summary 架构决策",
  }, {
    route: async () => { routeCalled = true; throw new Error("must not call router for /summary"); },
  });
  assert.equal(routeCalled, false);
  assert.equal(result.submission.status, "delivered");
  assert.equal(dispatches.length, 1);
  assert.match(dispatches[0].content, /群聊阶段总结/);
  assert.match(dispatches[0].content, /架构决策/);
});

test("stopping mid-debate aborts remaining rounds cleanly", async () => {
  const r = createGroup();
  dispatches.length = 0;
  autoComplete = false;
  const pending = submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "/debate 会被中止的辩论",
  });
  // Wait for Round 1 to be dispatched
  const deadline = Date.now() + 2000;
  while (dispatches.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(dispatches.length, 2);
  const stopped = await stopRoomActivity(r.id);
  assert.equal(stopped.stopped, true);
  assert.ok(stopped.cancelledCommandIds.length >= 2);
  await pending;
  // Must NOT proceed to Round 2 or Round 3
  assert.equal(dispatches.length, 2);
});
